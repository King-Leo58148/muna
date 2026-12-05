import { Buffer } from 'node:buffer'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { bootstrapAdmin, createTestContext, signInMentee } from './helpers.js'

async function setupExam(ctx, overrides = {}) {
  const client = ctx.agent()
  const csrf = (await bootstrapAdmin(client)).body.csrfToken
  const q1 = (await client.post('/api/questions').set('X-CSRF-Token', csrf).send({ prompt: 'Capital of Ghana?', options: ['Accra', 'Kumasi'], correctAnswer: 'Accra' })).body.question
  const q2 = (await client.post('/api/questions').set('X-CSRF-Token', csrf).send({ type: 'true_false', prompt: 'The sun is a star.', correctAnswer: 'True' })).body.question
  const mentee = (await client.post('/api/mentees').set('X-CSRF-Token', csrf).send({ name: 'Esi Mensah', email: 'esi@example.test' })).body.mentee
  const created = await client.post('/api/assessments').set('X-CSRF-Token', csrf).send({
    title: 'Proctored Exam',
    questionIds: [q1.id, q2.id],
    menteeIds: [mentee.id],
    maxAttempts: 1,
    timeLimitMinutes: 30,
    ...overrides,
  })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  await client.patch(`/api/assessments/${created.body.assessment.id}/status`).set('X-CSRF-Token', csrf).send({ status: 'Published' })
  const learner = await signInMentee(ctx.app, client, csrf, mentee)
  return { client, csrf, q1, q2, mentee, assessment: created.body.assessment, learner }
}

