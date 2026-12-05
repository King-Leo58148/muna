import { randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import rateLimit from 'express-rate-limit'
import { questionFromRow } from '../db.js'
import { requireAuth, verifyCsrf } from '../middleware/auth.js'
import { verifySebRequest } from '../lib/seb.js'
import {
  EXPIRY_GRACE_MS,
  buildAttemptReview,
  checkAttemptSession,
  expireOverdueAttemptIfNeeded,
  finalizeAttemptRecord,
  getAttemptAllowance,
  getAvailabilityState,
  getOrderedLearnerQuestions,
  isSequential,
  mergeDraftAnswers,
  parseJsonObject,
  recordSecurityEvent,
  resultsAreVisible,
  sessionFingerprint,
  shuffleList,
} from '../lib/assessmentDelivery.js'

function serializeActiveAttempt(row) {
  return {
    id: row.id,
    startedAt: row.started_at,
    expiresAt: row.expires_at || null,
    lastSavedAt: row.last_saved_at || null,
    draftAnswers: parseJsonObject(row.draft_answers_json),
    furthestPosition: row.furthest_position || 0,
    violations: row.violation_count || 0,
  }
}

/** Results the learner may see right after an attempt ends, honouring the feedback policy. */
function learnerResult(db, assessment, menteeId, finalizedAttempt, extra = {}) {
  const showResults = resultsAreVisible(assessment)
  const allowance = getAttemptAllowance(db, assessment, menteeId)
  const attemptCount = db.prepare(`
    SELECT COUNT(*) AS count FROM assessment_attempts WHERE assessment_id = ? AND mentee_id = ?
  `).get(assessment.id, menteeId).count
  return {
    id: finalizedAttempt.id,
    status: finalizedAttempt.status,
    terminationReason: finalizedAttempt.terminationReason || null,
    score: showResults ? finalizedAttempt.score : null,
    earnedPoints: showResults ? finalizedAttempt.earnedPoints : null,
    maxPoints: showResults ? finalizedAttempt.maxPoints : null,
    resultsVisible: showResults,
    gradingStatus: finalizedAttempt.gradingStatus,
    needsManualGrading: finalizedAttempt.needsManualGrading,
    submittedAt: finalizedAttempt.submittedAt,
    attemptCount,
    maxAttempts: allowance.allowedAttempts,
    review: buildAttemptReview(db, assessment, finalizedAttempt.id, {
      showResults,
      revealAnswers: showResults && attemptCount >= allowance.allowedAttempts,
    }),
    ...extra,
  }
}

function questionCountFor(db, assessmentId) {
  return db.prepare('SELECT COUNT(*) AS count FROM assessment_questions WHERE assessment_id = ?').get(assessmentId).count
}

/** Register learner attempt start, autosave draft persistence, and final submission routes. */
export function registerLearnerAttemptRoutes(router, { db, checkLearnerAccess }) {
  // Wrong start/exit passwords are throttled per signed-in user so they cannot be guessed.
  const passwordLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `exam-pw:${req.session?.user?.id || 'anon'}`,
    message: { error: 'Too many incorrect passwords. Wait 15 minutes, or ask your mentor for help.' },
  })

  /** Load and authorize the attempt, assessment, and mentee behind an attempt-scoped learner request. */
  function loadAttemptContext(req, attemptId, menteeId) {
    const attempt = db.prepare('SELECT * FROM assessment_attempts WHERE id = ?').get(attemptId)
    if (!attempt || attempt.mentee_id !== menteeId) return { statusCode: 404, error: 'Active attempt not found.' }
    const assessment = db.prepare('SELECT * FROM assessments WHERE id = ?').get(attempt.assessment_id)
    const mentee = db.prepare('SELECT * FROM mentees WHERE id = ?').get(menteeId)
    if (!assessment || !mentee) return { statusCode: 404, error: 'Assessment not found.' }
    const access = checkLearnerAccess(req, mentee, { write: true })
    if (!access.ok) return { statusCode: access.statusCode, error: access.error, emailVerificationRequired: access.emailVerificationRequired }
    const sebCheck = verifySebRequest(req, assessment)
    if (!sebCheck.ok) return { statusCode: 403, error: sebCheck.error, sebRequired: true }
    return { attempt, assessment, mentee }
  }

  function sendError(res, outcome) {
    res.status(outcome.statusCode).json({
      error: outcome.error,
      ...(outcome.sebRequired ? { sebRequired: true } : {}),
      ...(outcome.emailVerificationRequired ? { emailVerificationRequired: true } : {}),
      ...(outcome.startPasswordRequired ? { startPasswordRequired: true } : {}),
      ...(outcome.field ? { field: outcome.field } : {}),
    })
  }

  router.post('/learner/assessments/:id/start', requireAuth, verifyCsrf, passwordLimiter, (req, res) => {
    const menteeId = typeof req.body?.menteeId === 'string' ? req.body.menteeId : ''
    const suppliedStartPassword = typeof req.body?.startPassword === 'string' ? req.body.startPassword.trim() : ''
    if (db.isReplica) {
      db.syncIfStale?.(250)
    }

    // Perform read-only validation and active-attempt resume outside the IMMEDIATE write lock so
    // rejected requests or returning learners never serialize behind new-attempt writes.
    const validateStartEligibility = () => {
      const assessment = db.prepare('SELECT * FROM assessments WHERE id = ?').get(req.params.id)
      if (!assessment) return { statusCode: 404, error: 'Assessment not found.' }
      if (assessment.status !== 'Published') return { statusCode: 400, error: 'This assessment is not accepting attempts.' }
      const assignment = db.prepare(`
        SELECT 1 FROM assessment_assignments WHERE assessment_id = ? AND mentee_id = ?
      `).get(req.params.id, menteeId)
      const mentee = db.prepare('SELECT * FROM mentees WHERE id = ?').get(menteeId)
      if (!assignment || !mentee || (mentee.organisation_id || 'ORG-DEFAULT') !== (assessment.organisation_id || 'ORG-DEFAULT')) {
        return { statusCode: 403, error: 'This assessment is not assigned to the mentee.' }
      }
      const access = checkLearnerAccess(req, mentee, { write: true })
      if (!access.ok) return { statusCode: access.statusCode, error: access.error, emailVerificationRequired: access.emailVerificationRequired }
      const sebCheck = verifySebRequest(req, assessment)
      if (!sebCheck.ok) return { statusCode: 403, error: sebCheck.error, sebRequired: true }
      const availability = getAvailabilityState(assessment)
      if (availability === 'upcoming') return { statusCode: 403, error: 'This assessment is not open yet.' }
      return { assessment, mentee, availability }
    }

    const precheck = validateStartEligibility()
    if (precheck.error) {
      sendError(res, precheck)
      return
    }

    const existingPrecheck = db.prepare(`
      SELECT * FROM assessment_attempts
      WHERE assessment_id = ? AND mentee_id = ? AND status = 'in_progress'
      ORDER BY started_at DESC LIMIT 1
    `).get(req.params.id, menteeId)
    if (existingPrecheck) {
      const activeExpiresMs = existingPrecheck.expires_at ? Date.parse(existingPrecheck.expires_at) : NaN
      if (!Number.isFinite(activeExpiresMs) || Date.now() < activeExpiresMs) {
        if (existingPrecheck.session_fingerprint !== sessionFingerprint(req)) {
          checkAttemptSession(db, req, { attempt: existingPrecheck, assessment: precheck.assessment, mentee: precheck.mentee })
        }
        res.status(200).json({
          attempt: serializeActiveAttempt(existingPrecheck),
          questions: getOrderedLearnerQuestions(db, precheck.assessment.id, existingPrecheck, precheck.assessment),
          totalQuestions: questionCountFor(db, precheck.assessment.id),
          resumed: true,
        })
        return
      }
    }

    if (precheck.availability === 'closed') {
      sendError(res, { statusCode: 403, error: 'The availability window for this assessment has closed.' })
      return
    }
    // Compare outside the write transaction so hashing never holds the database lock.
    const startPasswordOk = !precheck.assessment.start_password_hash
      || (suppliedStartPassword.length > 0 && suppliedStartPassword.length <= 64
        && bcrypt.compareSync(suppliedStartPassword, precheck.assessment.start_password_hash))
    if (!startPasswordOk) {
      sendError(res, suppliedStartPassword
        ? { statusCode: 403, error: 'That start password is incorrect.', startPasswordRequired: true, field: 'startPassword' }
        : { statusCode: 403, error: 'Enter the start password from your mentor to begin.', startPasswordRequired: true, field: 'startPassword' })
      return
    }

    const startTx = db.transaction(() => {
      const checked = validateStartEligibility()
      if (checked.error) return checked
      const { assessment, mentee, availability } = checked

      const existingActive = db.prepare(`
        SELECT * FROM assessment_attempts
        WHERE assessment_id = ? AND mentee_id = ? AND status = 'in_progress'
        ORDER BY started_at DESC LIMIT 1
      `).get(req.params.id, menteeId)
      if (existingActive) {
        const activeExpiresMs = existingActive.expires_at ? Date.parse(existingActive.expires_at) : NaN
        if (!Number.isFinite(activeExpiresMs) || Date.now() < activeExpiresMs) {
          checkAttemptSession(db, req, { attempt: existingActive, assessment, mentee })
          return {
            statusCode: 200,
            resumed: true,
            attempt: serializeActiveAttempt(existingActive),
            questions: getOrderedLearnerQuestions(db, assessment.id, existingActive, assessment),
            totalQuestions: questionCountFor(db, assessment.id),
          }
        }
        finalizeAttemptRecord(db, {
          assessment,
          mentee,
          submittedAnswers: parseJsonObject(existingActive.draft_answers_json),
          existingAttempt: existingActive,
          status: 'expired',
          submittedAt: existingActive.expires_at,
          allowPartial: true,
        })
      }

      if (availability === 'closed') {
        return { statusCode: 403, error: 'The availability window for this assessment has closed.' }
      }

      const usedCount = db.prepare(`
        SELECT COUNT(*) AS count FROM assessment_attempts
        WHERE assessment_id = ? AND mentee_id = ?
      `).get(req.params.id, menteeId).count
      const allowance = getAttemptAllowance(db, assessment, menteeId)
      if (usedCount >= allowance.allowedAttempts) {
        return { statusCode: 409, error: 'The maximum number of attempts has been reached.' }
      }

      const questionRows = db.prepare(`
        SELECT q.* FROM assessment_questions aq
        JOIN questions q ON q.id = aq.question_id
        WHERE aq.assessment_id = ? ORDER BY aq.position
      `).all(assessment.id)
      const baseIds = questionRows.map((q) => q.id)
      const questionOrder = assessment.shuffle_questions ? shuffleList(baseIds) : baseIds
      const optionOrders = {}
      if (assessment.shuffle_options) {
        for (const row of questionRows) {
          const parsed = questionFromRow(row)
          if ((parsed.type === 'mcq' || parsed.type === 'multi_select') && Array.isArray(parsed.options)) {
            optionOrders[parsed.id] = shuffleList(parsed.options)
          }
        }
      }

      const nowMs = Date.now()
      const startedAt = new Date(nowMs).toISOString()
      const untilMs = assessment.available_until ? Date.parse(assessment.available_until) : NaN
      let expiresAt = null
      if (assessment.time_limit_minutes) {
        let endMs = nowMs + assessment.time_limit_minutes * 60 * 1000
        if (Number.isFinite(untilMs)) endMs = Math.min(endMs, untilMs)
        expiresAt = new Date(endMs).toISOString()
      } else if (Number.isFinite(untilMs)) {
        expiresAt = new Date(untilMs).toISOString()
      }

      const attemptId = `AT-${randomUUID().slice(0, 8).toUpperCase()}`
      db.prepare(`
        INSERT INTO assessment_attempts (
          id, assessment_id, mentee_id, answers_json, score, grading_status, earned_points, max_points,
          status, started_at, expires_at, draft_answers_json, question_order_json, option_orders_json,
          last_saved_at, session_fingerprint, furthest_position, submitted_at
        )
        VALUES (?, ?, ?, '[]', '0 / 0', 'Graded', 0, 0, 'in_progress', ?, ?, '{}', ?, ?, ?, ?, 0, '')
      `).run(
        attemptId,
        assessment.id,
        menteeId,
        startedAt,
        expiresAt,
        JSON.stringify(questionOrder),
        JSON.stringify(optionOrders),
        startedAt,
        sessionFingerprint(req),
      )
      const createdRow = db.prepare('SELECT * FROM assessment_attempts WHERE id = ?').get(attemptId)
      return {
        statusCode: 201,
        resumed: false,
        attempt: serializeActiveAttempt(createdRow),
        questions: getOrderedLearnerQuestions(db, assessment.id, createdRow, assessment),
        totalQuestions: baseIds.length,
      }
    })

    const outcome = startTx.immediate()
    if (outcome.error) {
      sendError(res, outcome)
      return
    }
    res.status(outcome.statusCode).json({
      attempt: outcome.attempt,
      questions: outcome.questions,
      totalQuestions: outcome.totalQuestions,
      resumed: outcome.resumed,
    })
  })

  function ensureReplicaAttemptSynced(attemptId, menteeId) {
    if (!db.isReplica) return
    const exists = db.prepare('SELECT 1 FROM assessment_attempts WHERE id = ? AND mentee_id = ?').get(attemptId, menteeId)
    if (!exists) db.syncIfStale?.(250)
  }

  router.put('/learner/attempts/:attemptId/responses', requireAuth, verifyCsrf, (req, res) => {
    const menteeId = typeof req.body?.menteeId === 'string' ? req.body.menteeId : ''
    const answers = req.body?.answers
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
      res.status(400).json({ error: 'Answers object is required.' })
      return
    }
    ensureReplicaAttemptSynced(req.params.attemptId, menteeId)
    const preContext = loadAttemptContext(req, req.params.attemptId, menteeId)
    if (preContext.error) {
      sendError(res, preContext)
      return
    }
    if (preContext.attempt.status !== 'in_progress') {
      res.status(409).json({ error: 'This attempt has already been submitted.' })
      return
    }
    const saveTx = db.transaction(() => {
      const context = loadAttemptContext(req, req.params.attemptId, menteeId)
      if (context.error) return context
      const { attempt, assessment, mentee } = context
      const expired = expireOverdueAttemptIfNeeded(db, assessment, mentee, attempt)
      if (expired) {
        return {
          statusCode: 409,
          error: 'Time expired. Your last saved responses were automatically submitted.',
          expired: true,
          attempt: learnerResult(db, assessment, menteeId, expired.attempt),
        }
      }
      if (attempt.status !== 'in_progress') {
        return { statusCode: 409, error: 'This attempt has already been submitted.' }
      }
      checkAttemptSession(db, req, { attempt, assessment, mentee })
      const merged = mergeDraftAnswers(db, { assessment, attempt, incoming: answers, requestedPosition: req.body?.position })
      const now = new Date().toISOString()
      db.prepare(`
        UPDATE assessment_attempts SET draft_answers_json = ?, last_saved_at = ?, furthest_position = ?
        WHERE id = ? AND status = 'in_progress'
      `).run(JSON.stringify(merged.answers), now, merged.furthestPosition, attempt.id)
      const updated = { ...attempt, furthest_position: merged.furthestPosition }
      return {
        statusCode: merged.error ? 422 : 200,
        ...(merged.error ? { error: merged.error } : {}),
        ok: !merged.error,
        lastSavedAt: now,
        furthestPosition: merged.furthestPosition,
        ...(isSequential(assessment) ? { questions: getOrderedLearnerQuestions(db, assessment.id, updated, assessment) } : {}),
      }
    })
    const outcome = saveTx.immediate()
    const { statusCode, ...body } = outcome
    res.status(statusCode).json(body)
  })

  router.post('/learner/assessments/:id/attempts', requireAuth, verifyCsrf, (req, res) => {
    const menteeId = typeof req.body?.menteeId === 'string' ? req.body.menteeId : ''
    const attemptId = typeof req.body?.attemptId === 'string' ? req.body.attemptId : ''
    const submittedAnswers = req.body?.answers
    if (!attemptId) {
      res.status(400).json({ error: 'Start the assessment before submitting answers.' })
      return
    }
    if (!submittedAnswers || typeof submittedAnswers !== 'object' || Array.isArray(submittedAnswers)) {
      res.status(400).json({ error: 'Submitted answers are required.' })
      return
    }

    ensureReplicaAttemptSynced(attemptId, menteeId)
    const preContext = loadAttemptContext(req, attemptId, menteeId)
    if (preContext.error) {
      sendError(res, preContext)
      return
    }
    if (preContext.attempt.assessment_id !== req.params.id) {
      res.status(404).json({ error: 'Attempt not found.' })
      return
    }
    if (preContext.attempt.status !== 'in_progress') {
      res.status(409).json({ error: 'This attempt has already been submitted.' })
      return
    }
    const submitTx = db.transaction(() => {
      const context = loadAttemptContext(req, attemptId, menteeId)
      if (context.error) return context
      const { attempt, assessment, mentee } = context
      if (attempt.assessment_id !== req.params.id) return { statusCode: 404, error: 'Attempt not found.' }
      if (attempt.status !== 'in_progress') return { statusCode: 409, error: 'This attempt has already been submitted.' }
      checkAttemptSession(db, req, { attempt, assessment, mentee })

      const nowMs = Date.now()
      const parsedExpiresMs = attempt.expires_at ? Date.parse(attempt.expires_at) : NaN
      const expiresMs = Number.isFinite(parsedExpiresMs) ? parsedExpiresMs : null
      // After the deadline (plus grace) only the last server-acknowledged draft counts.
      const overdue = expiresMs !== null && nowMs > expiresMs + EXPIRY_GRACE_MS
      // A client may only claim auto-expiry when the deadline has genuinely arrived.
      const clientExpiry = Boolean(req.body?.autoExpired) && expiresMs !== null && nowMs >= expiresMs - EXPIRY_GRACE_MS
      const finalAnswers = overdue
        ? parseJsonObject(attempt.draft_answers_json)
        : mergeDraftAnswers(db, { assessment, attempt, incoming: submittedAnswers }).answers
      const finalized = finalizeAttemptRecord(db, {
        assessment,
        mentee,
        submittedAnswers: finalAnswers,
        existingAttempt: attempt,
        status: overdue || clientExpiry ? 'expired' : 'submitted',
        submittedAt: overdue ? attempt.expires_at : new Date(nowMs).toISOString(),
        allowPartial: overdue || clientExpiry,
      })
      if (finalized.error) return { statusCode: 400, error: finalized.error }
      const attemptCount = db.prepare(`
        SELECT COUNT(*) AS count FROM assessment_attempts WHERE assessment_id = ? AND mentee_id = ?
      `).get(assessment.id, menteeId).count
      return { statusCode: 201, attempt: finalized.attempt, attemptCount, assessment }
    })

    const outcome = submitTx.immediate()
    if (outcome.error) {
      sendError(res, outcome)
      return
    }
    res.status(201).json({ attempt: learnerResult(db, outcome.assessment, menteeId, outcome.attempt) })
  })

  /** Leave a locked-down exam early. Requires the mentor's exit password; saved answers are submitted. */
  router.post('/learner/attempts/:attemptId/exit', requireAuth, verifyCsrf, passwordLimiter, (req, res) => {
    const menteeId = typeof req.body?.menteeId === 'string' ? req.body.menteeId : ''
    const exitPassword = typeof req.body?.exitPassword === 'string' ? req.body.exitPassword.trim() : ''
    const incoming = req.body?.answers && typeof req.body.answers === 'object' && !Array.isArray(req.body.answers) ? req.body.answers : {}
    if (!exitPassword) {
      res.status(400).json({ error: 'Enter the exit password from your mentor.', field: 'exitPassword' })
      return
    }
    ensureReplicaAttemptSynced(req.params.attemptId, menteeId)
    const preview = loadAttemptContext(req, req.params.attemptId, menteeId)
    if (preview.error) {
      sendError(res, preview)
      return
    }
    if (!preview.assessment.exit_password_hash) {
      res.status(400).json({ error: 'This assessment has no exit password. Use Submit to finish.' })
      return
    }
    if (exitPassword.length > 64 || !bcrypt.compareSync(exitPassword, preview.assessment.exit_password_hash)) {
      res.status(403).json({ error: 'That exit password is incorrect.', field: 'exitPassword' })
      return
    }
    const exitTx = db.transaction(() => {
      const context = loadAttemptContext(req, req.params.attemptId, menteeId)
      if (context.error) return context
      const { attempt, assessment, mentee } = context
      if (attempt.status !== 'in_progress') return { statusCode: 409, error: 'This attempt has already been submitted.' }
      const exitExpiresMs = attempt.expires_at ? Date.parse(attempt.expires_at) : NaN
      const overdue = Number.isFinite(exitExpiresMs) && Date.now() > exitExpiresMs + EXPIRY_GRACE_MS
      const answers = overdue
        ? parseJsonObject(attempt.draft_answers_json)
        : mergeDraftAnswers(db, { assessment, attempt, incoming }).answers
      const now = new Date().toISOString()
      recordSecurityEvent(db, { attempt, assessment, mentee, eventType: 'proctor_exit', detail: 'Learner left the exam using the exit password.', now })
      const finalized = finalizeAttemptRecord(db, {
        assessment,
        mentee,
        submittedAnswers: answers,
        existingAttempt: attempt,
        status: 'submitted',
        terminationReason: 'proctor_exit',
        submittedAt: now,
        allowPartial: true,
      })
      return { statusCode: 201, attempt: finalized.attempt, assessment }
    })
    const outcome = exitTx.immediate()
    if (outcome.error) {
      sendError(res, outcome)
      return
    }
    res.status(201).json({ attempt: learnerResult(db, outcome.assessment, menteeId, outcome.attempt) })
  })
}
