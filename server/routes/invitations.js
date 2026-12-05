import { randomBytes, randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { invitationFromRow, memberFromRow } from '../db.js'
import { requireAuth, verifyCsrf } from '../middleware/auth.js'
import {
  hashInvitationToken,
  maskEmail,
  pagination,
  validateInvitationCreate,
  validateInviteAccept,
} from '../lib/validation.js'
import {
  assignOpenAssessmentsToMentee,
  createVerificationTokenForUser,
  findInvitationByToken,
  findWorkspaceJoinByCode,
  rejectUnusableInvitation,
} from '../lib/workspaceHelpers.js'
import { deliverVerificationEmail } from '../lib/verificationEmail.js'
import { createMemberHandlers } from './members.js'

/** Register public invitation preview and acceptance routes. */
export function registerPublicInvitationRoutes(router, { db, inviteLimiter, production = false, onScreenVerification = false, onVerificationEmail }) {
  const strictEmail = production && !onScreenVerification
  router.get('/invitations/:token', inviteLimiter, (req, res) => {
    const invitation = findInvitationByToken(db, req.params.token)
    if (invitation) {
      if (rejectUnusableInvitation(res, invitation)) return
      res.json({
        invitation: {
          id: invitation.id,
          organisationName: invitation.organisation_name,
          organisationSlug: invitation.organisation_slug,
          role: invitation.role,
          type: invitation.type,
          requiresEmailMatch: invitation.type === 'email',
          emailHint: maskEmail(invitation.email),
          inviterName: invitation.created_by,
          expiresAt: invitation.expires_at,
        },
      })
      return
    }
    const workspace = findWorkspaceJoinByCode(db, req.params.token)
    if (!workspace) {
      res.status(404).json({ error: 'Invitation not found or invalid.', state: 'Invalid' })
      return
    }
    if (!workspace.allow_workspace_join) {
      res.status(410).json({ error: 'Direct workspace joining is turned off. Ask your mentor for a personal invitation.', state: 'Revoked' })
      return
    }
    res.json({
      invitation: {
        id: workspace.id,
        organisationId: workspace.id,
        organisationName: workspace.name,
        organisationSlug: workspace.slug,
        role: 'Mentee',
        type: 'workspace',
        requiresEmailMatch: false,
        emailHint: null,
        inviterName: workspace.name,
        expiresAt: null,
      },
    })
  })

  router.post('/invitations/:token/accept', inviteLimiter, verifyCsrf, async (req, res, next) => {
    try {
      // A signed-in user (for example after OAuth sign-in) can accept with their current session.
      const useSession = req.body?.useSession === true
      let sessionUserRow = null
      if (useSession) {
        sessionUserRow = req.session?.user?.id
          ? db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.user.id)
          : null
        if (!sessionUserRow) {
          res.status(401).json({ error: 'Sign in before accepting this invitation with your account.' })
          return
        }
      } else {
        const validationError = validateInviteAccept(req.body)
        if (validationError) {
          res.status(400).json(validationError)
          return
        }
      }

      const invitation = findInvitationByToken(db, req.params.token)
      const workspace = !invitation ? findWorkspaceJoinByCode(db, req.params.token) : null
      if (invitation) {
        if (rejectUnusableInvitation(res, invitation)) return
      } else if (!workspace) {
        res.status(404).json({ error: 'Invitation not found or invalid.', state: 'Invalid' })
        return
      } else if (!workspace.allow_workspace_join) {
        res.status(410).json({ error: 'Direct workspace joining is turned off. Ask your mentor for a personal invitation.', state: 'Revoked' })
        return
      }

      const name = sessionUserRow ? sessionUserRow.name : req.body.name.trim()
      const email = sessionUserRow ? sessionUserRow.email.toLowerCase() : req.body.email.trim().toLowerCase()
      const password = sessionUserRow ? '' : req.body.password

      if (invitation?.type === 'email' && invitation.email && invitation.email.toLowerCase() !== email) {
        res.status(403).json({
          error: 'This invitation was issued for a different email address.',
          state: 'EmailMismatch',
          field: 'email',
        })
        return
      }

      const existingUser = sessionUserRow || db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(email)
      if (existingUser && !sessionUserRow) {
        if (!existingUser.password_hash) {
          // Never let an invitation set a password on an existing account (for example one that signs in
          // with Google or GitHub); the owner must sign in and accept with their session instead.
          res.status(409).json({
            error: 'An account with this email already exists and uses single sign-on. Sign in first, then accept this invitation.',
            state: 'SignInRequired',
          })
          return
        }
        const matches = await bcrypt.compare(password, existingUser.password_hash)
        if (!matches) {
          res.status(401).json({
            error: 'An account with this email already exists. Enter that account password to accept this invitation.',
            field: 'password',
          })
          return
        }
      }

      const newPasswordHash = existingUser ? null : await bcrypt.hash(password, 10)
      // A personal email invitation proves the recipient controls the address; a shareable code or workspace ID does not,
      // so new email/password accounts from a code must verify their email before they can open assessments.
      const proofOfEmail = invitation?.type === 'email'

      const acceptTx = db.transaction(() => {
        let targetOrgId
        let targetOrgName
        let targetOrgSlug
        let targetRole
        let freshInvite = null

        if (invitation) {
          freshInvite = findInvitationByToken(db, req.params.token)
          if (!freshInvite) {
            return { errorStatus: 404, error: 'Invitation not found or invalid.', state: 'Invalid' }
          }
          if (freshInvite.revoked) {
            return { errorStatus: 410, error: 'This invitation has been revoked.', state: 'Revoked' }
          }
          if (Date.parse(freshInvite.expires_at) <= Date.now()) {
            return { errorStatus: 410, error: 'This invitation has expired.', state: 'Expired' }
          }
          targetOrgId = freshInvite.organisation_id
          targetOrgName = freshInvite.organisation_name
          targetOrgSlug = freshInvite.organisation_slug
          targetRole = freshInvite.role
        } else {
          const freshWorkspace = findWorkspaceJoinByCode(db, req.params.token)
          if (!freshWorkspace) {
            return { errorStatus: 404, error: 'Invitation not found or invalid.', state: 'Invalid' }
          }
          if (!freshWorkspace.allow_workspace_join) {
            return { errorStatus: 410, error: 'Direct workspace joining is turned off. Ask your mentor for a personal invitation.', state: 'Revoked' }
          }
          targetOrgId = freshWorkspace.id
          targetOrgName = freshWorkspace.name
          targetOrgSlug = freshWorkspace.slug
          targetRole = 'Mentee'
        }

        const now = new Date().toISOString()
        let user = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(email)
        let verificationToken = null
        if (!user) {
          const userId = `U-${randomUUID().slice(0, 8).toUpperCase()}`
          db.prepare(`
            INSERT INTO users (id, email, name, password_hash, email_verified_at, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(userId, email, name, newPasswordHash, proofOfEmail ? now : null, now)
          user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId)
          if (!proofOfEmail) verificationToken = createVerificationTokenForUser(db, userId)
        } else if (!user.email_verified_at && proofOfEmail) {
          db.prepare('UPDATE users SET email_verified_at = ? WHERE id = ?').run(now, user.id)
        }

        const existingMembership = db.prepare(`
          SELECT m.*, u.name, u.email
          FROM memberships m
          JOIN users u ON u.id = m.user_id
          WHERE m.user_id = ? AND m.organisation_id = ?
        `).get(user.id, targetOrgId)

        if (existingMembership) {
          if (existingMembership.status === 'Suspended') {
            return { errorStatus: 403, error: 'Your membership in this organisation is currently suspended.' }
          }
          const linkedMentee = db.prepare('SELECT id FROM mentees WHERE organisation_id = ? AND lower(email) = ?').get(targetOrgId, email)
          return {
            alreadyMember: true,
            member: memberFromRow(existingMembership),
            organisation: {
              id: targetOrgId,
              name: targetOrgName,
              slug: targetOrgSlug,
            },
            menteeId: linkedMentee?.id || null,
          }
        }

        if (freshInvite) {
          const updated = db.prepare(`
            UPDATE invitations SET uses = uses + 1
            WHERE id = ? AND revoked = 0 AND uses < max_uses
          `).run(freshInvite.id)
          if (updated.changes === 0) {
            return { errorStatus: 410, error: 'This invitation has reached its maximum number of uses.', state: 'Exhausted' }
          }
        }

        const membershipId = `MEM-${randomUUID().slice(0, 8).toUpperCase()}`
        db.prepare(`
          INSERT INTO memberships (id, user_id, organisation_id, role, status, joined_at)
          VALUES (?, ?, ?, ?, 'Active', ?)
        `).run(membershipId, user.id, targetOrgId, targetRole, now)

        let menteeId = null
        if (targetRole === 'Mentee') {
          const existingMentee = db.prepare('SELECT id FROM mentees WHERE organisation_id = ? AND lower(email) = ?').get(targetOrgId, email)
          if (existingMentee) {
            menteeId = existingMentee.id
          } else {
            menteeId = `M-${randomUUID().slice(0, 8).toUpperCase()}`
            db.prepare('INSERT INTO mentees (id, organisation_id, name, email) VALUES (?, ?, ?, ?)').run(
              menteeId,
              targetOrgId,
              user.name,
              email,
            )
            assignOpenAssessmentsToMentee(db, targetOrgId, menteeId)
          }
        }

        const membershipRow = db.prepare(`
          SELECT m.*, u.name, u.email
          FROM memberships m
          JOIN users u ON u.id = m.user_id
          WHERE m.id = ?
        `).get(membershipId)

        return {
          alreadyMember: false,
          member: memberFromRow(membershipRow),
          organisation: {
            id: targetOrgId,
            name: targetOrgName,
            slug: targetOrgSlug,
          },
          menteeId,
          verificationToken,
          user: { id: user.id, email: user.email, name: user.name },
          emailVerified: Boolean(db.prepare('SELECT email_verified_at FROM users WHERE id = ?').get(user.id).email_verified_at),
        }
      })

      const result = acceptTx.immediate()
      if (result.errorStatus) {
        res.status(result.errorStatus).json({ error: result.error, state: result.state })
        return
      }
      const { verificationToken, user: acceptedUser, ...body } = result
      if (verificationToken) {
        const emailSent = await deliverVerificationEmail(
          { onVerificationEmail, production: strictEmail },
          { email: acceptedUser.email, name: acceptedUser.name, token: verificationToken },
        )
        body.emailVerificationRequired = true
        body.emailSent = emailSent
        if (!strictEmail) body.verificationToken = verificationToken
      }
      res.status(result.alreadyMember ? 200 : 201).json(body)
    } catch (error) {
      next(error)
    }
  })
}

/** Build combined org-scoped member and invitation handlers. */
export function createMemberInvitationHandlers(db, { onInvitationEmail } = {}) {
  const memberHandlers = createMemberHandlers(db)

  function listInvitations(req, res) {
    const orgId = req.org.id
    const { page, limit, offset } = pagination(req, 100)
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : ''
    const clauses = ['organisation_id = ?']
    const params = [orgId]
    if (search) {
      clauses.push('(lower(id) LIKE ? OR lower(coalesce(email, \'\')) LIKE ?)')
      params.push(`%${search}%`, `%${search}%`)
    }
    const where = `WHERE ${clauses.join(' AND ')}`
    const total = db.prepare(`SELECT COUNT(*) AS count FROM invitations ${where}`).get(...params).count
    const rows = db.prepare(`
      SELECT * FROM invitations ${where}
      ORDER BY created_at DESC, id DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset)
    res.json({
      invitations: rows.map(invitationFromRow),
      pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
    })
  }

  async function createInvitation(req, res) {
    const orgId = req.org.id
    const validationError = validateInvitationCreate(req.body)
    if (validationError) {
      res.status(400).json({ error: validationError })
      return
    }
    const type = req.body.type
    const role = req.body.role
    const days = Number(req.body.days ?? 7)
    const maxUses = type === 'email' ? 1 : Number(req.body.maxUses ?? 10)
    const email = type === 'email' ? req.body.email.trim().toLowerCase() : null
    const now = new Date()
    const createdAt = now.toISOString()
    const expiresAt = new Date(now.getTime() + days * 86400000).toISOString()
    const id = `INV-${randomUUID().slice(0, 8).toUpperCase()}`
    const token = `MUNA-${randomBytes(16).toString('base64url')}`
    const tokenHash = hashInvitationToken(token)

    db.prepare(`
      INSERT INTO invitations (id, organisation_id, type, email, role, token_hash, created_by, created_at, expires_at, max_uses, uses, revoked)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)
    `).run(id, orgId, type, email, role, tokenHash, req.session.user.name, createdAt, expiresAt, maxUses)

    const row = db.prepare('SELECT * FROM invitations WHERE id = ?').get(id)
    const acceptPath = `/invite/${token}`
    // Wait for the email: serverless hosts (Vercel) pause the function as soon as the response is sent.
    let emailSent = null
    if (type === 'email' && onInvitationEmail) {
      try {
        const outcome = await onInvitationEmail({
          email,
          token,
          acceptPath,
          role,
          organisationName: req.org.name,
          inviterName: req.session?.user?.name,
        })
        emailSent = Boolean(outcome?.delivered)
      } catch {
        emailSent = false
      }
    }
    res.status(201).json({
      invitation: {
        ...invitationFromRow(row),
        token,
        acceptPath,
      },
      emailSent,
    })
  }

  function deleteInvitation(req, res) {
    const orgId = req.org.id
    const existing = db.prepare('SELECT * FROM invitations WHERE id = ? AND organisation_id = ?').get(req.params.id, orgId)
    if (!existing) {
      res.status(404).json({ error: 'Invitation not found.' })
      return
    }
    db.prepare('UPDATE invitations SET revoked = 1 WHERE id = ? AND organisation_id = ?').run(req.params.id, orgId)
    const row = db.prepare('SELECT * FROM invitations WHERE id = ? AND organisation_id = ?').get(req.params.id, orgId)
    res.json({ ok: true, invitation: invitationFromRow(row) })
  }

  return {
    ...memberHandlers,
    listInvitations,
    createInvitation,
    deleteInvitation,
  }
}

/** Register org-parameterized member/invitation endpoints (`/organisations/:orgId/...`). */
export function registerOrgScopedAdminRoutes(router, { auth, handlers }) {
  const { requireVerifiedEmail, resolveOrgContext, requireOrgAdmin } = auth
  router.get('/organisations/:orgId/members', requireAuth, requireVerifiedEmail, resolveOrgContext, handlers.listMembers)
  router.patch('/organisations/:orgId/members/:id', requireAuth, requireVerifiedEmail, resolveOrgContext, requireOrgAdmin, verifyCsrf, handlers.updateMember)
  router.delete('/organisations/:orgId/members/:id', requireAuth, requireVerifiedEmail, resolveOrgContext, requireOrgAdmin, verifyCsrf, handlers.deleteMember)
  router.get('/organisations/:orgId/invitations', requireAuth, requireVerifiedEmail, resolveOrgContext, handlers.listInvitations)
  router.post('/organisations/:orgId/invitations', requireAuth, requireVerifiedEmail, resolveOrgContext, requireOrgAdmin, verifyCsrf, handlers.createInvitation)
  router.delete('/organisations/:orgId/invitations/:id', requireAuth, requireVerifiedEmail, resolveOrgContext, requireOrgAdmin, verifyCsrf, handlers.deleteInvitation)
}

/** Register active-workspace member and invitation endpoints. */
export function registerActiveWorkspaceMemberRoutes(router, { requireOrgAdmin, handlers }) {
  router.get('/members', handlers.listMembers)
  router.patch('/members/:id', requireOrgAdmin, verifyCsrf, handlers.updateMember)
  router.delete('/members/:id', requireOrgAdmin, verifyCsrf, handlers.deleteMember)

  router.get('/invitations', handlers.listInvitations)
  router.post('/invitations', requireOrgAdmin, verifyCsrf, handlers.createInvitation)
  router.delete('/invitations/:id', requireOrgAdmin, verifyCsrf, handlers.deleteInvitation)
}
