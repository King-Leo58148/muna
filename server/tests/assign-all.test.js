import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootstrapAdmin, createTestContext } from './helpers.js'

test('an "all mentees" assessment reaches mentees who join after it was created', async () => {
  const { db, agent } = createTestContext()
  const client = agent()
  const setup = await bootstrapAdmin(client)
  const csrf = setup.body.csrfToken

  const question = await client.post('/api/questions').set('X-CSRF-Token', csrf).send({
    type: 'mcq', prompt: 'Pick A', options: ['A', 'B'], correctAnswer: 'A', difficulty: 'Easy', tags: [],
  })
  assert.equal(question.status, 201)

  const created = await client.post('/api/assessments').set('X-CSRF-Token', csrf).send({
    title: 'Tonight', questionIds: [question.body.question.id], menteeIds: [], assignAll: true,
    availableFrom: new Date(Date.now() - 60_000).toISOString(), availableUntil: new Date(Date.now() + 3_600_000).toISOString(),
  })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  assert.equal(created.body.assessment.assignAll, true)

  const noMentees = await client.post('/api/assessments').set('X-CSRF-Token', csrf).send({
    title: 'Nobody', questionIds: [question.body.question.id], menteeIds: [],
  })
  assert.equal(noMentees.status, 400)

  const mentee = await client.post('/api/mentees').set('X-CSRF-Token', csrf).send({ name: 'Late Joiner', email: 'late@example.test' })
  assert.equal(mentee.status, 201)
  const row = db.prepare('SELECT 1 AS ok FROM assessment_assignments WHERE assessment_id = ? AND mentee_id = ?')
    .get(created.body.assessment.id, mentee.body.mentee.id)
  assert.equal(row?.ok, 1)
})

test('reusable invite codes accept up to 100 uses and refuse more with a clear message', async () => {
  const { agent } = createTestContext()
  const client = agent()
  const csrf = (await bootstrapAdmin(client)).body.csrfToken
  const ok = await client.post('/api/invitations').set('X-CSRF-Token', csrf).send({ type: 'code', role: 'Mentee', days: 7, maxUses: 100 })
  assert.equal(ok.status, 201, JSON.stringify(ok.body))
  const tooMany = await client.post('/api/invitations').set('X-CSRF-Token', csrf).send({ type: 'code', role: 'Mentee', days: 7, maxUses: 101 })
  assert.equal(tooMany.status, 400)
})
