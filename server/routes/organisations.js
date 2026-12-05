import { randomUUID } from 'node:crypto'
import { uniqueSlugForOrg } from '../db.js'
import { requireAuth, verifyCsrf } from '../middleware/auth.js'
import { generateWorkspaceJoinCode, getUserOrganisations } from '../lib/workspaceHelpers.js'

/** Resolve the caller's active workspace membership when updating workspace join settings. */
function resolveStaffOrg(db, req, res) {
  const orgKey = (typeof req.get('x-organisation-id') === 'string' && req.get('x-organisation-id').trim())
    || req.session?.activeOrganisationId
    || ''
  const row = orgKey
    ? db.prepare(`
        SELECT o.id, o.slug, o.name, o.join_code, o.allow_workspace_join, m.role, m.status
        FROM memberships m
        JOIN organisations o ON o.id = m.organisation_id
        WHERE m.user_id = ? AND (o.id = ? OR o.slug = ?)
      `).get(req.session.user.id, orgKey, orgKey)
    : db.prepare(`
        SELECT o.id, o.slug, o.name, o.join_code, o.allow_workspace_join, m.role, m.status
        FROM memberships m
        JOIN organisations o ON o.id = m.organisation_id
        WHERE m.user_id = ? AND m.status = 'Active'
        ORDER BY CASE m.role WHEN 'Owner' THEN 0 WHEN 'Admin' THEN 1 WHEN 'Mentor' THEN 2 ELSE 3 END, m.joined_at ASC
        LIMIT 1
      `).get(req.session.user.id)
  if (!row || row.status !== 'Active') {
    res.status(403).json({ error: 'You do not have access to this organisation.' })
    return null
  }
  if (!['Owner', 'Admin'].includes(row.role)) {
    res.status(403).json({ error: 'Only workspace owners or admins can change workspace join settings.' })
    return null
  }
  return row
}

/** Register multi-organisation listing, creation, switching, and join-code management routes. */
export function registerOrganisationRoutes(router, { db, requireVerifiedEmail }) {
  router.get('/organisations', requireAuth, (req, res) => {
    const organisations = getUserOrganisations(db, req.session.user.id, req.session.user.email)
    res.json({
      organisations,
      activeOrganisationId: req.session.activeOrganisationId || organisations[0]?.id || null,
    })
  })

  router.post('/organisations', requireAuth, requireVerifiedEmail, verifyCsrf, (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
    if (name.length < 2 || name.length > 120) {
      res.status(400).json({ error: 'Organisation name must be between 2 and 120 characters.', field: 'organisationName' })
      return
    }
    const createdAt = new Date().toISOString()
    const createdOrg = db.transaction(() => {
      const id = `ORG-${randomUUID().slice(0, 8).toUpperCase()}`
      const slug = uniqueSlugForOrg(db, name)
      db.prepare('INSERT INTO organisations (id, slug, name, join_code, allow_workspace_join, created_at) VALUES (?, ?, ?, ?, 1, ?)').run(id, slug, name, id, createdAt)
      db.prepare(`
        INSERT INTO memberships (id, user_id, organisation_id, role, status, joined_at)
        VALUES (?, ?, ?, 'Owner', 'Active', ?)
      `).run(`MEM-${randomUUID().slice(0, 8).toUpperCase()}`, req.session.user.id, id, createdAt)
      return { id, slug, name, role: 'Owner', status: 'Active', joinedAt: createdAt, joinCode: id, allowWorkspaceJoin: true }
    })()
    req.session.activeOrganisationId = createdOrg.id
    res.status(201).json({ organisation: createdOrg })
  })

  router.post('/organisations/join-code/rotate', requireAuth, requireVerifiedEmail, verifyCsrf, (req, res) => {
    const org = resolveStaffOrg(db, req, res)
    if (!org) return
    const nextCode = generateWorkspaceJoinCode()
    db.prepare('UPDATE organisations SET join_code = ? WHERE id = ?').run(nextCode, org.id)
    res.json({ joinCode: nextCode, allowWorkspaceJoin: Boolean(org.allow_workspace_join ?? 1) })
  })

  router.patch('/organisations/join-code', requireAuth, requireVerifiedEmail, verifyCsrf, (req, res) => {
    const org = resolveStaffOrg(db, req, res)
    if (!org) return
    if (typeof req.body?.allowWorkspaceJoin !== 'boolean') {
      res.status(400).json({ error: 'Specify whether workspace joining is enabled.' })
      return
    }
    const enabled = req.body.allowWorkspaceJoin ? 1 : 0
    db.prepare('UPDATE organisations SET allow_workspace_join = ? WHERE id = ?').run(enabled, org.id)
    res.json({ joinCode: org.join_code || org.id, allowWorkspaceJoin: Boolean(enabled) })
  })

  router.post('/organisations/switch', requireAuth, verifyCsrf, (req, res) => {
    const target = typeof req.body?.organisationId === 'string' && req.body.organisationId.trim()
      ? req.body.organisationId.trim()
      : (typeof req.body?.slug === 'string' ? req.body.slug.trim() : '')
    const organisations = getUserOrganisations(db, req.session.user.id, req.session.user.email)
    const matched = organisations.find((org) => org.id === target || org.slug === target)
    if (!matched) {
      res.status(403).json({ error: 'You do not have access to this organisation.' })
      return
    }
    req.session.activeOrganisationId = matched.id
    res.json({ organisation: matched, organisations })
  })
}
