import { Buffer } from 'node:buffer'
import express from 'express'
import { requireAuth, verifyCsrf } from '../middleware/auth.js'

/** Vercel rejects request and response bodies over 4.5 MB, so chunks and playback batches stay below 4 MB. */
export const MAX_CHUNK_BYTES = 4 * 1024 * 1024
export const MAX_BATCH_BYTES = 4 * 1024 * 1024
export const MAX_RECORDING_BYTES = 600 * 1024 * 1024
/** Queued chunks from a learner who went offline may arrive after the attempt ends, within this window. */
const LATE_UPLOAD_WINDOW_MS = 6 * 60 * 60 * 1000
const ATTEMPT_ID = /^AT-[A-Z0-9-]{4,40}$/

/** Chunk sequence numbers are `segment * 10000 + n`; each segment is one recorder session (a reload starts a new one). */
export const CHUNKS_PER_SEGMENT = 10000
const segmentOf = (seq) => Math.floor(seq / CHUNKS_PER_SEGMENT)

function segmentsIn(chunks) {
  const counts = new Map()
  for (const { seq } of chunks) counts.set(segmentOf(seq), (counts.get(segmentOf(seq)) || 0) + 1)
  return [...counts.entries()].sort((a, b) => a[0] - b[0]).map(([segment, count]) => ({ segment, chunks: count }))
}

const storageUnavailable = (res) => res.status(503).json({ error: 'Camera recording storage is not set up on this server.' })

/** Learner side: accept camera recording chunks for the learner's own attempt. */
export function registerLearnerRecordingRoutes(router, { db, checkLearnerAccess, recordingStore }) {
  const rawVideo = express.raw({ type: ['video/webm', 'video/mp4', 'application/octet-stream'], limit: MAX_CHUNK_BYTES })

  router.put('/learner/attempts/:attemptId/recording/:seq', requireAuth, verifyCsrf, rawVideo, async (req, res, next) => {
    if (!recordingStore) {
      storageUnavailable(res)
      return
    }
    const attemptId = req.params.attemptId
    const seq = Number(req.params.seq)
    const menteeId = typeof req.query.menteeId === 'string' ? req.query.menteeId : ''
    if (!ATTEMPT_ID.test(attemptId) || !Number.isInteger(seq) || seq < 0 || seq > 999999) {
      res.status(400).json({ error: 'Invalid recording chunk reference.' })
      return
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: 'The recording chunk is empty.' })
      return
    }
    if (db.isReplica && !db.prepare('SELECT 1 FROM assessment_attempts WHERE id = ? AND mentee_id = ?').get(attemptId, menteeId)) {
      db.syncIfStale?.(250)
    }
    const attempt = db.prepare('SELECT * FROM assessment_attempts WHERE id = ?').get(attemptId)
    if (!attempt || attempt.mentee_id !== menteeId) {
      res.status(404).json({ error: 'Attempt not found.' })
      return
    }
    const mentee = db.prepare('SELECT * FROM mentees WHERE id = ?').get(menteeId)
    const assessment = db.prepare('SELECT * FROM assessments WHERE id = ?').get(attempt.assessment_id)
    const access = mentee ? checkLearnerAccess(req, mentee, { write: true }) : { ok: false, statusCode: 404, error: 'Attempt not found.' }
    if (!access.ok) {
      res.status(access.statusCode).json({ error: access.error })
      return
    }
    if (!assessment?.record_camera) {
      res.status(400).json({ error: 'Camera recording is not enabled for this assessment.' })
      return
    }
    if (attempt.status !== 'in_progress') {
      const endedMs = Date.parse(attempt.submitted_at || '')
      if (!Number.isFinite(endedMs) || Date.now() - endedMs > LATE_UPLOAD_WINDOW_MS) {
        res.status(409).json({ error: 'This attempt has ended and no longer accepts recording uploads.' })
        return
      }
    }
    if ((attempt.recording_bytes || 0) + req.body.length > MAX_RECORDING_BYTES) {
      res.status(413).json({ error: 'The recording for this attempt has reached its size limit.' })
      return
    }
    let previousSize
    try {
      previousSize = await recordingStore.put(attemptId, seq, req.body)
    } catch (error) {
      // 503 makes the learner's browser keep the chunk and retry later instead of losing it.
      console.error(`[recordings] ${error.message}`)
      res.status(503).json({ error: 'The recording could not be saved right now. It will be retried.' })
      return
    }
    try {
      db.prepare(`
        UPDATE assessment_attempts
        SET recording_bytes = recording_bytes + ?, recording_chunks = recording_chunks + ?
        WHERE id = ?
      `).run(req.body.length - previousSize, previousSize ? 0 : 1, attemptId)
    } catch (error) {
      next(error)
      return
    }
    res.status(201).json({ ok: true, seq })
  })
}

