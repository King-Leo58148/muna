import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootstrapAdmin, createTestContext, signInMentee } from './helpers.js'
import { sweepOverdueAttempts } from '../lib/assessmentDelivery.js'

async function createPublishedAssessment(app, client, csrf, overrides = {}) {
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
  const learner = await signInMentee(app, client, csrf, mentee)
  return { q1, q2, mentee, assessment, learner }
}

test('learner writes require CSRF, question content stays hidden until start, and early auto-expiry claims are ignored', async () => {
  const { db, app, agent } = createTestContext()
  const client = agent()
  const csrf = (await bootstrapAdmin(client)).body.csrfToken
  const { q1, q2, mentee, assessment, learner } = await createPublishedAssessment(app, client, csrf, { timeLimitMinutes: 30 })

  const noCsrfStart = await learner.client.post(`/api/learner/assessments/${assessment.id}/start`).send({ menteeId: mentee.id })
  assert.equal(noCsrfStart.status, 403)

  const listing = await learner.client.get(`/api/learner/assessments/${mentee.id}`)
  const item = listing.body.assessments.find((a) => a.id === assessment.id)
  assert.deepEqual(item.questions, [])
  assert.equal(item.questionCount, 2)
  assert.ok(!JSON.stringify(listing.body).includes('Which port'), 'prompts must not leak before the attempt starts')

  const start = await learner.client.post(`/api/learner/assessments/${assessment.id}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id })
  assert.equal(start.status, 201)
  const attemptId = start.body.attempt.id

  for (const [method, path, body] of [
    ['put', `/api/learner/attempts/${attemptId}/responses`, { menteeId: mentee.id, answers: {} }],
    ['post', `/api/learner/assessments/${assessment.id}/attempts`, { menteeId: mentee.id, attemptId, answers: {} }],
    ['post', `/api/learner/attempts/${attemptId}/security-events`, { menteeId: mentee.id, eventType: 'window_blur' }],
  ]) {
    assert.equal((await learner.client[method](path).send(body)).status, 403, `${method.toUpperCase()} ${path} must require CSRF`)
  }

  // Unknown keys never reach the stored draft
  await learner.client.put(`/api/learner/attempts/${attemptId}/responses`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, answers: { [q1.id]: '443', injected: 'x'.repeat(1000) } })
  const draft = JSON.parse(db.prepare('SELECT draft_answers_json FROM assessment_attempts WHERE id = ?').get(attemptId).draft_answers_json)
  assert.deepEqual(Object.keys(draft), [q1.id])

  // Claiming auto-expiry 30 minutes early does not allow a partial submission
  const earlyExpiry = await learner.client.post(`/api/learner/assessments/${assessment.id}/attempts`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, attemptId, answers: { [q1.id]: '443' }, autoExpired: true })
  assert.equal(earlyExpiry.status, 400)

  const submit = await learner.client.post(`/api/learner/assessments/${assessment.id}/attempts`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, attemptId, answers: { [q1.id]: '443', [q2.id]: 'Cookie' } })
  assert.equal(submit.status, 201)
  assert.equal(submit.body.attempt.status, 'submitted')

  db.close()
})

test('sequential mode refuses to advance past an unanswered question', async () => {
  const { db, app, agent } = createTestContext()
  const client = agent()
  const csrf = (await bootstrapAdmin(client)).body.csrfToken
  const { mentee, assessment, learner } = await createPublishedAssessment(app, client, csrf, { navigationMode: 'sequential' })
  const start = await learner.client.post(`/api/learner/assessments/${assessment.id}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id })
  assert.equal(start.body.questions.length, 1)

  const skip = await learner.client.put(`/api/learner/attempts/${start.body.attempt.id}/responses`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, answers: {}, position: 1 })
  assert.equal(skip.status, 422)
  assert.equal(skip.body.furthestPosition, 0)
  assert.equal(skip.body.questions.length, 1)

  const jump = await learner.client.put(`/api/learner/attempts/${start.body.attempt.id}/responses`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, answers: { [start.body.questions[0].id]: start.body.questions[0].options[0] }, position: 5 })
  assert.equal(jump.body.furthestPosition, 0, 'positions can only advance one step at a time')

  db.close()
})

