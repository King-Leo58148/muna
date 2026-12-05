import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import request from 'supertest'
import { createApp } from '../app.js'
import { createDatabase } from '../db.js'
import { SQLiteSessionStore } from '../sqlite-session-store.js'
import { bootstrapAdmin, createTestContext } from './helpers.js'

test('workspaces expose shareable join IDs that can be used, paused, rotated, and hidden from mentees', async () => {
  const { agent } = createTestContext({
    orgName: 'Founders Cohort',
    orgSlug: 'founders-cohort',
  })

  const mentorClient = agent()
  const setupRes = await bootstrapAdmin(mentorClient, { name: 'Mentor Owner', email: 'mentor@example.test' })
  assert.equal(setupRes.status, 200)
  const mentorCsrf = setupRes.body.csrfToken

  // Default org receives a WS-* join code; newly created workspaces expose their workspace ID (ORG-*) directly.
  const defaultOrgs = await mentorClient.get('/api/organisations')
  assert.equal(defaultOrgs.status, 200)
  const defaultOrg = defaultOrgs.body.organisations[0]
  assert.ok(defaultOrg.joinCode.startsWith('WS-'))
  assert.equal(defaultOrg.allowWorkspaceJoin, true)

  const createdRes = await mentorClient.post('/api/organisations')
    .set('X-CSRF-Token', mentorCsrf)
    .send({ name: 'Physics Dept' })
  assert.equal(createdRes.status, 201)
  const workspaceOrg = createdRes.body.organisation
  assert.equal(workspaceOrg.joinCode, workspaceOrg.id)
  assert.equal(workspaceOrg.allowWorkspaceJoin, true)

  const membersRes = await mentorClient.get('/api/members').set('X-Organisation-Id', workspaceOrg.id)
  assert.equal(membersRes.status, 200)
  assert.equal(membersRes.body.organisation.joinCode, workspaceOrg.id)
  assert.equal(membersRes.body.organisation.allowWorkspaceJoin, true)

  // Public preview accepts workspace ID case-insensitively and identifies it as a workspace invite.
  const learnerClient = agent()
  const previewRes = await learnerClient.get(`/api/invitations/${workspaceOrg.id.toLowerCase()}`)
  assert.equal(previewRes.status, 200)
  assert.equal(previewRes.body.invitation.type, 'workspace')
  assert.equal(previewRes.body.invitation.organisationId, workspaceOrg.id)
  assert.equal(previewRes.body.invitation.role, 'Mentee')

  // Pausing direct workspace joining returns 410 for both preview and accept.
  const pauseRes = await mentorClient.patch('/api/organisations/join-code')
    .set('X-CSRF-Token', mentorCsrf)
    .set('X-Organisation-Id', workspaceOrg.id)
    .send({ allowWorkspaceJoin: false })
  assert.equal(pauseRes.status, 200)
  assert.equal(pauseRes.body.allowWorkspaceJoin, false)

  const pausedPreview = await learnerClient.get(`/api/invitations/${workspaceOrg.id}`)
  assert.equal(pausedPreview.status, 410)
  assert.equal(pausedPreview.body.state, 'Revoked')

  // Re-enabling and rotating issues a new WS-* join code and invalidates the old one.
  const enableRes = await mentorClient.patch('/api/organisations/join-code')
    .set('X-CSRF-Token', mentorCsrf)
    .set('X-Organisation-Id', workspaceOrg.id)
    .send({ allowWorkspaceJoin: true })
  assert.equal(enableRes.status, 200)
  assert.equal(enableRes.body.allowWorkspaceJoin, true)

  const rotateRes = await mentorClient.post('/api/organisations/join-code/rotate')
    .set('X-CSRF-Token', mentorCsrf)
    .set('X-Organisation-Id', workspaceOrg.id)
  assert.equal(rotateRes.status, 200)
  const rotatedCode = rotateRes.body.joinCode
  assert.ok(rotatedCode.startsWith('WS-'))
  assert.notEqual(rotatedCode, workspaceOrg.id)

  assert.equal((await learnerClient.get(`/api/invitations/${workspaceOrg.id}`)).status, 404)
  assert.equal((await learnerClient.get(`/api/invitations/${rotatedCode}`)).status, 200)

  // First-timer joins with the rotated workspace ID, verifies email, and cannot see staff joinCode or admin controls.
  const learnerCsrf = (await learnerClient.get('/api/auth/csrf')).body.csrfToken
  const acceptRes = await learnerClient.post(`/api/invitations/${rotatedCode}/accept`)
    .set('X-CSRF-Token', learnerCsrf)
    .send({ name: 'Tunde Student', email: 'tunde@example.test', password: 'student-password-2026' })
  assert.equal(acceptRes.status, 201)
  assert.equal(acceptRes.body.member.role, 'Mentee')
  assert.ok(acceptRes.body.verificationToken)

  const verifyRes = await learnerClient.post('/api/auth/verify-email')
    .set('X-CSRF-Token', learnerCsrf)
    .send({ token: acceptRes.body.verificationToken })
  assert.equal(verifyRes.status, 200)

  const loginRes = await learnerClient.post('/api/auth/login')
    .set('X-CSRF-Token', learnerCsrf)
    .send({ email: 'tunde@example.test', password: 'student-password-2026' })
  assert.equal(loginRes.status, 200)

  const learnerOrgs = await learnerClient.get('/api/organisations')
  assert.equal(learnerOrgs.status, 200)
  assert.equal(learnerOrgs.body.organisations[0].joinCode, undefined)
  assert.equal(learnerOrgs.body.organisations[0].allowWorkspaceJoin, undefined)

  const forbiddenRotate = await learnerClient.post('/api/organisations/join-code/rotate')
    .set('X-CSRF-Token', loginRes.body.csrfToken)
    .set('X-Organisation-Id', workspaceOrg.id)
  assert.equal(forbiddenRotate.status, 403)
})

