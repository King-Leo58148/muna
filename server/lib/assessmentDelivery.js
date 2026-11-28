import { createHash, randomInt, randomUUID } from 'node:crypto'
import { initialsFor, questionFromRow } from '../db.js'
import { formatPoints, gradeQuestionResponse, sanitizeQuestionForLearner } from '../question-utils.js'
import { FLAGGABLE_SECURITY_EVENTS } from './validation.js'

/** Grace window for client clocks and network latency around an attempt deadline. */
export const EXPIRY_GRACE_MS = 5000
/** Hard ceiling on telemetry rows per attempt so a misbehaving client cannot flood storage. */
export const MAX_SECURITY_EVENTS_PER_ATTEMPT = 500

export function shuffleList(items) {
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1)
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

export function getAvailabilityState(assessment, nowMs = Date.now()) {
  if (assessment.available_from && nowMs < Date.parse(assessment.available_from)) return 'upcoming'
  if (assessment.available_until && nowMs > Date.parse(assessment.available_until)) return 'closed'
  return 'open'
}

export function resultsAreVisible(assessment, nowMs = Date.now()) {
  const policy = assessment.feedback_policy || 'immediate'
  if (policy === 'immediate') return true
  if (policy === 'after_deadline') {
    return Boolean(assessment.available_until && nowMs > Date.parse(assessment.available_until))
  }
  return Boolean(assessment.results_released)
}

export function getAttemptAllowance(db, assessment, menteeId) {
  const extra = db.prepare(`
    SELECT COALESCE(SUM(extra_attempts), 0) AS total
    FROM extra_attempt_grants
    WHERE assessment_id = ? AND mentee_id = ?
  `).get(assessment.id, menteeId).total
  return {
    baseAttempts: assessment.max_attempts,
    extraAttempts: extra,
    allowedAttempts: assessment.max_attempts + extra,
  }
}

export function isSequential(assessment) {
  return assessment?.navigation_mode === 'sequential'
}

export function parseJsonObject(value, fallback = {}) {
  try {
    const parsed = JSON.parse(value || '')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback
  } catch {
    return fallback
  }
}

/** One-way reference to the sign-in session that owns an attempt; the raw session id is never stored. */
export function sessionFingerprint(req) {
  if (!req.sessionID) return null
  return createHash('sha256').update(`muna-attempt:${req.sessionID}`).digest('hex').slice(0, 32)
}

export function getAttemptQuestionIds(db, assessmentId, attempt) {
  const baseIds = db.prepare(`
    SELECT question_id FROM assessment_questions WHERE assessment_id = ? ORDER BY position
  `).all(assessmentId).map((row) => row.question_id)
  try {
    const parsedOrder = JSON.parse(attempt?.question_order_json || '[]')
    if (Array.isArray(parsedOrder) && parsedOrder.length > 0) {
      const known = new Set(baseIds)
      return parsedOrder.filter((id) => known.has(id))
    }
  } catch {
    // fall through to the authored order
  }
  return baseIds
}

/**
 * Merge an incoming draft with the stored draft under the assessment's navigation rules.
 * Unknown question ids are dropped. In sequential mode, questions behind the learner's furthest
 * position are frozen to their stored value, questions ahead of it are ignored, and advancing one
 * step requires a gradable answer for the current question.
 */