test('clipboard, duplicate-tab, and second-session signals are recorded and flagged for mentor review', async () => {
  const { db, app, agent } = createTestContext()
  const client = agent()
  const csrf = (await bootstrapAdmin(client)).body.csrfToken
  const { q1, mentee, assessment, learner } = await createPublishedAssessment(app, client, csrf)
  const start = await learner.client.post(`/api/learner/assessments/${assessment.id}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id })
  const attemptId = start.body.attempt.id

  const forged = await learner.client.post(`/api/learner/attempts/${attemptId}/security-events`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, eventType: 'session_mismatch' })
  assert.equal(forged.status, 400, 'only the server may report session mismatches')

  const paste = await learner.client.post(`/api/learner/attempts/${attemptId}/security-events`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, eventType: 'clipboard_paste', detail: 'Paste blocked (42 characters)' })
  assert.equal(paste.status, 201)
  let flag = db.prepare('SELECT * FROM flags WHERE attempt_id = ?').get(attemptId)
  assert.equal(flag.signal, 'Paste attempted during assessment')

  const tabs = await learner.client.post(`/api/learner/attempts/${attemptId}/security-events`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, eventType: 'multiple_tabs' })
  assert.equal(tabs.status, 201)

  // A second sign-in session (another device or person) continuing the same attempt is detected server-side
  const other = agent()
  const loginCsrf = (await other.get('/api/auth/csrf')).body.csrfToken
  const login = await other.post('/api/auth/login').set('X-CSRF-Token', loginCsrf)
    .send({ email: mentee.email, password: 'mentee-password-2026' })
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
  await learner.client.put(`/api/learner/attempts/${attemptId}/responses`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, answers: { [q1.id]: '443' } })
  assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM security_events WHERE attempt_id = ? AND event_type = 'session_mismatch'`).get(attemptId).count, 1)

  db.close()
})

