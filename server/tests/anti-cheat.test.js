import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootstrapAdmin, createTestContext } from './helpers.js'

async function createPublishedAssessment(client, csrf, overrides = {}) {
  const q1 = (await client.post('/api/questions').set('X-CSRF-Token', csrf).send({
    prompt: 'Which port does HTTPS use by default?',
    options: ['443', '80'],
    correctAnswer: '443',
  })).body.question
  const q2 = (await client.post('/api/questions').set('X-CSRF-Token', csrf).send({
    prompt: 'Which header carries cookies?',
    options: ['Cookie', 'Accept'],
    correctAnswer: 'Cookie',
  })).body.question
  const mentee = (await client.post('/api/mentees').set('X-CSRF-Token', csrf).send({
    name: 'Kofi Boateng',
    email: `kofi-${Math.random().toString(36).slice(2, 8)}@example.test`,
  })).body.mentee
  const assessment = (await client.post('/api/assessments').set('X-CSRF-Token', csrf).send({
    title: 'Integrity Check',
    questionIds: [q1.id, q2.id],
    menteeIds: [mentee.id],
    ...overrides,
  })).body.assessment
  await client.patch(`/api/assessments/${assessment.id}/status`).set('X-CSRF-Token', csrf).send({ status: 'Published' })
  return { q1, q2, mentee, assessment }
}

test('learner writes require CSRF, question content stays hidden until start, and early auto-expiry claims are ignored', async () => {
  const { db, agent } = createTestContext()
  const client = agent()
  const csrf = (await bootstrapAdmin(client)).body.csrfToken
  const { q1, q2, mentee, assessment } = await createPublishedAssessment(client, csrf, { timeLimitMinutes: 30 })

  const noCsrfStart = await client.post(`/api/learner/assessments/${assessment.id}/start`).send({ menteeId: mentee.id })
  assert.equal(noCsrfStart.status, 403)

  const listing = await client.get(`/api/learner/assessments/${mentee.id}`)
  const item = listing.body.assessments.find((a) => a.id === assessment.id)
  assert.deepEqual(item.questions, [])
  assert.equal(item.questionCount, 2)
  assert.ok(!JSON.stringify(listing.body).includes('Which port'), 'prompts must not leak before the attempt starts')

  const start = await client.post(`/api/learner/assessments/${assessment.id}/start`).set('X-CSRF-Token', csrf).send({ menteeId: mentee.id })
  assert.equal(start.status, 201)
  const attemptId = start.body.attempt.id

  for (const [method, path, body] of [
    ['put', `/api/learner/attempts/${attemptId}/responses`, { menteeId: mentee.id, answers: {} }],
    ['post', `/api/learner/assessments/${assessment.id}/attempts`, { menteeId: mentee.id, attemptId, answers: {} }],
    ['post', `/api/learner/attempts/${attemptId}/security-events`, { menteeId: mentee.id, eventType: 'window_blur' }],
  ]) {
    assert.equal((await client[method](path).send(body)).status, 403, `${method.toUpperCase()} ${path} must require CSRF`)
  }

  // Unknown keys never reach the stored draft
  await client.put(`/api/learner/attempts/${attemptId}/responses`).set('X-CSRF-Token', csrf)
    .send({ menteeId: mentee.id, answers: { [q1.id]: '443', injected: 'x'.repeat(1000) } })
  const draft = JSON.parse(db.prepare('SELECT draft_answers_json FROM assessment_attempts WHERE id = ?').get(attemptId).draft_answers_json)
  assert.deepEqual(Object.keys(draft), [q1.id])

  // Claiming auto-expiry 30 minutes early does not allow a partial submission
  const earlyExpiry = await client.post(`/api/learner/assessments/${assessment.id}/attempts`).set('X-CSRF-Token', csrf)
    .send({ menteeId: mentee.id, attemptId, answers: { [q1.id]: '443' }, autoExpired: true })
  assert.equal(earlyExpiry.status, 400)

  const submit = await client.post(`/api/learner/assessments/${assessment.id}/attempts`).set('X-CSRF-Token', csrf)
    .send({ menteeId: mentee.id, attemptId, answers: { [q1.id]: '443', [q2.id]: 'Cookie' } })
  assert.equal(submit.status, 201)
  assert.equal(submit.body.attempt.status, 'submitted')

  db.close()
})

