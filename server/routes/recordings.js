import { Buffer } from 'node:buffer'
import { createReadStream, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import express from 'express'
import { requireAuth, verifyCsrf } from '../middleware/auth.js'

export const MAX_CHUNK_BYTES = 6 * 1024 * 1024
export const MAX_RECORDING_BYTES = 600 * 1024 * 1024
/** Queued chunks from a learner who went offline may arrive after the attempt ends, within this window. */
const LATE_UPLOAD_WINDOW_MS = 6 * 60 * 60 * 1000
const ATTEMPT_ID = /^AT-[A-Z0-9-]{4,40}$/

function attemptDirectory(recordingsPath, attemptId) {
  return path.join(recordingsPath, attemptId)
}

/** Chunk sequence numbers are `segment * 10000 + n`; each segment is one recorder session (a reload starts a new one). */
export const CHUNKS_PER_SEGMENT = 10000

function chunkFiles(directory, segment = null) {
  if (!existsSync(directory)) return []
  return readdirSync(directory)
    .filter((name) => /^\d{6}\.webm$/.test(name))
    .filter((name) => segment === null || Math.floor(Number(name.slice(0, 6)) / CHUNKS_PER_SEGMENT) === segment)
    .sort()
    .map((name) => path.join(directory, name))
}

function segmentsIn(files) {
  const counts = new Map()
  for (const file of files) {
    const segment = Math.floor(Number(path.basename(file).slice(0, 6)) / CHUNKS_PER_SEGMENT)
    counts.set(segment, (counts.get(segment) || 0) + 1)
  }
  return [...counts.entries()].sort((a, b) => a[0] - b[0]).map(([segment, chunks]) => ({ segment, chunks }))
}

/** Learner side: accept camera recording chunks for the learner's own attempt. */
export function registerLearnerRecordingRoutes(router, { db, checkLearnerAccess, recordingsPath }) {
  const rawVideo = express.raw({ type: ['video/webm', 'video/mp4', 'application/octet-stream'], limit: MAX_CHUNK_BYTES })

  router.put('/learner/attempts/:attemptId/recording/:seq', requireAuth, verifyCsrf, rawVideo, (req, res) => {
    if (!recordingsPath) {
      res.status(503).json({ error: 'Recording storage is not configured on this server.' })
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
    const directory = attemptDirectory(recordingsPath, attemptId)
    mkdirSync(directory, { recursive: true })
    const file = path.join(directory, `${String(seq).padStart(6, '0')}.webm`)
    const previousSize = existsSync(file) ? statSync(file).size : 0
    writeFileSync(file, req.body)
    db.prepare(`
      UPDATE assessment_attempts
      SET recording_bytes = recording_bytes + ?, recording_chunks = recording_chunks + ?
      WHERE id = ?
    `).run(req.body.length - previousSize, previousSize ? 0 : 1, attemptId)
    res.status(201).json({ ok: true, seq })
  })
}

/** Mentor side (organisation-scoped): stream an attempt's recording as one continuous WebM file. */
export function registerRecordingReviewRoutes(router, { db, recordingsPath }) {
  function findAttempt(req) {
    return db.prepare(`
      SELECT at.* FROM assessment_attempts at
      JOIN assessments a ON a.id = at.assessment_id
      WHERE at.id = ? AND a.organisation_id = ?
    `).get(req.params.attemptId, req.org.id)
  }

  router.get('/attempts/:attemptId/recording/meta', (req, res) => {
    const attempt = findAttempt(req)
    if (!attempt) {
      res.status(404).json({ error: 'Attempt not found.' })
      return
    }
    const files = recordingsPath ? chunkFiles(attemptDirectory(recordingsPath, attempt.id)) : []
    res.json({ available: files.length > 0, chunks: files.length, bytes: attempt.recording_bytes || 0, segments: segmentsIn(files) })
  })

  router.get('/attempts/:attemptId/recording', (req, res, next) => {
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
    const all = recordingsPath ? chunkFiles(attemptDirectory(recordingsPath, attempt.id)) : []
    const segment = requested ?? segmentsIn(all)[0]?.segment ?? 0
    const files = chunkFiles(attemptDirectory(recordingsPath || '', attempt.id), segment)
    if (!recordingsPath || files.length === 0) {
      res.status(404).json({ error: 'No recording was uploaded for this attempt.' })
      return
    }
    res.set('Content-Type', 'video/webm')
    res.set('Content-Disposition', `inline; filename="muna-${attempt.id}-part${segment + 1}.webm"`)
    res.set('Cache-Control', 'private, no-store')
    // Chunks from one MediaRecorder session are consecutive pieces of a single WebM stream.
    let index = 0
    const pipeNext = () => {
      if (index >= files.length) {
        res.end()
        return
      }
      const stream = createReadStream(files[index++])
      stream.on('error', next)
      stream.on('end', pipeNext)
      stream.pipe(res, { end: false })
    }
    pipeNext()
  })
}