test('start and exit passwords, camera strikes, and the results review work end to end', async () => {
  const recordingsPath = mkdtempSync(path.join(tmpdir(), 'muna-rec-'))
  const ctx = createTestContext({ recordingsPath })
  const { client, csrf, q1, q2, mentee, assessment, learner } = await setupExam(ctx, {
    startPassword: 'open-sesame',
    exitPassword: 'invigilator-9',
    requireCamera: true,
    recordCamera: true,
    maxViolations: 3,
  })

  // Passwords are hashed and never returned
  assert.equal(assessment.hasStartPassword, true)
  assert.equal(assessment.hasExitPassword, true)
  assert.ok(!JSON.stringify(assessment).includes('open-sesame'))
  const listing = (await learner.client.get(`/api/learner/assessments/${mentee.id}`)).body.assessments[0]
  assert.equal(listing.requiresStartPassword, true)
  assert.equal(listing.lockdown, true)

  const start = (body) => learner.client.post(`/api/learner/assessments/${assessment.id}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id, ...body })
  const missing = await start({})
  assert.equal(missing.status, 403)
  assert.equal(missing.body.startPasswordRequired, true)
  assert.equal(missing.body.field, 'startPassword')
  const wrong = await start({ startPassword: 'nope' })
  assert.equal(wrong.status, 403)
  assert.match(wrong.body.error, /incorrect/)
  const started = await start({ startPassword: 'open-sesame' })
  assert.equal(started.status, 201)
  const attemptId = started.body.attempt.id

  // Camera events are strikes in a camera-proctored exam
  const event = (eventType) => learner.client.post(`/api/learner/attempts/${attemptId}/security-events`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id, eventType })
  const faceGone = await event('face_missing')
  assert.equal(faceGone.body.strike, true)
  assert.equal(faceGone.body.violations, 1)
  const flag = ctx.db.prepare('SELECT signal FROM flags WHERE attempt_id = ?').get(attemptId)
  assert.equal(flag.signal, 'Learner left the camera view')
  assert.equal((await event('violation_strike')).status, 400, 'clients cannot forge strikes')
  assert.equal((await event('proctor_exit')).status, 400, 'clients cannot forge exits')

  // Recording chunks upload in order and stream back to staff as one file
  const upload = (seq, bytes, who = learner) => who.client.put(`/api/learner/attempts/${attemptId}/recording/${seq}?menteeId=${mentee.id}`)
    .set('X-CSRF-Token', who.csrf).set('Content-Type', 'video/webm').send(Buffer.from(bytes))
  assert.equal((await upload(0, 'AAAA')).status, 201)
  assert.equal((await upload(1, 'BBBB')).status, 201)
  assert.equal((await upload(1, 'BBBB')).status, 201, 'a retried chunk overwrites instead of duplicating')
  assert.equal((await upload(2, 'x', { client, csrf })).status, 403, 'staff cannot upload recordings for a learner')
  const meta = await client.get(`/api/attempts/${attemptId}/recording/meta`)
  assert.deepEqual(meta.body, { available: true, chunks: 2, bytes: 8, segments: [{ segment: 0, chunks: 2 }] })
  // A reload starts a new recorder session: a separate, independently playable segment
  assert.equal((await upload(10000, 'CCCC')).status, 201)
  const metaAfterReload = await client.get(`/api/attempts/${attemptId}/recording/meta`)
  assert.deepEqual(metaAfterReload.body.segments, [{ segment: 0, chunks: 2 }, { segment: 1, chunks: 1 }])
  const video = await client.get(`/api/attempts/${attemptId}/recording`).buffer(true).parse((res, done) => {
    const parts = []
    res.on('data', (part) => parts.push(part))
    res.on('end', () => done(null, Buffer.concat(parts)))
  })
  assert.equal(video.status, 200)
  assert.equal(video.headers['content-type'], 'video/webm')
  assert.equal(video.body.toString(), 'AAAABBBB')
  const secondPart = await client.get(`/api/attempts/${attemptId}/recording?segment=1`)
  assert.equal(secondPart.status, 200)
  assert.equal((await learner.client.get(`/api/attempts/${attemptId}/recording`)).status, 403, 'learners cannot browse recordings')

  // Exit requires the mentor's exit password, then submits saved answers
  await learner.client.put(`/api/learner/attempts/${attemptId}/responses`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, answers: { [q1.id]: 'Kumasi', [q2.id]: 'True' } })
  const exit = (exitPassword) => learner.client.post(`/api/learner/attempts/${attemptId}/exit`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, exitPassword, answers: {} })
  const badExit = await exit('guess')
  assert.equal(badExit.status, 403)
  assert.equal(badExit.body.field, 'exitPassword')
  const exited = await exit('invigilator-9')
  assert.equal(exited.status, 201)
  assert.equal(exited.body.attempt.terminationReason, 'proctor_exit')
  assert.equal(exited.body.attempt.score, '1 / 2')

  // The learner sees what they got wrong; the key is revealed because no attempts remain (max 1)
  const review = exited.body.attempt.review
  const wrongItem = review.find((item) => item.questionId === q1.id)
  assert.equal(wrongItem.status, 'incorrect')
  assert.equal(wrongItem.yourAnswer, 'Kumasi')
  assert.equal(wrongItem.correctAnswer, 'Accra')
  assert.equal(review.find((item) => item.questionId === q2.id).status, 'correct')
  const events = ctx.db.prepare('SELECT event_type FROM security_events WHERE attempt_id = ?').all(attemptId).map((row) => row.event_type)
  assert.ok(events.includes('proctor_exit'))

  ctx.db.close()
  rmSync(recordingsPath, { recursive: true, force: true })
})

test('answer keys stay hidden while retakes remain, and validation explains every bad proctoring setting', async () => {
  const ctx = createTestContext()
  const { client, csrf, q1, q2, mentee, assessment, learner } = await setupExam(ctx, { maxAttempts: 2 })
  const started = await learner.client.post(`/api/learner/assessments/${assessment.id}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id })
  const submitted = await learner.client.post(`/api/learner/assessments/${assessment.id}/attempts`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, attemptId: started.body.attempt.id, answers: { [q1.id]: 'Kumasi', [q2.id]: 'True' } })
  const wrongItem = submitted.body.attempt.review.find((item) => item.questionId === q1.id)
  assert.equal(wrongItem.status, 'incorrect')
  assert.equal(wrongItem.correctAnswer, null, 'the correct answer is withheld while a retake is available')

  for (const [body, message] of [
    [{ maxViolations: 0 }, /Strike limit/],
    [{ maxViolations: 11 }, /Strike limit/],
    [{ startPassword: 'abc' }, /Start password must be 4 to 64/],
    [{ exitPassword: 'x'.repeat(65) }, /Exit password must be 4 to 64/],
  ]) {
    const res = await client.post('/api/assessments').set('X-CSRF-Token', csrf)
      .send({ title: 'Bad', questionIds: [q1.id], menteeIds: [mentee.id], ...body })
    assert.equal(res.status, 400)
    assert.match(res.body.error, message)
  }
  ctx.db.close()
})