test('sequential mode refuses to advance past an unanswered question', async () => {
  const { db, agent } = createTestContext()
  const client = agent()
  const csrf = (await bootstrapAdmin(client)).body.csrfToken
  const { mentee, assessment } = await createPublishedAssessment(client, csrf, { navigationMode: 'sequential' })
  const start = await client.post(`/api/learner/assessments/${assessment.id}/start`).set('X-CSRF-Token', csrf).send({ menteeId: mentee.id })
  assert.equal(start.body.questions.length, 1)

  const skip = await client.put(`/api/learner/attempts/${start.body.attempt.id}/responses`).set('X-CSRF-Token', csrf)
    .send({ menteeId: mentee.id, answers: {}, position: 1 })
  assert.equal(skip.status, 422)
  assert.equal(skip.body.furthestPosition, 0)
  assert.equal(skip.body.questions.length, 1)

  const jump = await client.put(`/api/learner/attempts/${start.body.attempt.id}/responses`).set('X-CSRF-Token', csrf)
    .send({ menteeId: mentee.id, answers: { [start.body.questions[0].id]: start.body.questions[0].options[0] }, position: 5 })
  assert.equal(jump.body.furthestPosition, 0, 'positions can only advance one step at a time')

  db.close()
})

test('clipboard, duplicate-tab, and second-session signals are recorded and flagged for mentor review', async () => {
  const { db, agent } = createTestContext()
  const client = agent()
  const csrf = (await bootstrapAdmin(client)).body.csrfToken
  const { q1, mentee, assessment } = await createPublishedAssessment(client, csrf)
  const start = await client.post(`/api/learner/assessments/${assessment.id}/start`).set('X-CSRF-Token', csrf).send({ menteeId: mentee.id })
  const attemptId = start.body.attempt.id

  const forged = await client.post(`/api/learner/attempts/${attemptId}/security-events`).set('X-CSRF-Token', csrf)
    .send({ menteeId: mentee.id, eventType: 'session_mismatch' })
  assert.equal(forged.status, 400, 'only the server may report session mismatches')

  const paste = await client.post(`/api/learner/attempts/${attemptId}/security-events`).set('X-CSRF-Token', csrf)
    .send({ menteeId: mentee.id, eventType: 'clipboard_paste', detail: 'Paste blocked (42 characters)' })
  assert.equal(paste.status, 201)
  let flag = db.prepare('SELECT * FROM flags WHERE attempt_id = ?').get(attemptId)
  assert.equal(flag.signal, 'Paste attempted during assessment')

  const tabs = await client.post(`/api/learner/attempts/${attemptId}/security-events`).set('X-CSRF-Token', csrf)
    .send({ menteeId: mentee.id, eventType: 'multiple_tabs' })
  assert.equal(tabs.status, 201)

  // A second sign-in session (another device or person) continuing the same attempt is detected server-side
  const other = agent()
  const loginCsrf = (await other.get('/api/auth/csrf')).body.csrfToken
  const login = await other.post('/api/auth/login').set('X-CSRF-Token', loginCsrf)
    .send({ email: 'mentor@example.test', password: 'test-admin-password-2026' })
  assert.equal(login.status, 200)
  const otherCsrf = login.body.csrfToken
  for (let i = 0; i < 2; i += 1) {
    const save = await other.put(`/api/learner/attempts/${attemptId}/responses`).set('X-CSRF-Token', otherCsrf)
      .send({ menteeId: mentee.id, answers: { [q1.id]: '443' } })
    assert.equal(save.status, 200)
  }
  const mismatches = db.prepare(`SELECT COUNT(*) AS count FROM security_events WHERE attempt_id = ? AND event_type = 'session_mismatch'`).get(attemptId).count
  assert.equal(mismatches, 1, 'each foreign session is logged once')
  flag = db.prepare('SELECT * FROM flags WHERE attempt_id = ?').get(attemptId)
  assert.equal(flag.signal, 'Attempt used from a second sign-in session')
  assert.match(flag.detail, /1 paste attempt/)
  assert.match(flag.detail, /1 duplicate-tab signal/)

  // The original session continuing does not raise a mismatch
  await client.put(`/api/learner/attempts/${attemptId}/responses`).set('X-CSRF-Token', csrf)
    .send({ menteeId: mentee.id, answers: { [q1.id]: '443' } })
  assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM security_events WHERE attempt_id = ? AND event_type = 'session_mismatch'`).get(attemptId).count, 1)

  db.close()
})
