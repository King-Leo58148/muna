import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootstrapAdmin, createTestContext } from './helpers.js'
import { createCloudQuestionGenerator } from '../lib/questionGenerator.js'

const draft = { type: 'mcq', prompt: 'Which gas do plants absorb?', options: ['CO2', 'O2'], correctAnswer: 'CO2', correctAnswers: [], acceptedAnswers: [], rubric: [], points: 1, difficulty: 'Easy' }

test('uploaded material is passed to the AI and long material is refused', async () => {
  let received = null
  const { agent } = createTestContext({
    questionGenerator: async (request) => { received = request; return { questions: [draft], usage: {} } },
  })
  const client = agent()
  const csrf = (await bootstrapAdmin(client)).body.csrfToken
  const ok = await client.post('/api/questions/generate').set('X-CSRF-Token', csrf)
    .send({ topic: 'Plants', count: 1, types: ['mcq'], difficulty: 'Hard', source: 'Plants absorb carbon dioxide. '.repeat(10) })
  assert.equal(ok.status, 200, JSON.stringify(ok.body))
  assert.match(received.source, /carbon dioxide/)
  assert.equal(received.difficulty, 'Hard')

  const tooLong = await client.post('/api/questions/generate').set('X-CSRF-Token', csrf)
    .send({ topic: 'Plants', count: 1, types: ['mcq'], source: 'x'.repeat(30_000) })
  assert.equal(tooLong.status, 400)

  // Later batches of a large set pass earlier prompts so the AI does not repeat them.
  const batch = await client.post('/api/questions/generate').set('X-CSRF-Token', csrf)
    .send({ topic: 'Plants', count: 20, types: ['mcq'], avoid: ['What colour is chlorophyll?'] })
  assert.equal(batch.status, 200, JSON.stringify(batch.body))
  assert.deepEqual(received.avoid, ['What colour is chlorophyll?'])
  const badAvoid = await client.post('/api/questions/generate').set('X-CSRF-Token', csrf)
    .send({ topic: 'Plants', count: 1, types: ['mcq'], avoid: 'nope' })
  assert.equal(badAvoid.status, 400)
})

test('the cloud generator puts the source material in the AI request', async () => {
  let body = ''
  const generate = createCloudQuestionGenerator({
    env: { GROQ_API_KEY: 'test' },
    fetchImpl: async (_url, init) => {
      body = init.body
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ questions: [draft] }) } }], usage: {} }), { status: 200 })
    },
  })
  await generate({ topic: 'Plants', count: 1, types: ['mcq'], difficulty: 'Mixed', notes: '', source: 'Chlorophyll is green.', avoid: ['Which gas do plants absorb?'] })
  assert.match(body, /Chlorophyll is green/)
  assert.match(body, /Do NOT repeat[^"]*Which gas do plants absorb/)
  assert.match(body, /ONLY from the source material/)
})

test('emailing marks needs email set up and visible results', async () => {
  const noMail = createTestContext()
  const c1 = noMail.agent()
  const csrf1 = (await bootstrapAdmin(c1)).body.csrfToken
  const q1 = await c1.post('/api/questions').set('X-CSRF-Token', csrf1).send({ type: 'mcq', prompt: 'A?', options: ['A', 'B'], correctAnswer: 'A', difficulty: 'Easy', tags: [] })
  const a1 = await c1.post('/api/assessments').set('X-CSRF-Token', csrf1).send({ title: 'T', questionIds: [q1.body.question.id], menteeIds: [], assignAll: true })
  assert.equal((await c1.post(`/api/assessments/${a1.body.assessment.id}/email-results`).set('X-CSRF-Token', csrf1)).status, 503)

  const sent = []
  const ctx = createTestContext({ onResultEmail: async (payload) => { sent.push(payload); return { delivered: true } } })
  const c = ctx.agent()
  const csrf = (await bootstrapAdmin(c)).body.csrfToken
  const q = await c.post('/api/questions').set('X-CSRF-Token', csrf).send({ type: 'mcq', prompt: 'A?', options: ['A', 'B'], correctAnswer: 'A', difficulty: 'Easy', tags: [] })
  const a = await c.post('/api/assessments').set('X-CSRF-Token', csrf).send({ title: 'T', questionIds: [q.body.question.id], menteeIds: [], assignAll: true, feedbackPolicy: 'manual' })
  const id = a.body.assessment.id
  assert.equal((await c.post(`/api/assessments/${id}/email-results`).set('X-CSRF-Token', csrf)).status, 409)

  const mentee = await c.post('/api/mentees').set('X-CSRF-Token', csrf).send({ name: 'Ada', email: 'ada@example.test' })
  ctx.db.prepare(`INSERT INTO assessment_attempts (id, assessment_id, mentee_id, answers_json, score, earned_points, max_points, status, submitted_at)
    VALUES ('AT-1', ?, ?, '{}', '1/1', 1, 1, 'submitted', ?)`).run(id, mentee.body.mentee.id, new Date().toISOString())
  const released = await c.post(`/api/assessments/${id}/release-results`).set('X-CSRF-Token', csrf)
  assert.equal(released.status, 200)
  assert.deepEqual(released.body.email, { sent: 1, failed: 0, enabled: true })
  assert.equal(sent.length, 1)
  sent.length = 0
  const res = await c.post(`/api/assessments/${id}/email-results`).set('X-CSRF-Token', csrf)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.deepEqual(res.body, { sent: 1, failed: 0 })
  assert.equal(sent[0].email, 'ada@example.test')
  assert.equal(sent[0].earned, 1)
})
