import { securityEventFromRow } from '../db.js'
import { requireAuth, verifyCsrf } from '../middleware/auth.js'
import { buildSebConfigPlist, verifySebRequest } from '../lib/seb.js'
import { SECURITY_EVENT_TYPES, SERVER_ONLY_EVENTS, parseOptionalIsoDate } from '../lib/validation.js'
import {
  buildAttemptReview,
  checkAttemptSession,
  getAttemptAllowance,
  isStrikeEvent,
  recordSecurityEvent,
  registerStrike,
  resultsAreVisible,
} from '../lib/assessmentDelivery.js'

/** Register learner SEB verification/config download and focus/visibility telemetry routes. */
export function registerLearnerSecurityRoutes(router, { db, checkLearnerAccess }) {
  router.get('/learner/assessments/:id/seb-check', requireAuth, (req, res) => {
    const menteeId = typeof req.query.menteeId === 'string' ? req.query.menteeId : ''
    const assessment = db.prepare('SELECT * FROM assessments WHERE id = ?').get(req.params.id)
    const mentee = menteeId ? db.prepare('SELECT * FROM mentees WHERE id = ?').get(menteeId) : null
    if (!assessment || !mentee || (mentee.organisation_id || 'ORG-DEFAULT') !== (assessment.organisation_id || 'ORG-DEFAULT')) {
      res.status(404).json({ error: 'Assessment not found.' })
      return
    }
    const access = checkLearnerAccess(req, mentee)
    if (!access.ok) {
      res.status(access.statusCode).json({ error: access.error, ...(access.emailVerificationRequired ? { emailVerificationRequired: true } : {}) })
      return
    }
    const check = verifySebRequest(req, assessment)
    const userAgent = String(req.get('user-agent') || '')
    res.json({
      sebRequired: assessment.security_mode === 'seb',
      sebConfigReady: Boolean(assessment.seb_config_key),
      sebVerified: check.ok,
      verificationMethod: check.method || null,
      userAgentDetected: /\bSEB\//i.test(userAgent),
      message: check.ok
        ? 'Safe Exam Browser session verified.'
        : check.error,
    })
  })

  router.get('/learner/assessments/:id/seb-config', requireAuth, (req, res) => {
    const menteeId = typeof req.query.menteeId === 'string' ? req.query.menteeId : ''
    const assessment = db.prepare('SELECT * FROM assessments WHERE id = ?').get(req.params.id)
    const mentee = menteeId ? db.prepare('SELECT * FROM mentees WHERE id = ?').get(menteeId) : null
    if (!assessment || !mentee || (mentee.organisation_id || 'ORG-DEFAULT') !== (assessment.organisation_id || 'ORG-DEFAULT')) {
      res.status(404).json({ error: 'Assessment not found.' })
      return
    }
    const access = checkLearnerAccess(req, mentee)
    if (!access.ok) {
      res.status(access.statusCode).json({ error: access.error, ...(access.emailVerificationRequired ? { emailVerificationRequired: true } : {}) })
      return
    }
    if (assessment.security_mode !== 'seb') {
      res.status(400).json({ error: 'Safe Exam Browser is not enabled for this assessment.' })
      return
    }
    if (assessment.status === 'Draft' || !assessment.seb_config_key) {
      res.status(409).json({ error: 'Safe Exam Browser configuration is available after the assessment is published.' })
      return
    }
    const host = req.get('host') || '127.0.0.1'
    const origin = `${req.protocol || 'http'}://${host}`
    const startUrl = `${origin}/#/learner/${encodeURIComponent(mentee.id)}?assessment=${encodeURIComponent(assessment.id)}`
    const quitUrl = `${origin}/#/learner/${encodeURIComponent(mentee.id)}`
    const plist = buildSebConfigPlist({ assessment, startUrl, quitUrl })
    res.set('Content-Type', 'application/seb; charset=utf-8')
    res.set('Content-Disposition', `attachment; filename="muna-${assessment.id}.seb"`)
    res.send(plist)
  })

  router.post('/learner/attempts/:attemptId/security-events', requireAuth, verifyCsrf, (req, res) => {
    const menteeId = typeof req.body?.menteeId === 'string' ? req.body.menteeId : ''
    const eventType = req.body?.eventType
    const detail = typeof req.body?.detail === 'string' ? req.body.detail.trim().slice(0, 500) : ''
    const clientTimestamp = parseOptionalIsoDate(req.body?.clientTimestamp)
    if (!SECURITY_EVENT_TYPES.includes(eventType) || SERVER_ONLY_EVENTS.includes(eventType)) {
      // Session mismatches, strikes and proctor exits are recorded by the server only.
      res.status(400).json({ error: 'Unsupported security event type.' })
      return
    }
    if (clientTimestamp === false) {
      res.status(400).json({ error: 'Client timestamp must be valid ISO date if provided.' })
      return
    }
    if (db.isReplica && !db.prepare('SELECT 1 FROM assessment_attempts WHERE id = ? AND mentee_id = ?').get(req.params.attemptId, menteeId)) {
      db.syncIfStale?.(250)
    }

    const validateEventAttempt = () => {
      const attempt = db.prepare('SELECT * FROM assessment_attempts WHERE id = ?').get(req.params.attemptId)
      if (!attempt || attempt.mentee_id !== menteeId) {
        return { statusCode: 404, error: 'Attempt not found.' }
      }
      const assessment = db.prepare('SELECT * FROM assessments WHERE id = ?').get(attempt.assessment_id)
      const mentee = db.prepare('SELECT * FROM mentees WHERE id = ?').get(menteeId)
      if (!assessment || !mentee) {
        return { statusCode: 404, error: 'Assessment not found.' }
      }
      const access = checkLearnerAccess(req, mentee, { write: true })
      if (!access.ok) {
        return { statusCode: access.statusCode, error: access.error, emailVerificationRequired: access.emailVerificationRequired }
      }
      if (attempt.status !== 'in_progress') {
        return {
          statusCode: 200,
          alreadyFinalized: true,
          terminated: attempt.status === 'terminated_focus_lost',
          status: attempt.status,
        }
      }
      return { attempt, assessment, mentee }
    }

    const precheck = validateEventAttempt()
    if (precheck.error) {
      res.status(precheck.statusCode).json({
        error: precheck.error,
        ...(precheck.emailVerificationRequired ? { emailVerificationRequired: true } : {}),
      })
      return
    }
    if (precheck.alreadyFinalized) {
      const { statusCode, ...body } = precheck
      res.status(statusCode).json(body)
      return
    }

    const tx = db.transaction(() => {
      const checked = validateEventAttempt()
      if (checked.error || checked.alreadyFinalized) return checked
      const { attempt, assessment, mentee } = checked

      const now = new Date().toISOString()
      checkAttemptSession(db, req, { attempt, assessment, mentee })
      const eventRow = recordSecurityEvent(db, { attempt, assessment, mentee, eventType, detail, clientTimestamp, now })
      const strike = isStrikeEvent(assessment, eventType)
        ? registerStrike(db, { attempt, assessment, mentee, eventType, now })
        : null

      if (strike?.terminated) {
        const attemptCount = db.prepare(`
          SELECT COUNT(*) AS count FROM assessment_attempts
          WHERE assessment_id = ? AND mentee_id = ?
        `).get(assessment.id, menteeId).count
        const allowance = getAttemptAllowance(db, assessment, menteeId)
        const showResults = resultsAreVisible(assessment)
        return {
          statusCode: 200,
          recorded: Boolean(eventRow),
          terminated: true,
          reason: 'violation_limit',
          violations: strike.violations,
          maxViolations: strike.maxViolations,
          event: eventRow ? securityEventFromRow(eventRow) : null,
          attempt: {
            ...strike.finalized.attempt,
            score: showResults ? strike.finalized.attempt.score : null,
            earnedPoints: showResults ? strike.finalized.attempt.earnedPoints : null,
            maxPoints: showResults ? strike.finalized.attempt.maxPoints : null,
            resultsVisible: showResults,
            attemptCount,
            maxAttempts: allowance.allowedAttempts,
            review: buildAttemptReview(db, assessment, strike.finalized.attempt.id, { showResults, revealAnswers: showResults && attemptCount >= allowance.allowedAttempts }),
          },
        }
      }

      return {
        statusCode: eventRow ? 201 : 202,
        recorded: Boolean(eventRow),
        terminated: false,
        strike: Boolean(strike?.counted),
        violations: strike?.violations ?? db.prepare('SELECT violation_count FROM assessment_attempts WHERE id = ?').get(attempt.id)?.violation_count ?? 0,
        maxViolations: assessment.max_violations || 3,
        event: eventRow ? securityEventFromRow(eventRow) : null,
      }
    })

    const outcome = tx.immediate()
    if (outcome.error) {
      res.status(outcome.statusCode).json({
        error: outcome.error,
        ...(outcome.emailVerificationRequired ? { emailVerificationRequired: true } : {}),
      })
      return
    }
    const { statusCode, ...body } = outcome
    res.status(statusCode).json(body)
  })
}
