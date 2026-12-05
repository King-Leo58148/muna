import { Buffer } from 'node:buffer'
import { randomBytes, randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { ensureWorkspaceBootstrap, uniqueSlugForOrg } from '../db.js'
import { csrfMatches, requireAuth, verifyCsrf } from '../middleware/auth.js'
import { hashInvitationToken, validateNameAndEmail } from '../lib/validation.js'
import { createVerificationTokenForUser, getUserOrganisations } from '../lib/workspaceHelpers.js'
import { deliverVerificationEmail } from '../lib/verificationEmail.js'
import { registerOAuthRoutes } from './oauth.js'

/** Register authentication, signup, verification, and session lifecycle routes. */
export function registerAuthRoutes(router, {
  db,
  setupCode,
  production,
  onScreenVerification = false,
  orgName,
  orgSlug,
  authLimiter,
  loginLimiter = (req, res, next) => next(),
  onVerificationEmail,
  onPasswordResetEmail,
  oauth,
}) {
  // Email-only verification applies in production unless the operator opted into on-screen links (no SMTP yet).
  const strictEmail = production && !onScreenVerification
  const sendVerificationEmail = (payload) => deliverVerificationEmail({ onVerificationEmail, production: strictEmail }, payload)

  /** Rotate the session id and store the signed-in user; calls back with the public session payload. */
  function establishSession(req, user, preferredOrgId, done) {
    const organisations = getUserOrganisations(db, user.id, user.email)
    const activeOrg = (preferredOrgId && organisations.find((o) => o.id === preferredOrgId || o.slug === preferredOrgId))
      || organisations[0]
      || null
    const adminRow = db.prepare('SELECT email FROM admin_account WHERE id = 1').get()
    const isBootstrapAdmin = Boolean(adminRow && adminRow.email === user.email.toLowerCase())
    req.session.regenerate((error) => {
      if (error) {
        done(error)
        return
      }
      const userSession = {
        id: user.id,
        email: user.email,
        name: user.name,
        emailVerified: Boolean(user.email_verified_at),
        role: isBootstrapAdmin ? 'admin' : (activeOrg?.role || 'Mentee'),
      }
      req.session.user = userSession
      req.session.admin = userSession
      req.session.activeOrganisationId = activeOrg?.id || null
      req.session.csrfToken = randomBytes(32).toString('hex')
      req.session.save((saveError) => {
        if (saveError) {
          done(saveError)
          return
        }
        done(null, {
          user: userSession,
          organisation: activeOrg,
          organisations,
          csrfToken: req.session.csrfToken,
        })
      })
    })
  }

  function signUserIn(req, res, next, user, preferredOrgId = null, { statusCode = 200, extra = {} } = {}) {
    establishSession(req, user, preferredOrgId, (error, payload) => {
      if (error) {
        next(error)
        return
      }
      res.status(statusCode).json({ ...payload, ...extra })
    })
  }

  registerOAuthRoutes(router, { db, production, oauth, establishSession })

  router.get('/auth/csrf', (req, res) => {
    if (!req.session.csrfToken) {
      req.session.csrfToken = randomBytes(32).toString('hex')
    }
    res.json({ csrfToken: req.session.csrfToken })
  })

  router.get('/auth/status', (req, res) => {
    res.json({ setupRequired: !db.prepare('SELECT 1 FROM admin_account WHERE id = 1').get() })
  })

  router.post('/auth/setup', (req, res, next) => {
    if (db.prepare('SELECT 1 FROM admin_account WHERE id = 1').get()) {
      res.status(403).json({ error: 'An admin account has already been created.' })
      return
    }
    next()
  }, authLimiter, verifyCsrf, async (req, res, next) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''
      const password = typeof req.body?.password === 'string' ? req.body.password : ''
      const confirmPassword = typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : ''
      const submittedCode = typeof req.body?.setupCode === 'string' ? req.body.setupCode : ''
      const identityError = validateNameAndEmail(name, email)
      if (identityError) {
        res.status(400).json(identityError)
        return
      }
      if (password.length < 10) {
        res.status(400).json({ error: 'Your password must be at least 10 characters long.', field: 'password' })
        return
      }
      if (Buffer.byteLength(password, 'utf8') > 72) {
        res.status(400).json({ error: 'Your password must be no more than 72 UTF-8 bytes.', field: 'password' })
        return
      }
      if (password !== confirmPassword) {
        res.status(400).json({ error: 'Your passwords do not match.', field: 'confirmPassword' })
        return
      }
      if (!csrfMatches(setupCode, submittedCode)) {
        res.status(403).json({ error: 'The setup code is incorrect.', field: 'setupCode' })
        return
      }

      const passwordHash = await bcrypt.hash(password, 12)
      const createAdmin = db.transaction(() => {
        if (db.prepare('SELECT 1 FROM admin_account WHERE id = 1').get()) return false
        db.prepare('INSERT INTO admin_account (id, name, email, password_hash) VALUES (1, ?, ?, ?)')
          .run(name, email, passwordHash)
        return true
      })
      if (!createAdmin.immediate()) {
        res.status(403).json({ error: 'An admin account has already been created.' })
        return
      }
      const bootstrapped = ensureWorkspaceBootstrap(db, { adminEmail: email, adminName: name, passwordHash, orgName, orgSlug })
      signUserIn(req, res, next, bootstrapped.ownerUser, bootstrapped.organisation.id)
    } catch (error) {
      next(error)
    }
  })

  router.post('/auth/signup', authLimiter, verifyCsrf, async (req, res, next) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''
      const password = typeof req.body?.password === 'string' ? req.body.password : ''
      const organisationName = typeof req.body?.organisationName === 'string' ? req.body.organisationName.trim() : ''
      const requestedSlug = typeof req.body?.slug === 'string' ? req.body.slug.trim().toLowerCase() : ''

      const identityError = validateNameAndEmail(name, email)
      if (identityError) {
        res.status(400).json(identityError)
        return
      }
      if (password.length < 8) {
        res.status(400).json({ error: 'Password must be at least 8 characters long.', field: 'password' })
        return
      }
      if (Buffer.byteLength(password, 'utf8') > 72) {
        res.status(400).json({ error: 'Password must be no more than 72 UTF-8 bytes.', field: 'password' })
        return
      }
      if (organisationName.length < 2 || organisationName.length > 120) {
        res.status(400).json({ error: 'Organisation name must be between 2 and 120 characters.', field: 'organisationName' })
        return
      }
      if (requestedSlug && !/^[a-z0-9][a-z0-9-]{1,47}$/.test(requestedSlug)) {
        res.status(400).json({ error: 'Organisation slug must be 2–48 lowercase letters, numbers, or hyphens.', field: 'slug' })
        return
      }

      const existingUser = db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(email)
      if (existingUser) {
        res.status(409).json({ error: 'An account with this email already exists.', field: 'email' })
        return
      }

      const passwordHash = await bcrypt.hash(password, 10)
      const signupTx = db.transaction(() => {
        if (db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(email)) {
          return { statusCode: 409, error: 'An account with this email already exists.', field: 'email' }
        }
        const slug = requestedSlug || uniqueSlugForOrg(db, organisationName)
        if (db.prepare('SELECT 1 FROM organisations WHERE slug = ?').get(slug)) {
          return { statusCode: 409, error: 'This organisation slug is already taken.', field: 'slug' }
        }
        const now = new Date().toISOString()
        const userId = `U-${randomUUID().slice(0, 8).toUpperCase()}`
        const orgId = `ORG-${randomUUID().slice(0, 8).toUpperCase()}`
        const membershipId = `MEM-${randomUUID().slice(0, 8).toUpperCase()}`

        db.prepare(`
          INSERT INTO users (id, email, name, password_hash, email_verified_at, created_at)
          VALUES (?, ?, ?, ?, NULL, ?)
        `).run(userId, email, name, passwordHash, now)
        db.prepare(`
          INSERT INTO organisations (id, slug, name, join_code, allow_workspace_join, created_at)
          VALUES (?, ?, ?, ?, 1, ?)
        `).run(orgId, slug, organisationName, orgId, now)
        db.prepare(`
          INSERT INTO memberships (id, user_id, organisation_id, role, status, joined_at)
          VALUES (?, ?, ?, 'Owner', 'Active', ?)
        `).run(membershipId, userId, orgId, now)

        const verificationToken = createVerificationTokenForUser(db, userId)
        const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId)
        return { user, orgId, verificationToken }
      })

      const outcome = signupTx.immediate()
      if (outcome.error) {
        res.status(outcome.statusCode).json({ error: outcome.error, field: outcome.field })
        return
      }
      const emailSent = await sendVerificationEmail({ email, name, token: outcome.verificationToken })
      signUserIn(req, res, next, outcome.user, outcome.orgId, {
        statusCode: 201,
        extra: strictEmail
          ? { emailVerificationRequired: true, emailSent }
          : { emailVerificationRequired: true, verificationToken: outcome.verificationToken },
      })
    } catch (error) {
      next(error)
    }
  })

  router.post('/auth/verify-email', authLimiter, verifyCsrf, (req, res) => {
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : ''
    if (!token || token.length > 200) {
      res.status(400).json({ error: 'A verification token is required.', field: 'token' })
      return
    }
    const tokenHash = hashInvitationToken(token)
    const row = db.prepare('SELECT * FROM email_verification_tokens WHERE token_hash = ?').get(tokenHash)
    if (!row) {
      res.status(400).json({ error: 'Invalid or already used verification token.' })
      return
    }
    if (Date.parse(row.expires_at) <= Date.now()) {
      db.prepare('DELETE FROM email_verification_tokens WHERE token_hash = ?').run(tokenHash)
      res.status(410).json({ error: 'Verification token has expired. Request a new verification email.' })
      return
    }
    const now = new Date().toISOString()
    db.transaction(() => {
      db.prepare('UPDATE users SET email_verified_at = ? WHERE id = ?').run(now, row.user_id)
      db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(row.user_id)
    })()
    if (req.session?.user?.id === row.user_id) {
      req.session.user.emailVerified = true
    }
    res.json({ ok: true, emailVerified: true })
  })

  router.post('/auth/resend-verification', requireAuth, authLimiter, verifyCsrf, async (req, res, next) => {
    try {
      const userId = req.session.user?.id
      const user = userId ? db.prepare('SELECT * FROM users WHERE id = ?').get(userId) : null
      if (!user) {
        res.status(404).json({ error: 'User account not found.' })
        return
      }
      if (user.email_verified_at) {
        res.json({ ok: true, alreadyVerified: true })
        return
      }
      const verificationToken = createVerificationTokenForUser(db, user.id)
      const emailSent = await sendVerificationEmail({ email: user.email, name: user.name, token: verificationToken })
      if (strictEmail && !emailSent) {
        res.status(503).json({ error: 'Could not send the verification email. Try again later.' })
        return
      }
      res.json(strictEmail ? { ok: true } : { ok: true, verificationToken })
    } catch (error) {
      next(error)
    }
  })

  // Always answers the same way, so the form never reveals which emails have accounts.
  router.post('/auth/forgot-password', authLimiter, verifyCsrf, async (req, res, next) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''
      if (!email || email.length > 254 || !email.includes('@')) {
        res.status(400).json({ error: 'Enter the email address you use for Muna.', field: 'email' })
        return
      }
      const user = db.prepare('SELECT id, email, name FROM users WHERE lower(email) = ?').get(email)
      if (user && onPasswordResetEmail) {
        const token = randomBytes(32).toString('base64url')
        const now = new Date()
        db.transaction(() => {
          db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ?').run(user.id)
          db.prepare('INSERT INTO password_reset_tokens (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
            .run(hashInvitationToken(token), user.id, new Date(now.getTime() + 60 * 60 * 1000).toISOString(), now.toISOString())
        })()
        await Promise.resolve(onPasswordResetEmail({ email: user.email, name: user.name, token })).catch(() => {})
      }
      res.json({ ok: true })
    } catch (error) {
      next(error)
    }
  })

  router.post('/auth/reset-password', authLimiter, verifyCsrf, async (req, res, next) => {
    try {
      const token = typeof req.body?.token === 'string' ? req.body.token.trim() : ''
      const password = typeof req.body?.password === 'string' ? req.body.password : ''
      if (!token || token.length > 200) {
        res.status(400).json({ error: 'This reset link is invalid. Request a new one.' })
        return
      }
      if (password.length < 8) {
        res.status(400).json({ error: 'Password must be at least 8 characters long.', field: 'password' })
        return
      }
      if (Buffer.byteLength(password, 'utf8') > 72) {
        res.status(400).json({ error: 'Password must be no more than 72 UTF-8 bytes.', field: 'password' })
        return
      }
      const tokenHash = hashInvitationToken(token)
      const row = db.prepare('SELECT * FROM password_reset_tokens WHERE token_hash = ?').get(tokenHash)
      if (!row || Date.parse(row.expires_at) <= Date.now()) {
        if (row) db.prepare('DELETE FROM password_reset_tokens WHERE token_hash = ?').run(tokenHash)
        res.status(400).json({ error: 'This reset link is invalid or has expired. Request a new one.' })
        return
      }
      const passwordHash = await bcrypt.hash(password, 10)
      const now = new Date().toISOString()
      const used = db.transaction(() => {
        // Deleting first makes the link single-use even if two requests race.
        if (!db.prepare('DELETE FROM password_reset_tokens WHERE token_hash = ?').run(tokenHash).changes) return false
        db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ?').run(row.user_id)
        // Opening the emailed link proves the address, so it counts as verified.
        db.prepare('UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?')
          .run(passwordHash, now, row.user_id)
        const user = db.prepare('SELECT email FROM users WHERE id = ?').get(row.user_id)
        db.prepare('UPDATE admin_account SET password_hash = ? WHERE id = 1 AND lower(email) = lower(?)').run(passwordHash, user?.email || '')
        // Sign the account out everywhere, so whoever knew the old password loses access too.
        db.prepare("DELETE FROM sessions WHERE json_extract(data, '$.user.id') = ?").run(row.user_id)
        return true
      }).immediate()
      if (!used) {
        res.status(400).json({ error: 'This reset link has already been used. Request a new one.' })
        return
      }
      res.json({ ok: true })
    } catch (error) {
      next(error)
    }
  })

  router.post('/auth/login', authLimiter, loginLimiter, verifyCsrf, async (req, res, next) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''
      const password = typeof req.body?.password === 'string' ? req.body.password : ''
      if (!email || !password) {
        res.status(401).json({ error: 'Invalid email or password.' })
        return
      }

      let user = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(email)
      const admin = db.prepare('SELECT name, email, password_hash FROM admin_account WHERE id = 1').get()

      if (user && user.password_hash) {
        const matches = await bcrypt.compare(password, user.password_hash)
        if (!matches) {
          res.status(401).json({ error: 'Invalid email or password.' })
          return
        }
      } else if (admin && email === admin.email && await bcrypt.compare(password, admin.password_hash)) {
        const bootstrapped = ensureWorkspaceBootstrap(db, {
          adminEmail: admin.email,
          adminName: admin.name,
          passwordHash: admin.password_hash,
          orgName,
          orgSlug,
        })
        user = bootstrapped.ownerUser
      } else {
        res.status(401).json({ error: 'Invalid email or password.' })
        return
      }

      signUserIn(req, res, next, user)
    } catch (error) {
      next(error)
    }
  })

  router.get('/auth/me', requireAuth, (req, res) => {
    const userId = req.session.user?.id
    const userRow = userId ? db.prepare('SELECT * FROM users WHERE id = ?').get(userId) : null
    if (!userRow) {
      res.status(401).json({ error: 'Sign-in is required.' })
      return
    }
    const organisations = getUserOrganisations(db, userRow.id, userRow.email)
    const activeOrg = organisations.find((o) => o.id === req.session.activeOrganisationId) || organisations[0] || null
    req.session.user = {
      ...req.session.user,
      emailVerified: Boolean(userRow.email_verified_at),
    }
    req.session.activeOrganisationId = activeOrg?.id || null
    res.json({
      user: req.session.user,
      organisation: activeOrg,
      organisations,
    })
  })

  router.post('/auth/logout', requireAuth, verifyCsrf, (req, res, next) => {
    req.session.destroy((error) => {
      if (error) {
        next(error)
        return
      }
      res.clearCookie('muna.sid', { httpOnly: true, sameSite: 'strict', secure: production, path: '/' })
      res.json({ ok: true })
    })
  })
}
