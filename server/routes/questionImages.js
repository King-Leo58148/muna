import { randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'

const ALLOWED = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_BYTES = 1_500_000 // the browser shrinks photos before upload, so this is plenty for a clear diagram

function membershipFor(db, userId, organisationId) {
  return db.prepare("SELECT role FROM memberships WHERE user_id = ? AND organisation_id = ? AND status = 'Active'").get(userId, organisationId)
}

/**
 * Images attached to questions (circuit diagrams, maps, photos). Staff upload them; any active member of the
 * organisation, mentees included, can view them. Stored in the database so they survive serverless redeploys.
 */
export function registerQuestionImageRoutes(router, db, { requireAuth, verifyCsrf }) {
  router.post('/question-images', requireAuth, verifyCsrf, (req, res) => {
    const organisationId = (req.get('x-organisation-id') || req.session.activeOrganisationId || '').trim()
    const membership = organisationId && membershipFor(db, req.session.user.id, organisationId)
    if (!membership || membership.role === 'Mentee') {
      res.status(403).json({ error: 'Only mentors can add question images.' })
      return
    }
    const match = /^data:([a-z/+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(req.body?.dataUrl || '')
    if (!match || !ALLOWED.has(match[1])) {
      res.status(400).json({ error: 'Upload a PNG, JPEG, WebP or GIF image.' })
      return
    }
    if (Buffer.byteLength(match[2], 'base64') > MAX_BYTES) {
      res.status(413).json({ error: 'That image is too large. Use one under 1.5 MB.' })
      return
    }
    const id = `IMG-${randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`
    db.prepare('INSERT INTO question_images (id, organisation_id, mime, data, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, organisationId, match[1], match[2], new Date().toISOString())
    res.status(201).json({ id, url: `/api/question-images/${id}` })
  })

  router.get('/question-images/:id', requireAuth, (req, res) => {
    const image = db.prepare('SELECT * FROM question_images WHERE id = ?').get(req.params.id)
    if (!image || !membershipFor(db, req.session.user.id, image.organisation_id)) {
      res.status(404).json({ error: 'Image not found.' })
      return
    }
    res.set('Cache-Control', 'private, max-age=86400, immutable')
    res.type(image.mime).send(Buffer.from(image.data, 'base64'))
  })
}
