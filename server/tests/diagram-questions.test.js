import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootstrapAdmin, createTestContext } from './helpers.js'
import { createCloudQuestionGenerator } from '../lib/questionGenerator.js'
import { numericAnswersMatch } from '../question-utils.js'

const tinyJpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=='
const circuitDraft = { type: 'short_answer', prompt: 'Find the current through R2 in the diagram: ____', options: [], correctAnswer: '', correctAnswers: [], acceptedAnswers: ['2 mA', '0.002 A'], rubric: [], points: 2, difficulty: 'Medium', figure: 'F1' }
const mcqDraft = { type: 'mcq', prompt: 'What is the unit of resistance?', options: ['Ohm', 'Volt', 'Amp'], correctAnswer: 'Ohm', correctAnswers: [], acceptedAnswers: [], rubric: [], points: 1, difficulty: 'Easy', figure: '' }

test('slide diagrams reach the AI and each draft keeps the diagram it is about', async () => {
  let received = null
  const { agent } = createTestContext({
    questionGenerator: async (request) => { received = request; return { questions: [circuitDraft, mcqDraft, { ...mcqDraft, prompt: 'Unit of current?', figure: 'F9' }], usage: {}, figuresUsed: true } },
  })
  const client = agent()
  const csrf = (await bootstrapAdmin(client)).body.csrfToken
  const res = await client.post('/api/questions/generate').set('X-CSRF-Token', csrf)
    .send({ topic: 'DC circuits', count: 3, types: ['mcq', 'short_answer'], source: 'Ohm law: V = IR.', figures: [{ id: 'F1', label: 'Slide 4', dataUrl: tinyJpeg }] })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(received.figures[0].id, 'F1')
  assert.equal(res.body.questions[0].figure, 'F1')
  assert.equal(res.body.questions[1].figure, undefined)
  assert.equal(res.body.questions[2].figure, undefined, 'an unknown figure id is dropped')
  assert.equal(res.body.figuresSkipped, false)

  const tooMany = await client.post('/api/questions/generate').set('X-CSRF-Token', csrf)
    .send({ topic: 'DC circuits', count: 3, figures: Array.from({ length: 5 }, (_, i) => ({ id: `F${i + 1}`, label: 'x', dataUrl: tinyJpeg })) })
  assert.equal(tooMany.status, 400)
  const notImage = await client.post('/api/questions/generate').set('X-CSRF-Token', csrf)
    .send({ topic: 'DC circuits', count: 3, figures: [{ id: 'F1', label: 'x', dataUrl: 'data:text/html;base64,PGI+' }] })
  assert.equal(notImage.status, 400)
})

test('the cloud generator sends diagrams only to a model that reads images', async () => {
  const calls = []
  const generate = createCloudQuestionGenerator({
    env: { CEREBRAS_API_KEY: 'c', GEMINI_API_KEY: 'g' },
    fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) })
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ questions: [circuitDraft] }) } }], usage: {} }), { status: 200 })
    },
  })
  const withFigure = await generate({ topic: 'Circuits', count: 2, types: ['mcq'], difficulty: 'Mixed', figures: [{ id: 'F1', label: 'Slide 4', dataUrl: tinyJpeg }] })
  assert.equal(withFigure.figuresUsed, true)
  assert.match(calls[0].url, /generativelanguage/, 'Cerebras cannot read images, so Gemini is used')
  const parts = calls[0].body.messages[1].content
  assert.ok(Array.isArray(parts))
  assert.equal(parts[0].text, 'Figure F1:')
  assert.equal(parts[1].image_url.url, tinyJpeg)
  assert.match(parts.at(-1).text, /find a specific value/)

  await generate({ topic: 'Circuits', count: 2, types: ['mcq'], difficulty: 'Mixed' })
  assert.match(calls[1].url, /cerebras/, 'text-only requests keep the usual provider order')
  assert.equal(typeof calls[1].body.messages[1].content, 'string')
  assert.doesNotMatch(calls[1].body.messages[1].content, /Attached figures/)

  const textOnly = createCloudQuestionGenerator({
    env: { CEREBRAS_API_KEY: 'c' },
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ questions: [mcqDraft] }) } }], usage: {} }), { status: 200 }),
  })
  const fallback = await textOnly({ topic: 'Circuits', count: 1, types: ['mcq'], difficulty: 'Mixed', figures: [{ id: 'F1', label: 'Slide 4', dataUrl: tinyJpeg }] })
  assert.equal(fallback.figuresUsed, false)
})

test('numeric short answers accept equivalent values and units', () => {
  assert.ok(numericAnswersMatch('2 mA', '2mA'))
  assert.ok(numericAnswersMatch('2 mA', '0.002 A'))
  assert.ok(numericAnswersMatch('2 mA', '2'))
  assert.ok(numericAnswersMatch('2.2 kΩ', '2200 ohms'))
  assert.ok(numericAnswersMatch('10k', '10000'))
  assert.ok(numericAnswersMatch('5 V', '5.04 V'))
  assert.ok(!numericAnswersMatch('5 V', '5.2 V'))
  assert.ok(!numericAnswersMatch('2 mA', '2 V'))
  assert.ok(!numericAnswersMatch('Ohm', '2'))
})
