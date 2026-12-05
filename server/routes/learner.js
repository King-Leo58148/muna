import { requireAuth } from '../middleware/auth.js'
import {
  buildAttemptReview,
  expireOverdueAttemptIfNeeded,
  getAttemptAllowance,
  getAvailabilityState,
  getOrderedLearnerQuestions,
  parseJsonObject,
  resultsAreVisible,
} from '../lib/assessmentDelivery.js'
import { registerLearnerSecurityRoutes } from './learnerSecurity.js'
import { registerLearnerAttemptRoutes } from './learnerAttempts.js'

/** Register all authenticated learner routes (list, SEB checks/configs, attempts, security telemetry). */
export function registerLearnerRoutes(router, { db, checkLearnerAccess }) {
  router.get('/learner/me', requireAuth, (req, res) => {
    const email = req.session.user.email.toLowerCase()
    const queryMentees = () => db.prepare(`
      SELECT m.id, m.name, m.email, m.organisation_id AS organisationId, o.name AS organisationName, o.slug AS organisationSlug
      FROM mentees m
      JOIN organisations o ON o.id = m.organisation_id
      JOIN memberships mem ON mem.organisation_id = m.organisation_id AND mem.user_id = ?
      WHERE lower(m.email) = ? AND mem.status = 'Active'
      ORDER BY o.name ASC
    `).all(req.session.user.id, email)
    let rows = queryMentees()
    if (rows.length === 0 && db.isReplica) {
      db.syncIfStale?.(250)
      rows = queryMentees()
    }
    res.json({ user: req.session.user, mentees: rows })
  })

  router.get('/learner/assessments/:menteeId', requireAuth, (req, res) => {
    let mentee = db.prepare('SELECT * FROM mentees WHERE id = ?').get(req.params.menteeId)
    if (!mentee && db.isReplica) {
      db.syncIfStale?.(250)
      mentee = db.prepare('SELECT * FROM mentees WHERE id = ?').get(req.params.menteeId)
    }
    if (!mentee) {
      res.status(404).json({ error: 'Mentee not found.' })
      return
    }
    const access = checkLearnerAccess(req, mentee)
    if (!access.ok) {
      res.status(access.statusCode).json({ error: access.error, ...(access.emailVerificationRequired ? { emailVerificationRequired: true } : {}) })
      return
    }
    const rows = db.prepare(`
      SELECT a.* FROM assessments a
      JOIN assessment_assignments aa ON aa.assessment_id = a.id
      WHERE aa.mentee_id = ? AND a.organisation_id = ?
        AND (a.status = 'Published' OR (a.status = 'Draft' AND a.announced_at IS NOT NULL))
      ORDER BY a.created_at DESC
    `).all(req.params.menteeId, mentee.organisation_id || 'ORG-DEFAULT')

    const activeAttemptStmt = db.prepare(`
      SELECT * FROM assessment_attempts
      WHERE assessment_id = ? AND mentee_id = ? AND status = 'in_progress'
      ORDER BY started_at DESC LIMIT 1
    `)
    const latestSubmittedStmt = db.prepare(`
      SELECT * FROM assessment_attempts
      WHERE assessment_id = ? AND mentee_id = ? AND status != 'in_progress'
      ORDER BY submitted_at DESC LIMIT 1
    `)
    const attemptCountStmt = db.prepare(`
      SELECT COUNT(*) AS count FROM assessment_attempts
      WHERE assessment_id = ? AND mentee_id = ?
    `)
    const questionCountStmt = db.prepare('SELECT COUNT(*) AS count FROM assessment_questions WHERE assessment_id = ?')

    res.json({
      // Staff can preview a mentee's assessments but only the mentee can take them.
      canAttempt: Boolean(access.isSelf),
      assessments: rows.map((row) => {
        let activeAttemptRow = activeAttemptStmt.get(row.id, req.params.menteeId) || null
        if (activeAttemptRow && expireOverdueAttemptIfNeeded(db, row, mentee, activeAttemptRow)) {
          activeAttemptRow = null
        }
        const latestRow = latestSubmittedStmt.get(row.id, req.params.menteeId)
        const attemptCount = (activeAttemptRow || latestRow)
          ? attemptCountStmt.get(row.id, req.params.menteeId).count
          : 0
        const allowance = getAttemptAllowance(db, row, req.params.menteeId)
        const questionCount = questionCountStmt.get(row.id).count
        const showResults = resultsAreVisible(row)
        return {
          id: row.id,
          title: row.title,
          description: row.description,
          course: row.course || '',
          // Announced but not published yet: shown so mentees can plan, but it cannot be started.
          upcoming: row.status !== 'Published',
          maxAttempts: allowance.allowedAttempts,
          baseMaxAttempts: allowance.baseAttempts,
          extraAttempts: allowance.extraAttempts,
          attemptCount,
          timeLimitMinutes: row.time_limit_minutes ?? null,
          availableFrom: row.available_from || null,
          availableUntil: row.available_until || null,
          availabilityState: getAvailabilityState(row),
          shuffleQuestions: Boolean(row.shuffle_questions),
          shuffleOptions: Boolean(row.shuffle_options),
          navigationMode: row.navigation_mode || 'free',
          feedbackPolicy: row.feedback_policy || 'immediate',
          securityMode: row.security_mode || 'standard',
          requireFullscreen: Boolean(row.require_fullscreen),
          requireCamera: Boolean(row.require_camera),
          recordCamera: Boolean(row.record_camera),
          maxViolations: row.max_violations ?? 3,
          requiresStartPassword: Boolean(row.start_password_hash),
          hasExitPassword: Boolean(row.exit_password_hash),
          // Lockdown covers the screen and counts strikes: strict web mode or any camera-proctored exam.
          lockdown: row.security_mode === 'strict_web' || Boolean(row.require_camera),
          sebConfigReady: Boolean(row.seb_config_key),
          resultsVisible: showResults,
          activeAttempt: activeAttemptRow ? {
            id: activeAttemptRow.id,
            startedAt: activeAttemptRow.started_at,
            expiresAt: activeAttemptRow.expires_at || null,
            lastSavedAt: activeAttemptRow.last_saved_at || null,
            draftAnswers: parseJsonObject(activeAttemptRow.draft_answers_json),
            furthestPosition: activeAttemptRow.furthest_position || 0,
            violations: activeAttemptRow.violation_count || 0,
          } : null,
          latestSubmission: latestRow ? {
            id: latestRow.id,
            status: latestRow.status,
            terminationReason: latestRow.termination_reason || null,
            submittedAt: latestRow.submitted_at,
            resultsVisible: showResults,
            score: showResults ? latestRow.score : null,
            needsManualGrading: latestRow.grading_status === 'Needs manual grading',
            review: buildAttemptReview(db, row, latestRow.id, {
              showResults,
              revealAnswers: showResults && attemptCount >= allowance.allowedAttempts,
            }),
          } : null,
          questionCount,
          // Question content is only released inside a started attempt, so nobody can read the paper in advance.
          questions: activeAttemptRow ? getOrderedLearnerQuestions(db, row.id, activeAttemptRow, row) : [],
        }
      }),
    })
  })

  registerLearnerSecurityRoutes(router, { db, checkLearnerAccess })
  registerLearnerAttemptRoutes(router, { db, checkLearnerAccess })
}