test('AI question generation validates requests, returns only valid drafts, and degrades clearly', async () => {
  const calls = []
  const ctx = createTestContext({
    questionGenerator: async (request) => {
      calls.push(request)
      return {
        usage: { inputTokens: 300, outputTokens: 500 },
        questions: [
          { type: 'mcq', prompt: 'Which planet is largest?', options: ['Jupiter', 'Mars', 'Venus'], correctAnswer: 'Jupiter', correctAnswers: [], acceptedAnswers: [], rubric: [], points: 1, difficulty: 'Easy' },
          { type: 'true_false', prompt: 'Water boils at 100°C at sea level.', options: ['True', 'False'], correctAnswer: 'True', correctAnswers: [], acceptedAnswers: [], rubric: [], points: 1, difficulty: 'Easy' },
          { type: 'short_answer', prompt: 'The chemical symbol for gold is ____.', options: [], correctAnswer: '', correctAnswers: [], acceptedAnswers: ['Au'], rubric: [], points: 1, difficulty: 'Medium' },
          { type: 'multi_select', prompt: 'Select the primes.', options: ['2', '3', '4', '6'], correctAnswer: '', correctAnswers: ['2', '3'], acceptedAnswers: [], rubric: [], points: 2, difficulty: 'Medium' },
          { type: 'mcq', prompt: 'Broken: answer not in options', options: ['A', 'B'], correctAnswer: 'C', correctAnswers: [], acceptedAnswers: [], rubric: [], points: 1, difficulty: 'Easy' },
        ],
      }
    },
  })
  const client = ctx.agent()
  const csrf = (await bootstrapAdmin(client)).body.csrfToken
  const generate = (body) => client.post('/api/questions/generate').set('X-CSRF-Token', csrf).send(body)

  for (const [body, field] of [
    [{ topic: 'ab' }, 'topic'],
    [{ topic: 'Space', count: 0 }, 'count'],
    [{ topic: 'Space', count: 21 }, 'count'],
    [{ topic: 'Space', types: [] }, 'types'],
    [{ topic: 'Space', types: ['essay'] }, 'types'],
    [{ topic: 'Space', difficulty: 'Impossible' }, 'difficulty'],
  ]) {
    const res = await generate(body)
    assert.equal(res.status, 400)
    assert.equal(res.body.field, field)
  }
  assert.equal(calls.length, 0, 'invalid requests never reach the model')

  const res = await generate({ topic: 'General science', count: 5, types: ['mcq', 'true_false', 'short_answer', 'multi_select'], difficulty: 'Mixed' })
  assert.equal(res.status, 200)
  assert.equal(res.body.questions.length, 4)
  assert.equal(res.body.rejected, 1)
  assert.deepEqual(res.body.questions.map((q) => q.type), ['mcq', 'true_false', 'short_answer', 'multi_select'])
  assert.equal((await client.get('/api/questions')).body.questions.some((q) => q.prompt === 'Which planet is largest?'), false, 'drafts are not saved until imported')

  const imported = await client.post('/api/questions/import').set('X-CSRF-Token', csrf).send({ questions: res.body.questions })
  assert.equal(imported.status, 201)
  assert.equal(imported.body.questions.length, 4)
  ctx.db.close()

  const unconfigured = createTestContext()
  const plain = unconfigured.agent()
  const plainCsrf = (await bootstrapAdmin(plain)).body.csrfToken
  const off = await plain.post('/api/questions/generate').set('X-CSRF-Token', plainCsrf).send({ topic: 'Space' })
  assert.equal(off.status, 503)
  assert.match(off.body.error, /not set up/)
  unconfigured.db.close()
})

