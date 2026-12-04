import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import Database from 'libsql'
import { createApp } from '../app.js'
import { createDatabase } from '../db.js'
import { ensureWorkspaceBootstrap } from '../db/bootstrap.js'
import { applySchema } from '../db/schema.js'
import { SQLiteSessionStore } from '../sqlite-session-store.js'
import { bootstrapAdmin, createTestContext, signInMentee } from './helpers.js'

test('legacy database migration preserves strike, password, and recording columns during quiz delivery', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muna-mig-'))
  const dbPath = path.join(dir, 'legacy.sqlite')
  try {
    const raw = new Database(dbPath)
    raw.exec(`
      CREATE TABLE questions (id TEXT PRIMARY KEY, prompt TEXT NOT NULL, options_json TEXT NOT NULL, correct_answer TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Published', created_at TEXT NOT NULL);
      CREATE TABLE answers (id TEXT PRIMARY KEY, student TEXT NOT NULL, initials TEXT NOT NULL, assessment TEXT NOT NULL, answer TEXT NOT NULL, score TEXT NOT NULL, submitted_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Needs review', review_decision TEXT, feedback TEXT, reviewed_by TEXT, reviewed_at TEXT);
      CREATE TABLE flags (id TEXT PRIMARY KEY, student TEXT NOT NULL, initials TEXT NOT NULL, assessment TEXT NOT NULL, signal TEXT NOT NULL, detail TEXT NOT NULL, level TEXT NOT NULL DEFAULT 'Needs review', review_note TEXT, reviewed_by TEXT, reviewed_at TEXT);
      CREATE TABLE mentees (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE);
      CREATE TABLE assessments (id TEXT PRIMARY KEY, organisation_id TEXT NOT NULL DEFAULT 'ORG-DEFAULT', title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', max_attempts INTEGER NOT NULL DEFAULT 3, security_mode TEXT NOT NULL DEFAULT 'standard', require_fullscreen INTEGER NOT NULL DEFAULT 0, seb_config_key TEXT, seb_browser_exam_key TEXT, status TEXT NOT NULL DEFAULT 'Draft', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE assessment_attempts (id TEXT PRIMARY KEY, assessment_id TEXT NOT NULL, mentee_id TEXT NOT NULL, answers_json TEXT NOT NULL, score TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'submitted', submitted_at TEXT NOT NULL);
    `)
    raw.close()

    const db = createDatabase(dbPath, { seed: false })
    const attemptCols = db.prepare('PRAGMA table_info(assessment_attempts)').all().map((col) => col.name)
    const assessmentCols = db.prepare('PRAGMA table_info(assessments)').all().map((col) => col.name)
    for (const col of ['violation_count', 'last_violation_at', 'recording_chunks', 'recording_bytes']) {
      assert.equal(attemptCols.includes(col), true, `expected ${col} on assessment_attempts`)
    }
    for (const col of ['start_password_hash', 'exit_password_hash', 'require_camera', 'record_camera', 'max_violations']) {
      assert.equal(assessmentCols.includes(col), true, `expected ${col} on assessments`)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('null JSON columns, null parameters, and malformed review items do not cause 500 errors while answering quizzes', async () => {
  const { db, app, agent } = createTestContext()
  const admin = agent()
  const setup = await bootstrapAdmin(admin)
  const adminCsrf = setup.body.csrfToken

  // libsql single null parameter handling + safe nested transaction recovery
  assert.equal(db.prepare('SELECT 1 FROM questions WHERE id = ?').get(null), undefined)
  assert.throws(() => db.transaction(() => {
    db.exec('ROLLBACK')
    throw new Error('simulated failure after rollback')
  }).immediate(), /simulated failure after rollback/)

  const qMcq = await admin.post('/api/questions').set('X-CSRF-Token', adminCsrf).send({
    type: 'mcq',
    prompt: 'Pick A.',
    options: ['A', 'B'],
    correctAnswer: 'A',
    points: 2,
  })
  const qTheory = await admin.post('/api/questions').set('X-CSRF-Token', adminCsrf).send({
    type: 'theory',
    prompt: 'Explain why.',
    points: 3,
  })
  assert.equal(qMcq.status, 201)
  assert.equal(qTheory.status, 201)

  // Inject 'null' JSON strings into theory row to simulate legacy/malformed DB data.
  db.prepare("UPDATE questions SET options_json = 'null', config_json = 'null', tags_json = 'null', rubric_json = 'null' WHERE id = ?")
    .run(qTheory.body.question.id)

  const menteeRes = await admin.post('/api/mentees').set('X-CSRF-Token', adminCsrf).send({ name: 'Tolu Ade', email: 'tolu@example.test' })
  const mentee = menteeRes.body.mentee
  const learner = await signInMentee(app, admin, adminCsrf, mentee)

  const assessmentRes = await admin.post('/api/assessments').set('X-CSRF-Token', adminCsrf).send({
    title: 'Resilience Quiz',
    questionIds: [qMcq.body.question.id, qTheory.body.question.id],
    menteeIds: [mentee.id],
    shuffleOptions: true,
    securityMode: 'strict_web',
    maxViolations: 3,
  })
  assert.equal(assessmentRes.status, 201)
  const assessmentId = assessmentRes.body.assessment.id
  await admin.patch(`/api/assessments/${assessmentId}/status`).set('X-CSRF-Token', adminCsrf).send({ status: 'Published' })

  const started = await learner.client.post(`/api/learner/assessments/${assessmentId}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id })
  assert.equal(started.status, 201)
  const attemptId = started.body.attempt.id

  // Also ensure malformed optionOrders and duplicate question order never crash getOrderedLearnerQuestions.
  db.prepare("UPDATE assessment_attempts SET option_orders_json = 'null', question_order_json = ? WHERE id = ?")
    .run(JSON.stringify([qMcq.body.question.id, qMcq.body.question.id, qTheory.body.question.id]), attemptId)

  const saved = await learner.client.put(`/api/learner/attempts/${attemptId}/responses`).set('X-CSRF-Token', learner.csrf).send({
    menteeId: mentee.id,
    answers: { [qMcq.body.question.id]: 'A', [qTheory.body.question.id]: 'Because.' },
  })
  assert.equal(saved.status, 200)

  const eventRes = await learner.client.post(`/api/learner/attempts/${attemptId}/security-events`).set('X-CSRF-Token', learner.csrf).send({
    menteeId: mentee.id,
    eventType: 'visibility_hidden',
  })
  assert.equal(eventRes.status, 201)

  const submitted = await learner.client.post(`/api/learner/assessments/${assessmentId}/attempts`).set('X-CSRF-Token', learner.csrf).send({
    menteeId: mentee.id,
    attemptId,
    answers: { [qMcq.body.question.id]: 'A', [qTheory.body.question.id]: 'Because.' },
  })
  assert.equal(submitted.status, 201)

  // Corrupt answers.items_json to 'null' and verify listing still loads with 200.
  db.prepare("UPDATE answers SET items_json = 'null' WHERE attempt_id = ?").run(attemptId)
  const listAfter = await learner.client.get(`/api/learner/assessments/${mentee.id}`)
  assert.equal(listAfter.status, 200)
})

test('replica miss triggers throttled sync before learner attempt operations return 404', async () => {
  const { db, app, agent } = createTestContext()
  const admin = agent()
  const setup = await bootstrapAdmin(admin)
  const adminCsrf = setup.body.csrfToken

  const q = await admin.post('/api/questions').set('X-CSRF-Token', adminCsrf).send({
    type: 'mcq',
    prompt: 'Capital?',
    options: ['Accra', 'Kumasi'],
    correctAnswer: 'Accra',
  })
  const m = await admin.post('/api/mentees').set('X-CSRF-Token', adminCsrf).send({ name: 'Ama', email: 'ama@example.test' })
  const mentee = m.body.mentee
  const learner = await signInMentee(app, admin, adminCsrf, mentee)

  const a = await admin.post('/api/assessments').set('X-CSRF-Token', adminCsrf).send({
    title: 'Sync Test',
    questionIds: [q.body.question.id],
    menteeIds: [mentee.id],
  })
  const assessmentId = a.body.assessment.id
  await admin.patch(`/api/assessments/${assessmentId}/status`).set('X-CSRF-Token', adminCsrf).send({ status: 'Published' })

  const started = await learner.client.post(`/api/learner/assessments/${assessmentId}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id })
  assert.equal(started.status, 201)
  const attemptId = started.body.attempt.id

  // Simulate another serverless instance whose replica missed the freshly created attempt row until syncIfStale runs.
  const originalAttempt = db.prepare('SELECT * FROM assessment_attempts WHERE id = ?').get(attemptId)
  db.pragma('foreign_keys = OFF')
  db.prepare('DELETE FROM assessment_attempts WHERE id = ?').run(attemptId)
  db.pragma('foreign_keys = ON')

  let syncCalls = 0
  db.isReplica = true
  db.syncIfStale = () => {
    syncCalls += 1
    db.prepare(`
      INSERT OR IGNORE INTO assessment_attempts (
        id, assessment_id, mentee_id, answers_json, score, grading_status, earned_points, max_points,
        status, started_at, expires_at, draft_answers_json, question_order_json, option_orders_json,
        last_saved_at, session_fingerprint, furthest_position, submitted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      originalAttempt.id,
      originalAttempt.assessment_id,
      originalAttempt.mentee_id,
      originalAttempt.answers_json,
      originalAttempt.score,
      originalAttempt.grading_status,
      originalAttempt.earned_points,
      originalAttempt.max_points,
      originalAttempt.status,
      originalAttempt.started_at,
      originalAttempt.expires_at,
      originalAttempt.draft_answers_json,
      originalAttempt.question_order_json,
      originalAttempt.option_orders_json,
      originalAttempt.last_saved_at,
      originalAttempt.session_fingerprint,
      originalAttempt.furthest_position,
      originalAttempt.submitted_at,
    )
    return true
  }

  const saved = await learner.client.put(`/api/learner/attempts/${attemptId}/responses`).set('X-CSRF-Token', learner.csrf).send({
    menteeId: mentee.id,
    answers: { [q.body.question.id]: 'Accra' },
  })
  assert.equal(saved.status, 200)
  assert.equal(syncCalls, 1)

  const app2 = createApp({ db, setupCode: 'test-setup-code', sessionSecret: 'test-session-secret-long-enough-for-tests' })
  assert.ok(app2)
})

test('review, analytics, session store, and repeat bootstrap handle malformed rows without 500 errors', async () => {
  const { db, app, agent } = createTestContext()
  const admin = agent()
  const setup = await bootstrapAdmin(admin)
  const adminCsrf = setup.body.csrfToken

  // Cold-start schema / bootstrap helpers are idempotent on already-initialized databases.
  applySchema(db)
  const again = ensureWorkspaceBootstrap(db, { adminEmail: 'mentor@example.test' })
  assert.ok(again.organisation)

  // Session store handles invalid JSON rows and bad cookie expiry without crashing callers.
  const store = new SQLiteSessionStore(db)
  db.prepare('INSERT INTO sessions (sid, data, expires) VALUES (?, ?, ?)').run('corrupt-sid', '{not-json', Date.now() + 60_000)
  await new Promise((resolve, reject) => {
    store.get('corrupt-sid', (err, sess) => {
      if (err) reject(err)
      else {
        assert.equal(sess, null)
        resolve()
      }
    })
  })
  await new Promise((resolve, reject) => {
    store.set('nan-expiry-sid', { cookie: { expires: 'invalid-date' } }, (err) => (err ? reject(err) : resolve()))
  })

  const q = await admin.post('/api/questions').set('X-CSRF-Token', adminCsrf).send({
    type: 'theory',
    prompt: 'Explain cleanly.',
    points: 4,
  })
  const m = await admin.post('/api/mentees').set('X-CSRF-Token', adminCsrf).send({ name: 'Bola', email: 'bola@example.test' })
  const mentee = m.body.mentee
  const learner = await signInMentee(app, admin, adminCsrf, mentee)

  const a = await admin.post('/api/assessments').set('X-CSRF-Token', adminCsrf).send({
    title: 'Review & Analytics Test',
    questionIds: [q.body.question.id],
    menteeIds: [mentee.id],
  })
  const assessmentId = a.body.assessment.id
  await admin.patch(`/api/assessments/${assessmentId}/status`).set('X-CSRF-Token', adminCsrf).send({ status: 'Published' })

  const started = await learner.client.post(`/api/learner/assessments/${assessmentId}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id })
  const attemptId = started.body.attempt.id
  await learner.client.post(`/api/learner/assessments/${assessmentId}/attempts`).set('X-CSRF-Token', learner.csrf).send({
    menteeId: mentee.id,
    attemptId,
    answers: { [q.body.question.id]: 'Structured proof.' },
  })

  // Inject malformed JSON shapes into persisted review/attempt payloads.
  const answerRow = db.prepare('SELECT id FROM answers WHERE attempt_id = ?').get(attemptId)
  db.prepare("UPDATE answers SET items_json = 'null' WHERE id = ?").run(answerRow.id)
  db.prepare("UPDATE assessment_attempts SET answers_json = '{}' WHERE id = ?").run(attemptId)

  const reviewRes = await admin.patch(`/api/answers/${answerRow.id}/review`).set('X-CSRF-Token', adminCsrf).send({
    decision: 'Approved',
    feedback: 'Looks good.',
    itemGrades: [{ questionId: q.body.question.id, earnedPoints: 4 }],
  })
  assert.equal(reviewRes.status, 200)

  const analyticsRes = await admin.get(`/api/assessments/${assessmentId}/analytics`)
  assert.equal(analyticsRes.status, 200)
})