/**
 * Mentor side (organisation-scoped). The player asks for a segment in batches (`start` = chunk index in the
 * segment); each reply holds whole chunks up to 4 MB and `X-Recording-Next` names the next batch, if any.
 * Without `start` the whole segment streams as one file (handy on self-hosted servers).
 */
export function registerRecordingReviewRoutes(router, { db, recordingStore }) {
  function findAttempt(req) {
    return db.prepare(`
      SELECT at.* FROM assessment_attempts at
      JOIN assessments a ON a.id = at.assessment_id
      WHERE at.id = ? AND a.organisation_id = ?
    `).get(req.params.attemptId, req.org.id)
  }

  router.get('/attempts/:attemptId/recording/meta', async (req, res, next) => {
    try {
    const attempt = findAttempt(req)
    if (!attempt) {
      res.status(404).json({ error: 'Attempt not found.' })
      return
    }
    let chunks
    try {
      chunks = recordingStore ? await recordingStore.list(attempt.id) : []
    } catch (error) {
      console.error(`[recordings] ${error.message}`)
      res.status(503).json({ error: 'The recording storage could not be reached. Try again shortly.' })
      return
    }
    res.json({
      available: chunks.length > 0,
      chunks: chunks.length,
      bytes: chunks.reduce((sum, chunk) => sum + chunk.size, 0),
      segments: segmentsIn(chunks),
    })
    } catch (error) { next(error) }
  })

  router.get('/attempts/:attemptId/recording', async (req, res, next) => {
    try {
    const attempt = findAttempt(req)
    if (!attempt) {
      res.status(404).json({ error: 'Attempt not found.' })
      return
    }
    const requested = req.query.segment === undefined ? null : Number(req.query.segment)
    if (requested !== null && (!Number.isInteger(requested) || requested < 0 || requested > 99)) {
      res.status(400).json({ error: 'Invalid recording segment.' })
      return
    }
    const start = req.query.start === undefined ? null : Number(req.query.start)
    if (start !== null && (!Number.isInteger(start) || start < 0)) {
      res.status(400).json({ error: 'Invalid recording position.' })
      return
    }
    let all
    try {
      all = recordingStore ? await recordingStore.list(attempt.id) : []
    } catch (error) {
      console.error(`[recordings] ${error.message}`)
      res.status(503).json({ error: 'The recording storage could not be reached. Try again shortly.' })
      return
    }
    const segment = requested ?? segmentsIn(all)[0]?.segment ?? 0
    const chunks = all.filter((chunk) => segmentOf(chunk.seq) === segment)
    if (chunks.length === 0) {
      res.status(404).json({ error: 'No recording was uploaded for this attempt.' })
      return
    }

    // Pick the chunks for this reply: whole chunks, at least one, at most MAX_BATCH_BYTES in a batch.
    let selected = chunks
    let next = null
    if (start !== null) {
      selected = []
      let bytes = 0
      for (let index = start; index < chunks.length; index += 1) {
        if (selected.length && bytes + chunks[index].size > MAX_BATCH_BYTES) {
          next = index
          break
        }
        selected.push(chunks[index])
        bytes += chunks[index].size
      }
    }

    res.set('Content-Type', 'video/webm')
    res.set('Content-Disposition', `inline; filename="muna-${attempt.id}-part${segment + 1}.webm"`)
    res.set('Cache-Control', 'private, no-store')
    if (next !== null) res.set('X-Recording-Next', String(next))
    // Chunks from one MediaRecorder session are consecutive pieces of a single WebM stream.
    try {
      for (const chunk of selected) {
        const data = await recordingStore.read(attempt.id, chunk.seq)
        if (!res.write(data)) await new Promise((resolve) => res.once('drain', resolve))
      }
      res.end()
    } catch (error) {
      console.error(`[recordings] ${error.message}`)
      if (res.headersSent) res.destroy(error)
      else res.status(503).type('json').json({ error: 'The recording storage could not be reached. Try again shortly.' })
    }
    } catch (error) { next(error) }
  })
}