test('the free Ollama generator sends a schema-constrained request and explains setup problems', async () => {
  const { createOllamaQuestionGenerator } = await import('../lib/questionGenerator.js')
  const { draftToQuestionInput } = await import('../lib/questionGenerator.js')
  assert.equal(draftToQuestionInput({ type: 'mcq', prompt: 'p', options: ['Accra', 'Kumasi', 'accra'], correctAnswer: ' accra ' }).correctAnswer, 'Accra')
  assert.deepEqual(draftToQuestionInput({ type: 'mcq', prompt: 'p', options: ['Accra', 'Kumasi', 'accra'], correctAnswer: 'Accra' }).options, ['Accra', 'Kumasi'])
  assert.equal(draftToQuestionInput({ type: 'true_false', prompt: 'p', correctAnswer: 'true' }).correctAnswer, 'True')
  assert.equal(draftToQuestionInput({ type: 'mcq', prompt: 'p', options: ['A', 'B'], correctAnswer: 'C' }).correctAnswer, 'C', 'never invents a match')
  assert.equal(createOllamaQuestionGenerator({ env: { OLLAMA_DISABLED: '1' } }), null, 'can be switched off')
  // Zero-config: discovers an installed model, preferring ones that handle JSON well
  let chatBody
  const auto = createOllamaQuestionGenerator({
    env: {},
    fetchImpl: async (url, init) => {
      if (String(url).endsWith('/api/tags')) return new Response(JSON.stringify({ models: [{ name: 'tinyllama:latest' }, { name: 'qwen2.5:1.5b' }] }))
      chatBody = JSON.parse(init.body)
      return new Response(JSON.stringify({ message: { content: '{"questions":[]}' } }))
    },
  })
  await auto({ topic: 'x', count: 1, types: ['mcq'], difficulty: 'Easy' })
  assert.equal(chatBody.model, 'qwen2.5:1.5b')
  const empty = createOllamaQuestionGenerator({ env: {}, fetchImpl: async () => new Response('{"models":[]}') })
  await assert.rejects(empty({ topic: 'x', count: 1, types: ['mcq'], difficulty: 'Easy' }), /no models/)
  let sent
  const ok = createOllamaQuestionGenerator({
    env: { OLLAMA_MODEL: 'llama3.2' },
    fetchImpl: async (url, init) => {
      sent = { url, body: JSON.parse(init.body) }
      return new Response(JSON.stringify({ message: { content: JSON.stringify({ questions: [{ type: 'mcq' }] }) }, prompt_eval_count: 120, eval_count: 80 }), { status: 200 })
    },
  })
  const result = await ok({ topic: 'Fractions', count: 2, types: ['mcq'], difficulty: 'Easy' })
  assert.equal(sent.url, 'http://127.0.0.1:11434/api/chat')
  assert.equal(sent.body.stream, false)
  assert.equal(sent.body.format.type, 'object')
  assert.deepEqual(result.usage, { inputTokens: 120, outputTokens: 80 })

  const missingModel = createOllamaQuestionGenerator({ env: { OLLAMA_MODEL: 'llama3.2' }, fetchImpl: async () => new Response('{"error":"model not found"}', { status: 404 }) })
  await assert.rejects(missingModel({ topic: 'x', count: 1, types: ['mcq'], difficulty: 'Easy' }), /ollama pull llama3\.2/)
  const offline = createOllamaQuestionGenerator({ env: { OLLAMA_URL: 'http://127.0.0.1:9' }, fetchImpl: async () => { throw new TypeError('fetch failed') } })
  await assert.rejects(offline({ topic: 'x', count: 1, types: ['mcq'], difficulty: 'Easy' }), /needs Ollama/)
})