test('SQLiteSessionStore skips redundant touch writes within the 30-minute threshold', async () => {
  const { db } = createTestContext()
  const store = new SQLiteSessionStore(db)
  const baseExpiry = Date.now() + 8 * 60 * 60 * 1000

  await new Promise((resolve, reject) => {
    store.set('sid-throttle', { cookie: { expires: new Date(baseExpiry).toISOString() }, user: { id: 'U-1' } }, (err) => {
      if (err) reject(err)
      else resolve()
    })
  })

  // Advancing by 5 minutes is inside the 30-minute threshold and skips writing to SQLite.
  await new Promise((resolve, reject) => {
    store.touch('sid-throttle', { cookie: { expires: new Date(baseExpiry + 5 * 60 * 1000).toISOString() } }, (err) => {
      if (err) reject(err)
      else resolve()
    })
  })
  assert.equal(db.prepare('SELECT expires FROM sessions WHERE sid = ?').get('sid-throttle').expires, baseExpiry)

  // Advancing past 30 minutes persists the updated sliding expiry.
  const extendedExpiry = baseExpiry + 45 * 60 * 1000
  await new Promise((resolve, reject) => {
    store.touch('sid-throttle', { cookie: { expires: new Date(extendedExpiry).toISOString() } }, (err) => {
      if (err) reject(err)
      else resolve()
    })
  })
  assert.equal(db.prepare('SELECT expires FROM sessions WHERE sid = ?').get('sid-throttle').expires, extendedExpiry)
})