export function mergeDraftAnswers(db, { assessment, attempt, incoming, requestedPosition }) {
  const orderedIds = getAttemptQuestionIds(db, assessment.id, attempt)
  const stored = parseJsonObject(attempt.draft_answers_json)
  const merged = {}
  if (!isSequential(assessment)) {
    for (const id of orderedIds) {
      if (Object.hasOwn(incoming, id)) merged[id] = incoming[id]
      else if (Object.hasOwn(stored, id)) merged[id] = stored[id]
    }
    return { answers: merged, furthestPosition: attempt.furthest_position || 0 }
  }

  const lastIndex = Math.max(0, orderedIds.length - 1)
  const furthest = Math.min(Math.max(0, Number(attempt.furthest_position) || 0), lastIndex)
  orderedIds.forEach((id, index) => {
    if (index < furthest) {
      if (Object.hasOwn(stored, id)) merged[id] = stored[id]
    } else if (index === furthest) {
      if (Object.hasOwn(incoming, id)) merged[id] = incoming[id]
      else if (Object.hasOwn(stored, id)) merged[id] = stored[id]
    }
  })

  let nextFurthest = furthest
  const position = Number(requestedPosition)
  if (Number.isInteger(position) && position === furthest + 1 && position <= lastIndex) {
    const currentId = orderedIds[furthest]
    const questionRow = db.prepare('SELECT * FROM questions WHERE id = ?').get(currentId)
    const graded = questionRow ? gradeQuestionResponse(questionFromRow(questionRow), merged[currentId]) : { error: 'Question not found.' }
    if (graded.error) {
      return { answers: merged, furthestPosition: furthest, error: 'Answer this question before moving to the next one.' }
    }
    nextFurthest = position
  }
  return { answers: merged, furthestPosition: nextFurthest }
}

