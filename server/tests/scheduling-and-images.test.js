import assert from 'node:assert/strict'
import process from 'node:process'
import { test } from 'node:test'
import request from 'supertest'
import { bootstrapAdmin, createTestContext, signInMentee } from './helpers.js'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

test('mentors schedule an assessment before writing questions, notify mentees, and attach images', async () => {
  const emails = []
  const { app, agent } = createTestContext({ onScheduleEmail: async (payload) => { emails.push(payload); return { delivered: true } } })
  const client = agent()
  const csrf = (await bootstrapAdmin(client)).body.csrfToken

  const mentee = (await client.post('/api/mentees').set('X-CSRF-Token', csrf).send({ name: 'Ama Owusu', email: 'ama@example.test' })).body.mentee
  const learner = await signInMentee(app, client, csrf, mentee)

  // A draft with no questions yet, grouped under a course.
  const opens = new Date(Date.now() + 2 * 86400000).toISOString()
  const created = await client.post('/api/assessments').set('X-CSRF-Token', csrf)
    .send({ title: 'Midsem', course: 'EE 201 Circuits', questionIds: [], menteeIds: [mentee.id], availableFrom: opens })
  assert.equal(created.status, 201)
  assert.equal(created.body.assessment.course, 'EE 201 Circuits')
  const id = created.body.assessment.id

  // Publishing still needs a question.
  const early = await client.patch(`/api/assessments/${id}/status`).set('X-CSRF-Token', csrf).send({ status: 'Published' })
  assert.equal(early.status, 400)

  // Not visible to the mentee until announced; then shown as upcoming and not startable.
  let list = await learner.client.get(`/api/learner/assessments/${mentee.id}`)
  assert.equal(list.body.assessments.length, 0)
  const notified = await client.post(`/api/assessments/${id}/notify`).set('X-CSRF-Token', csrf).send({})
  assert.equal(notified.status, 200)
  assert.equal(notified.body.sent, 1)
  assert.equal(emails[0].kind, 'announce')
  assert.equal(emails[0].course, 'EE 201 Circuits')
  list = await learner.client.get(`/api/learner/assessments/${mentee.id}`)
  assert.equal(list.body.assessments[0].upcoming, true)
  const start = await learner.client.post(`/api/learner/assessments/${id}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id })
  assert.equal(start.status, 400)

  // Image upload: mentors only; members (including the mentee) can view it.
  const denied = await learner.client.post('/api/question-images').set('X-CSRF-Token', learner.csrf).send({ dataUrl: PNG })
  assert.equal(denied.status, 403)
  const upload = await client.post('/api/question-images').set('X-CSRF-Token', csrf).send({ dataUrl: PNG })
  assert.equal(upload.status, 201)
  const question = await client.post('/api/questions').set('X-CSRF-Token', csrf)
    .send({ type: 'drawing', prompt: 'Circle the resistors.', points: 4, imageId: upload.body.id, tags: ['EE 201 Circuits'], rubric: [{ criterion: 'Resistors', points: 4, description: 'All three circled.' }] })
  assert.equal(question.status, 201)
  assert.equal(question.body.question.imageId, upload.body.id)
  const img = await learner.client.get(upload.body.url)
  assert.equal(img.status, 200)
  assert.equal(img.headers['content-type'], 'image/png')
  assert.equal((await request(app).get(upload.body.url)).status, 401)

  // Add the question and publish.
  const edited = await client.patch(`/api/assessments/${id}`).set('X-CSRF-Token', csrf)
    .send({ title: 'Midsem', course: 'EE 201 Circuits', questionIds: [question.body.question.id], menteeIds: [mentee.id], availableFrom: opens })
  assert.equal(edited.status, 200)
  const published = await client.patch(`/api/assessments/${id}/status`).set('X-CSRF-Token', csrf).send({ status: 'Published' })
  assert.equal(published.status, 200)
})

test('the reminder run needs the cron secret and reminds each assessment once', async () => {
  process.env.CRON_SECRET = 'cron-test-secret'
  const emails = []
  const { app, agent } = createTestContext({ onScheduleEmail: async (payload) => { emails.push(payload); return { delivered: true } } })
  const client = agent()
  const csrf = (await bootstrapAdmin(client)).body.csrfToken
  const mentee = (await client.post('/api/mentees').set('X-CSRF-Token', csrf).send({ name: 'Kojo', email: 'kojo@example.test' })).body.mentee
  const created = await client.post('/api/assessments').set('X-CSRF-Token', csrf)
    .send({ title: 'Quiz 1', questionIds: [], menteeIds: [mentee.id], availableFrom: new Date(Date.now() + 12 * 3600000).toISOString() })
  await client.post(`/api/assessments/${created.body.assessment.id}/notify`).set('X-CSRF-Token', csrf).send({})
  emails.length = 0

  assert.equal((await request(app).get('/api/cron/reminders')).status, 401)
  const run = await request(app).get('/api/cron/reminders').set('Authorization', 'Bearer cron-test-secret')
  assert.equal(run.status, 200)
  assert.equal(run.body.sent, 1)
  assert.equal(emails[0].kind, 'reminder')
  const again = await request(app).get('/api/cron/reminders').set('Authorization', 'Bearer cron-test-secret')
  assert.equal(again.body.assessments, 0)
  delete process.env.CRON_SECRET
})