test('the hosted AI generator uses the configured free provider and explains key problems', async () => {
  const { createCloudQuestionGenerator, createQuestionGenerator } = await import('../lib/questionGenerator.js')
  assert.equal(createCloudQuestionGenerator({ env: {} }), null, 'off without a key')
  const calls = []
  const generate = createCloudQuestionGenerator({
    env: { GROQ_API_KEY: 'k' },
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"questions":[{"type":"mcq"}]}' } }], usage: { prompt_tokens: 3, completion_tokens: 4 } }))
    },
  })
  const result = await generate({ topic: 'Fractions', count: 1, types: ['mcq'], difficulty: 'easy' })
  assert.equal(calls[0].url, 'https://api.groq.com/openai/v1/chat/completions')
  assert.equal(calls[0].init.headers.Authorization, 'Bearer k')
  assert.deepEqual(result, { questions: [{ type: 'mcq' }], usage: { inputTokens: 3, outputTokens: 4 }, provider: 'Groq' })

  const rejected = createCloudQuestionGenerator({ env: { GEMINI_API_KEY: 'bad' }, fetchImpl: async () => new Response('{}', { status: 401 }) })
  await assert.rejects(rejected({ topic: 't', count: 1, types: ['mcq'], difficulty: 'easy' }), /Google Gemini rejected the API key/)
  assert.equal(typeof createQuestionGenerator({ env: { GITHUB_MODELS_TOKEN: 't' } }), 'function')
})

test('the hosted AI generator fails over to the next free provider', async () => {
  const { createCloudQuestionGenerator } = await import('../lib/questionGenerator.js')
  const ok = () => new Response(JSON.stringify({ choices: [{ message: { content: '{"questions":[]}' } }] }))
  const hosts = []
  const generate = createCloudQuestionGenerator({
    env: { GROQ_API_KEY: 'a', CEREBRAS_API_KEY: 'b', OPENROUTER_API_KEY: 'c', OPENROUTER_MODEL: 'x/y:free' },
    fetchImpl: async (url, init) => {
      hosts.push(new URL(url).host)
      if (hosts.length === 1) return new Response('{}', { status: 429 })
      if (hosts.length === 2) throw new TypeError('fetch failed')
      assert.equal(JSON.parse(init.body).model, 'x/y:free')
      return ok()
    },
  })
  const result = await generate({ topic: 't', count: 1, types: ['mcq'], difficulty: 'easy' })
  assert.deepEqual(hosts, ['api.groq.com', 'api.cerebras.ai', 'openrouter.ai'])
  assert.equal(result.provider, 'OpenRouter')

  const allBusy = createCloudQuestionGenerator({
    env: { GROQ_API_KEY: 'a', MISTRAL_API_KEY: 'b' },
    fetchImpl: async () => new Response('{}', { status: 429 }),
  })
  await assert.rejects(allBusy({ topic: 't', count: 1, types: ['mcq'], difficulty: 'easy' }), /All free AI services are busy/)
})

test('a retired model falls back to the provider backup models and keeps reasoning output in budget', async () => {
  const { createCloudQuestionGenerator, cloudProvidersFromEnv } = await import('../lib/questionGenerator.js')
  const groq = cloudProvidersFromEnv({ GROQ_API_KEY: 'k', GROQ_MODEL: 'llama-3.3-70b-versatile' }).map((p) => p.model)
  assert.deepEqual(groq, ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'])

  const bodies = []
  const generate = createCloudQuestionGenerator({
    env: { GROQ_API_KEY: 'k', GROQ_MODEL: 'llama-3.3-70b-versatile' },
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body)
      bodies.push(body)
      if (body.model === 'llama-3.3-70b-versatile') {
        return new Response(JSON.stringify({ error: { message: 'The model `llama-3.3-70b-versatile` has been decommissioned.', code: 'model_decommissioned' } }), { status: 400 })
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"questions":[{"type":"mcq","prompt":"Q"}]}' } }] }))
    },
  })
  const result = await generate({ topic: 'x', count: 1, types: ['mcq'], difficulty: 'Easy' })
  assert.equal(result.questions.length, 1)
  assert.equal(bodies[1].model, 'openai/gpt-oss-120b')
  assert.equal(bodies[1].reasoning_effort, 'low')
  assert.ok(bodies[1].max_tokens > bodies[0].max_tokens, 'reasoning models get room to think')

  // A bad request that is not about the model is not mistaken for a retired model.
  const badRequest = createCloudQuestionGenerator({
    env: { GROQ_API_KEY: 'k' },
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'Failed to generate JSON for this model.', code: 'json_validate_failed' } }), { status: 400 }),
  })
  await assert.rejects(badRequest({ topic: 'x', count: 1, types: ['mcq'], difficulty: 'Easy' }), /could not create questions/)
})
