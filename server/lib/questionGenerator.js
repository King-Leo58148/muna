import process from 'node:process'

export const GENERATABLE_TYPES = ['mcq', 'multi_select', 'true_false', 'short_answer', 'theory']
export const MAX_GENERATED_QUESTIONS = 20

// Kept short and stable so every request shares the same cacheable prefix and spends few input tokens.
const SYSTEM_PROMPT = `You write assessment questions for mentors. Return only JSON matching the schema.
Rules per type:
- mcq: 3-5 distinct options; correctAnswer is exactly one option string.
- multi_select: 4-6 distinct options; correctAnswers lists 2+ option strings exactly.
- true_false: options ["True","False"]; correctAnswer "True" or "False".
- short_answer: a fill-in-the-blank prompt using "____"; acceptedAnswers lists 1-4 short accepted spellings; options [].
- theory: open question; options []; rubric gives 2-4 criteria with points.
Keep prompts concise, unambiguous, factually correct, and at the requested level. No answer hints in prompts.`

const QUESTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['questions'],
  properties: {
    questions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['type', 'prompt', 'options', 'correctAnswer', 'correctAnswers', 'acceptedAnswers', 'rubric', 'points', 'difficulty'],
        properties: {
          type: { type: 'string', enum: GENERATABLE_TYPES },
          prompt: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
          correctAnswer: { type: 'string' },
          correctAnswers: { type: 'array', items: { type: 'string' } },
          acceptedAnswers: { type: 'array', items: { type: 'string' } },
          rubric: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['criterion', 'points'],
              properties: { criterion: { type: 'string' }, points: { type: 'number' } },
            },
          },
          points: { type: 'number' },
          difficulty: { type: 'string', enum: ['Easy', 'Medium', 'Hard'] },
        },
      },
    },
  },
}

/** Convert a model draft into the shape the question validator accepts, dropping fields that do not apply to its type. */
export function draftToQuestionInput(draft, tags = []) {
  const base = {
    type: draft.type,
    prompt: String(draft.prompt || '').trim(),
    points: Number.isFinite(draft.points) && draft.points > 0 ? Math.min(100, Math.round(draft.points * 100) / 100) : 1,
    difficulty: ['Easy', 'Medium', 'Hard'].includes(draft.difficulty) ? draft.difficulty : 'Medium',
    tags,
  }
  if (draft.type === 'mcq') return { ...base, options: draft.options, correctAnswer: draft.correctAnswer }
  if (draft.type === 'multi_select') return { ...base, options: draft.options, correctAnswers: draft.correctAnswers, partialCredit: true }
  if (draft.type === 'true_false') return { ...base, options: ['True', 'False'], correctAnswer: draft.correctAnswer }
  if (draft.type === 'short_answer') return { ...base, acceptedAnswers: (draft.acceptedAnswers || []).slice(0, 20) }
  return { ...base, rubric: (draft.rubric || []).map((item) => ({ criterion: String(item.criterion || ''), points: Number(item.points) || 1 })) }
}

/** Error the route can show to the mentor as-is. */
export class GeneratorError extends Error {
  constructor(message, statusCode) {
    super(message)
    this.statusCode = statusCode
  }
}

/**
 * Build a question generator backed by Ollama (https://ollama.com): free, open-source models running on your
 * own machine, so there is no per-token bill. Disabled unless OLLAMA_MODEL or OLLAMA_URL is set.
 * Token use stays low: a compact fixed prompt, schema-constrained JSON output, and a capped output length.
 */
export function createOllamaQuestionGenerator({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  if (!env.OLLAMA_MODEL && !env.OLLAMA_URL) return null
  const baseUrl = (env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '')
  const model = env.OLLAMA_MODEL || 'llama3.2'

  return async function generateQuestions({ topic, count, types, difficulty, notes }) {
    const request = [
      `Topic: ${topic}`,
      `Count: ${count}`,
      `Types (spread evenly): ${types.join(', ')}`,
      `Difficulty: ${difficulty}`,
      notes ? `Mentor notes: ${notes}` : '',
    ].filter(Boolean).join('\n')

    let response
    try {
      response = await fetchImpl(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: false,
          format: QUESTION_SCHEMA,
          // Roughly 220 output tokens per question plus headroom.
          options: { temperature: 0.4, num_predict: Math.min(8000, 400 + count * 350) },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: request },
          ],
        }),
        // Local models on modest hardware can take a while; never hang forever.
        signal: AbortSignal.timeout(180_000),
      })
    } catch (error) {
      if (error.name === 'TimeoutError') {
        throw new GeneratorError('The AI took too long. Ask for fewer questions at a time.', 504)
      }
      throw new GeneratorError('The AI generator is not running. Start Ollama on the server and try again.', 503)
    }
    const payload = await response.json().catch(() => ({}))
    if (response.status === 404) {
      throw new GeneratorError(`The AI model "${model}" is not installed. Run: ollama pull ${model}`, 503)
    }
    if (!response.ok) {
      throw new GeneratorError('The AI generator could not create questions right now. Please try again.', 502)
    }
    let parsed
    try {
      parsed = JSON.parse(payload.message?.content || '')
    } catch {
      throw new GeneratorError('The AI returned an unreadable answer. Try again or ask for fewer questions.', 502)
    }
    return {
      questions: Array.isArray(parsed.questions) ? parsed.questions : [],
      usage: { inputTokens: payload.prompt_eval_count ?? 0, outputTokens: payload.eval_count ?? 0 },
    }
  }
}