/** Insert a security event and raise or update the attempt's integrity flag when the event warrants review. */
export function recordSecurityEvent(db, { attempt, assessment, mentee, eventType, detail = '', clientTimestamp = null, now = new Date().toISOString() }) {
  const eventCount = db.prepare('SELECT COUNT(*) AS count FROM security_events WHERE attempt_id = ?').get(attempt.id).count
  if (eventCount >= MAX_SECURITY_EVENTS_PER_ATTEMPT) return null
  const eventId = `SE-${randomUUID().slice(0, 8).toUpperCase()}`
  db.prepare(`
    INSERT INTO security_events (
      id, attempt_id, assessment_id, mentee_id, event_type, detail, client_timestamp, server_timestamp
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(eventId, attempt.id, assessment.id, mentee.id, eventType, detail, clientTimestamp, now)

  if (FLAGGABLE_SECURITY_EVENTS.includes(eventType)) {
    const counts = db.prepare(`
      SELECT event_type, COUNT(*) AS count FROM security_events
      WHERE attempt_id = ? AND event_type IN (${FLAGGABLE_SECURITY_EVENTS.map(() => '?').join(', ')})
      GROUP BY event_type
    `).all(attempt.id, ...FLAGGABLE_SECURITY_EVENTS)
    const byType = Object.fromEntries(counts.map((row) => [row.event_type, row.count]))
    const focusCount = (byType.visibility_hidden || 0) + (byType.fullscreen_exited || 0)
    const isStrictTermination = assessment.security_mode === 'strict_web' && eventType === 'visibility_hidden'
    const parts = []
    if (focusCount) parts.push(`${focusCount} focus/full-screen exit${focusCount === 1 ? '' : 's'}`)
    if (byType.clipboard_paste) parts.push(`${byType.clipboard_paste} paste attempt${byType.clipboard_paste === 1 ? '' : 's'}`)
    if (byType.multiple_tabs) parts.push(`${byType.multiple_tabs} duplicate-tab signal${byType.multiple_tabs === 1 ? '' : 's'}`)
    if (byType.session_mismatch) parts.push(`${byType.session_mismatch} access${byType.session_mismatch === 1 ? '' : 'es'} from another sign-in session`)
    const signalTitle = isStrictTermination
      ? 'Attempt terminated — page focus lost in strict web mode'
      : eventType === 'session_mismatch'
        ? 'Attempt used from a second sign-in session'
        : eventType === 'multiple_tabs'
          ? 'Assessment opened in more than one tab'
          : eventType === 'clipboard_paste'
            ? 'Paste attempted during assessment'
            : 'Page focus or full-screen change during assessment'
    const signalDetail = `${isStrictTermination ? `Strict web mode locked attempt ${attempt.id} on visibility loss. ` : ''}Recorded during attempt ${attempt.id}: ${parts.join(', ')}.`
    const existingFlag = db.prepare('SELECT * FROM flags WHERE attempt_id = ?').get(attempt.id)
    if (existingFlag) {
      // Keep the strongest headline: a termination notice is never replaced by a softer signal.
      const keepTitle = existingFlag.signal.startsWith('Attempt terminated') && !isStrictTermination
      db.prepare(`UPDATE flags SET signal = ?, detail = ?, level = CASE WHEN level = 'Dismissed' THEN 'Needs review' ELSE level END WHERE id = ?`)
        .run(keepTitle ? existingFlag.signal : signalTitle, signalDetail, existingFlag.id)
    } else {
      db.prepare(`
        INSERT INTO flags (id, organisation_id, attempt_id, student, initials, assessment, signal, detail, level, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Needs review', ?)
      `).run(
        `F-${randomUUID().slice(0, 8).toUpperCase()}`,
        assessment.organisation_id || 'ORG-DEFAULT',
        attempt.id,
        mentee.name,
        initialsFor(mentee.name),
        assessment.title,
        signalTitle,
        signalDetail,
        now,
      )
    }
  }
  return db.prepare('SELECT * FROM security_events WHERE id = ?').get(eventId)
}

/**
 * Detect an in-progress attempt being driven from a sign-in session other than the one that started it
 * (for example, a second device or someone else using the learner's account). Logged once per foreign session.
 */
export function checkAttemptSession(db, req, { attempt, assessment, mentee }) {
  if (!attempt || attempt.status !== 'in_progress') return
  const fingerprint = sessionFingerprint(req)
  if (!fingerprint) return
  if (!attempt.session_fingerprint) {
    db.prepare('UPDATE assessment_attempts SET session_fingerprint = ? WHERE id = ?').run(fingerprint, attempt.id)
    return
  }
  if (attempt.session_fingerprint === fingerprint) return
  const marker = `session ref ${fingerprint.slice(0, 8)}`
  const already = db.prepare(`
    SELECT 1 FROM security_events WHERE attempt_id = ? AND event_type = 'session_mismatch' AND detail LIKE ?
  `).get(attempt.id, `%${marker}%`)
  if (already) return
  recordSecurityEvent(db, {
    attempt,
    assessment,
    mentee,
    eventType: 'session_mismatch',
    detail: `Attempt accessed from a different sign-in session (${marker}).`,
  })
}

export function getOrderedLearnerQuestions(db, assessmentId, activeAttempt = null, assessment = null) {
  const rows = db.prepare(`
    SELECT q.* FROM assessment_questions aq
    JOIN questions q ON q.id = aq.question_id
    WHERE aq.assessment_id = ? ORDER BY aq.position
  `).all(assessmentId)
  const byId = new Map(rows.map((row) => [row.id, sanitizeQuestionForLearner(questionFromRow(row))]))
  let orderedIds = rows.map((row) => row.id)
  let optionOrders = {}
  if (activeAttempt) {
    try {
      const parsedOrder = JSON.parse(activeAttempt.question_order_json || '[]')
      if (Array.isArray(parsedOrder) && parsedOrder.length > 0) {
        orderedIds = parsedOrder.filter((id) => byId.has(id))
      }
    } catch {
      // ignore malformed json
    }
    try {
      optionOrders = JSON.parse(activeAttempt.option_orders_json || '{}') || {}
    } catch {
      optionOrders = {}
    }
  }
  if (activeAttempt && isSequential(assessment)) {
    // Sequential delivery reveals questions one at a time; later questions never leave the server early.
    orderedIds = orderedIds.slice(0, (Number(activeAttempt.furthest_position) || 0) + 1)
  }
  return orderedIds.map((id) => {
    const q = { ...byId.get(id) }
    if (Array.isArray(optionOrders[id]) && optionOrders[id].length === q.options.length) {
      q.options = optionOrders[id]
    }
    return q
  })
}

export function finalizeAttemptRecord(db, {
  assessment,
  mentee,
  submittedAnswers,
  existingAttempt = null,
  status = 'submitted',
  terminationReason = null,
  submittedAt = new Date().toISOString(),
  allowPartial = false,
}) {
  const questionRows = db.prepare(`
    SELECT q.* FROM assessment_questions aq
    JOIN questions q ON q.id = aq.question_id
    WHERE aq.assessment_id = ? ORDER BY aq.position
  `).all(assessment.id)

  const gradedItems = []
  for (const row of questionRows) {
    const question = questionFromRow(row)
    const rawResponse = submittedAnswers?.[question.id]
    const graded = gradeQuestionResponse(question, rawResponse)
    if (graded.error) {
      if (!allowPartial) {
        return { error: graded.error }
      }
      const manualType = question.type === 'theory' || question.type === 'drawing' ||
        (question.type === 'short_answer' && (question.acceptedAnswers?.length ?? 0) === 0)
      gradedItems.push({
        questionId: question.id,
        type: question.type,
        prompt: question.prompt,
        maxPoints: Number(question.points ?? 1),
        rubric: question.rubric || [],
        response: rawResponse ?? null,
        summaryText: '(No answer saved)',
        earnedPoints: 0,
        autoGraded: !manualType,
        needsReview: manualType,
      })
    } else {
      gradedItems.push(graded)
    }
  }

  const earnedPoints = Math.round(gradedItems.reduce((sum, item) => sum + item.earnedPoints, 0) * 100) / 100
  const maxPoints = Math.round(gradedItems.reduce((sum, item) => sum + item.maxPoints, 0) * 100) / 100
  const needsManualGrading = gradedItems.some((item) => item.needsReview)
  const gradingStatus = needsManualGrading ? 'Needs manual grading' : 'Graded'
  const score = `${formatPoints(earnedPoints)} / ${formatPoints(maxPoints)}`
  const attemptId = existingAttempt?.id || `AT-${randomUUID().slice(0, 8).toUpperCase()}`
  const answerId = `A-${randomUUID().slice(0, 8).toUpperCase()}`
  const answerSummary = gradedItems.map((item) => `${item.prompt}: ${item.summaryText}`).join('\n')
  const storedAnswers = gradedItems.map((item) => ({
    questionId: item.questionId,
    type: item.type,
    response: item.response,
    earnedPoints: item.earnedPoints,
    maxPoints: item.maxPoints,
    needsReview: item.needsReview,
  }))

  if (existingAttempt) {
    db.prepare(`
      UPDATE assessment_attempts
      SET answers_json = ?, score = ?, grading_status = ?, earned_points = ?, max_points = ?,
          status = ?, termination_reason = ?, submitted_at = ?
      WHERE id = ?
    `).run(
      JSON.stringify(storedAnswers),
      score,
      gradingStatus,
      earnedPoints,
      maxPoints,
      status,
      terminationReason,
      submittedAt,
      attemptId,
    )
  } else {
    db.prepare(`
      INSERT INTO assessment_attempts (
        id, assessment_id, mentee_id, answers_json, score, grading_status, earned_points, max_points,
        status, started_at, submitted_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(attemptId, assessment.id, mentee.id, JSON.stringify(storedAnswers), score, gradingStatus, earnedPoints, maxPoints, status, submittedAt, submittedAt)
  }

  db.prepare(`
    INSERT INTO answers (
      id, organisation_id, attempt_id, student, initials, assessment, answer, score,
      earned_points, max_points, items_json, submitted_at, status
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Needs review')
  `).run(
    answerId,
    assessment.organisation_id || 'ORG-DEFAULT',
    attemptId,
    mentee.name,
    initialsFor(mentee.name),
    assessment.title,
    answerSummary,
    score,
    earnedPoints,
    maxPoints,
    JSON.stringify(gradedItems),
    submittedAt,
  )

  return {
    attempt: {
      id: attemptId,
      status,
      terminationReason,
      score,
      earnedPoints,
      maxPoints,
      gradingStatus,
      needsManualGrading,
      submittedAt,
    },
  }
}

export function expireOverdueAttemptIfNeeded(db, assessment, mentee, attempt) {
  if (!attempt || attempt.status !== 'in_progress' || !attempt.expires_at) return null
  if (Date.now() < Date.parse(attempt.expires_at)) return null
  const draftAnswers = parseJsonObject(attempt.draft_answers_json)
  const tx = db.transaction(() => finalizeAttemptRecord(db, {
    assessment,
    mentee,
    submittedAnswers: draftAnswers,
    existingAttempt: attempt,
    status: 'expired',
    submittedAt: attempt.expires_at,
    allowPartial: true,
  }))
  return tx.immediate()
}