test('60+ first-time mentees can join via Workspace ID, start, autosave, and submit concurrently with zero server errors', async (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'muna-load-'))
  const dbPath = path.join(tempDir, 'muna.sqlite')
  const db = createDatabase(dbPath)
  t.after(() => {
    try { db.close() } catch { /* already closed */ }
    rmSync(tempDir, { recursive: true, force: true })
  })

  const app = createApp({
    db,
    setupCode: 'test-setup-code',
    sessionSecret: 'test-session-secret-long-enough-for-tests',
  })

  const mentor = request.agent(app)
  const setupRes = await bootstrapAdmin(mentor, { name: 'Coach Amina', email: 'amina@example.test' })
  assert.equal(setupRes.status, 200)
  const mentorCsrf = setupRes.body.csrfToken

  // Mentor creates a dedicated workspace and publishes an assignAll exam before mentees join.
  const orgRes = await mentor.post('/api/organisations')
    .set('X-CSRF-Token', mentorCsrf)
    .send({ name: 'Cohort 2026' })
  assert.equal(orgRes.status, 201)
  const org = orgRes.body.organisation
  const joinCode = org.joinCode
  assert.equal(joinCode, org.id)

  const qRes = await mentor.post('/api/questions')
    .set('X-CSRF-Token', mentorCsrf)
    .set('X-Organisation-Id', org.id)
    .send({
      type: 'mcq',
      prompt: 'What is 6 * 7?',
      options: ['36', '42', '48'],
      correctAnswer: '42',
      points: 5,
    })
  assert.equal(qRes.status, 201)
  const questionId = qRes.body.question.id

  const assessRes = await mentor.post('/api/assessments')
    .set('X-CSRF-Token', mentorCsrf)
    .set('X-Organisation-Id', org.id)
    .send({
      title: 'Mass Cohort Exam',
      questionIds: [questionId],
      menteeIds: [],
      assignAll: true,
      timeLimitMinutes: 30,
      securityMode: 'strict_web',
    })
  assert.equal(assessRes.status, 201)
  const assessmentId = assessRes.body.assessment.id

  const publishRes = await mentor.patch(`/api/assessments/${assessmentId}/status`)
    .set('X-CSRF-Token', mentorCsrf)
    .set('X-Organisation-Id', org.id)
    .send({ status: 'Published' })
  assert.equal(publishRes.status, 200)

  const COHORT_SIZE = 60
  const learners = await Promise.all(Array.from({ length: COHORT_SIZE }, async (_, index) => {
    const client = request.agent(app)
    const email = `student${index}@cohort.test`
    const password = `cohort-pass-${index}-2026`

    const preview = await client.get(`/api/invitations/${joinCode}`)
    assert.equal(preview.status, 200, `Preview failed for student ${index}: ${preview.status}`)

    const csrfRes = await client.get('/api/auth/csrf')
    const csrf = csrfRes.body.csrfToken
    const accept = await client.post(`/api/invitations/${joinCode}/accept`)
      .set('X-CSRF-Token', csrf)
      .send({ name: `Student ${index}`, email, password })
    assert.equal(accept.status, 201, `Accept failed for student ${index}: ${accept.status} ${JSON.stringify(accept.body)}`)

    const verify = await client.post('/api/auth/verify-email')
      .set('X-CSRF-Token', csrf)
      .send({ token: accept.body.verificationToken })
    assert.equal(verify.status, 200, `Verify failed for student ${index}: ${verify.status}`)

    const login = await client.post('/api/auth/login')
      .set('X-CSRF-Token', csrf)
      .send({ email, password })
    assert.equal(login.status, 200, `Login failed for student ${index}: ${login.status}`)

    return {
      client,
      csrf: login.body.csrfToken,
      menteeId: accept.body.menteeId,
    }
  }))

  // All 60 learners fetch their profile & exam list concurrently.
  await Promise.all(learners.map(async (learner, index) => {
    const meRes = await learner.client.get('/api/learner/me')
    assert.equal(meRes.status, 200, `learner/me failed for ${index}: ${meRes.status}`)
    assert.equal(meRes.body.mentees[0].id, learner.menteeId)

    const listRes = await learner.client.get(`/api/learner/assessments/${learner.menteeId}`)
    assert.equal(listRes.status, 200, `assessments list failed for ${index}: ${listRes.status}`)
    assert.equal(listRes.body.assessments.length, 1)
  }))

  // All 60 learners storm /start concurrently, then resume, autosave, log security events, and submit.
  const attemptIds = await Promise.all(learners.map(async (learner, index) => {
    const startRes = await learner.client.post(`/api/learner/assessments/${assessmentId}/start`)
      .set('X-CSRF-Token', learner.csrf)
      .send({ menteeId: learner.menteeId })
    assert.equal(startRes.status, 201, `start failed for ${index}: ${startRes.status} ${JSON.stringify(startRes.body)}`)

    // Duplicate click / reload resumes cleanly without consuming another attempt.
    const resumeRes = await learner.client.post(`/api/learner/assessments/${assessmentId}/start`)
      .set('X-CSRF-Token', learner.csrf)
      .send({ menteeId: learner.menteeId })
    assert.equal(resumeRes.status, 200, `resume failed for ${index}: ${resumeRes.status}`)
    assert.equal(resumeRes.body.resumed, true)
    assert.equal(resumeRes.body.attempt.id, startRes.body.attempt.id)

    return startRes.body.attempt.id
  }))

  await Promise.all(learners.map(async (learner, index) => {
    const attemptId = attemptIds[index]
    const [saveRes, secRes] = await Promise.all([
      learner.client.put(`/api/learner/attempts/${attemptId}/responses`)
        .set('X-CSRF-Token', learner.csrf)
        .send({ menteeId: learner.menteeId, answers: { [questionId]: '42' } }),
      learner.client.post(`/api/learner/attempts/${attemptId}/security-events`)
        .set('X-CSRF-Token', learner.csrf)
        .send({ menteeId: learner.menteeId, eventType: 'fullscreen_entered' }),
    ])
    assert.equal(saveRes.status, 200, `autosave failed for ${index}: ${saveRes.status} ${JSON.stringify(saveRes.body)}`)
    assert.equal(secRes.status, 201, `security event failed for ${index}: ${secRes.status} ${JSON.stringify(secRes.body)}`)

    const submitRes = await learner.client.post(`/api/learner/assessments/${assessmentId}/attempts`)
      .set('X-CSRF-Token', learner.csrf)
      .send({ menteeId: learner.menteeId, attemptId, answers: { [questionId]: '42' } })
    assert.equal(submitRes.status, 201, `submit failed for ${index}: ${submitRes.status} ${JSON.stringify(submitRes.body)}`)
    assert.equal(submitRes.body.attempt.score, '5 / 5')
  }))

  const count = db.prepare(`SELECT COUNT(*) AS count FROM assessment_attempts WHERE assessment_id = ? AND status = 'submitted'`).get(assessmentId).count
  assert.equal(count, COHORT_SIZE)
})