test('only the mentee can sit their exam, and shareable codes cannot be used to impersonate a pre-registered mentee', async () => {
  const { db, app, agent } = createTestContext()
  const client = agent()
  const csrf = (await bootstrapAdmin(client)).body.csrfToken
  const { mentee, assessment, learner } = await createPublishedAssessment(app, client, csrf)

  // Staff can preview the mentee's list but cannot start, answer, or submit on their behalf.
  const preview = await client.get(`/api/learner/assessments/${mentee.id}`)
  assert.equal(preview.status, 200)
  assert.equal(preview.body.canAttempt, false)
  const staffStart = await client.post(`/api/learner/assessments/${assessment.id}/start`).set('X-CSRF-Token', csrf).send({ menteeId: mentee.id })
  assert.equal(staffStart.status, 403)
  assert.match(staffStart.body.error, /Only the assigned mentee/)

  const own = await learner.client.get(`/api/learner/assessments/${mentee.id}`)
  assert.equal(own.body.canAttempt, true)
  const start = await learner.client.post(`/api/learner/assessments/${assessment.id}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id })
  assert.equal(start.status, 201)
  const attemptId = start.body.attempt.id
  for (const [method, path, body] of [
    ['put', `/api/learner/attempts/${attemptId}/responses`, { menteeId: mentee.id, answers: {} }],
    ['post', `/api/learner/assessments/${assessment.id}/attempts`, { menteeId: mentee.id, attemptId, answers: {} }],
    ['post', `/api/learner/attempts/${attemptId}/security-events`, { menteeId: mentee.id, eventType: 'visibility_hidden' }],
  ]) {
    assert.equal((await client[method](path).set('X-CSRF-Token', csrf).send(body)).status, 403, `staff ${method.toUpperCase()} ${path} must be refused`)
  }

  // A mentor pre-registers a mentee who has no account yet, then shares a class code.
  const target = (await client.post('/api/mentees').set('X-CSRF-Token', csrf).send({ name: 'Ama Owusu', email: 'ama@example.test' })).body.mentee
  const code = (await client.post('/api/invitations').set('X-CSRF-Token', csrf).send({ type: 'code', role: 'Mentee', maxUses: 10 })).body.invitation
  const impostor = agent()
  const impostorCsrf = (await impostor.get('/api/auth/csrf')).body.csrfToken
  const claimed = await impostor.post(`/api/invitations/${code.token}/accept`).set('X-CSRF-Token', impostorCsrf)
    .send({ name: 'Not Ama', email: 'ama@example.test', password: 'impostor-password' })
  assert.equal(claimed.status, 201)
  assert.equal(claimed.body.emailVerificationRequired, true, 'code invitations do not prove email ownership')
  const impostorLogin = await impostor.post('/api/auth/login').set('X-CSRF-Token', impostorCsrf)
    .send({ email: 'ama@example.test', password: 'impostor-password' })
  assert.equal(impostorLogin.status, 200)
  const blocked = await impostor.get(`/api/learner/assessments/${target.id}`)
  assert.equal(blocked.status, 403)
  assert.equal(blocked.body.emailVerificationRequired, true)

  // Verifying the address (which only the real owner can do) unlocks access.
  const verify = await impostor.post('/api/auth/verify-email').set('X-CSRF-Token', impostorLogin.body.csrfToken)
    .send({ token: claimed.body.verificationToken })
  assert.equal(verify.status, 200)
  assert.equal((await impostor.get(`/api/learner/assessments/${target.id}`)).status, 200)

  // An invitation can never set a password on an existing passwordless (single sign-on) account.
  db.prepare("INSERT INTO users (id, email, name, password_hash, email_verified_at, created_at) VALUES ('U-SSO', 'sso@example.test', 'SSO User', NULL, ?, ?)")
    .run(new Date().toISOString(), new Date().toISOString())
  const attacker = agent()
  const attackerCsrf = (await attacker.get('/api/auth/csrf')).body.csrfToken
  const takeover = await attacker.post(`/api/invitations/${code.token}/accept`).set('X-CSRF-Token', attackerCsrf)
    .send({ name: 'Attacker', email: 'sso@example.test', password: 'attacker-password' })
  assert.equal(takeover.status, 409)
  assert.equal(takeover.body.state, 'SignInRequired')
  assert.equal(db.prepare("SELECT password_hash FROM users WHERE id = 'U-SSO'").get().password_hash, null)

  db.close()
})

test('the background sweep finalizes timed-out attempts from the last saved draft even if the learner never returns', async () => {
  const { db, app, agent } = createTestContext()
  const client = agent()
  const csrf = (await bootstrapAdmin(client)).body.csrfToken
  const { q1, mentee, assessment, learner } = await createPublishedAssessment(app, client, csrf, { timeLimitMinutes: 10 })
  const start = await learner.client.post(`/api/learner/assessments/${assessment.id}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id })
  const attemptId = start.body.attempt.id
  await learner.client.put(`/api/learner/attempts/${attemptId}/responses`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, answers: { [q1.id]: '443' } })

  assert.equal(sweepOverdueAttempts(db), 0, 'attempts within their time limit are untouched')
  db.prepare('UPDATE assessment_attempts SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), attemptId)
  assert.equal(sweepOverdueAttempts(db), 1)
  const row = db.prepare('SELECT status, earned_points FROM assessment_attempts WHERE id = ?').get(attemptId)
  assert.equal(row.status, 'expired')
  assert.equal(row.earned_points, 1)
  assert.equal(sweepOverdueAttempts(db), 0, 'sweeping is idempotent')

  db.close()
})
