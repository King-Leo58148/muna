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
  // Small local models often differ only in case or spacing; match answers to options without inventing any.
  const options = []
  for (const raw of draft.options || []) {
    const option = String(raw).trim()
    if (option && !options.some((existing) => existing.toLowerCase() === option.toLowerCase())) options.push(option)
  }
  const matchOption = (answer) => options.find((option) => option.toLowerCase() === String(answer ?? '').trim().toLowerCase()) ?? String(answer ?? '').trim()
  if (draft.type === 'mcq') return { ...base, options, correctAnswer: matchOption(draft.correctAnswer) }
  if (draft.type === 'multi_select') return { ...base, options, correctAnswers: [...new Set((draft.correctAnswers || []).map(matchOption))], partialCredit: true }
  if (draft.type === 'true_false') {
    const answer = String(draft.correctAnswer ?? '').trim().toLowerCase()
    return { ...base, options: ['True', 'False'], correctAnswer: answer === 'true' ? 'True' : answer === 'false' ? 'False' : draft.correctAnswer }
  }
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

/** Models tried in order when OLLAMA_MODEL is not set: small, free models that handle structured JSON well. */
const PREFERRED_MODELS = ['qwen2.5', 'llama3.2', 'llama3.1', 'gemma2', 'mistral', 'phi3']
export const SUGGESTED_MODEL = 'qwen2.5:1.5b'

/**
 * Build a question generator backed by Ollama (https://ollama.com): free, open-source models running on your
 * own server, so there is no per-token bill. Works with zero configuration: it finds Ollama on this machine and
 * uses an installed model (OLLAMA_MODEL pins one). Set OLLAMA_DISABLED=1 to turn the feature off.
 */
export function createOllamaQuestionGenerator({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  if (env.OLLAMA_DISABLED === '1') return null
  const baseUrl = (env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '')
  const notRunning = () => new GeneratorError(
    `AI question generation needs Ollama on the server. Install it from ollama.com, then run: ollama pull ${SUGGESTED_MODEL}`,
    503,
  )

  async function resolveModel() {
    if (env.OLLAMA_MODEL) return env.OLLAMA_MODEL
    let tags
    try {
      const response = await fetchImpl(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(5000) })
      tags = await response.json()
    } catch {
      throw notRunning()
    }
    const names = (tags.models || []).map((item) => item.name).filter(Boolean)
    const preferred = PREFERRED_MODELS.map((prefix) => names.find((name) => name.startsWith(prefix))).find(Boolean)
    const model = preferred || names[0]
    if (!model) throw new GeneratorError(`Ollama is running but has no models. On the server run: ollama pull ${SUGGESTED_MODEL}`, 503)
    return model
  }

  return async function generateQuestions({ topic, count, types, difficulty, notes }) {
    const model = await resolveModel()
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
      throw notRunning()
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

/**
 * Free hosted AI providers with OpenAI-compatible chat APIs. Each needs only an API key, no card:
 * - Groq: console.groq.com/keys
 * - Google Gemini: aistudio.google.com/apikey
 * - GitHub Models (same family as Copilot): github.com/settings/tokens, a token with the "models" permission
 */
export const CLOUD_PROVIDERS = {
  groq: { keyVar: 'GROQ_API_KEY', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  gemini: { keyVar: 'GEMINI_API_KEY', label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash' },
  github: { keyVar: 'GITHUB_MODELS_TOKEN', label: 'GitHub Models', baseUrl: 'https://models.github.ai/inference', model: 'openai/gpt-4.1-mini' },
}

/** Pick the configured cloud provider (AI_API_KEY + AI_BASE_URL works for any other OpenAI-compatible service). */
function cloudConfigFromEnv(env) {
  if (env.AI_API_KEY && env.AI_BASE_URL) {
    return { label: 'AI service', apiKey: env.AI_API_KEY, baseUrl: env.AI_BASE_URL, model: env.AI_MODEL || 'gpt-4o-mini' }
  }
  for (const provider of Object.values(CLOUD_PROVIDERS)) {
    if (env[provider.keyVar]) return { ...provider, apiKey: env[provider.keyVar], model: env.AI_MODEL || provider.model }
  }
  return null
}

/** Question generator backed by a free hosted AI service. Returns null when no key is configured. */
export function createCloudQuestionGenerator({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const config = cloudConfigFromEnv(env)
  if (!config) return null
  const baseUrl = config.baseUrl.replace(/\/+$/, '')

  return async function generateQuestions({ topic, count, types, difficulty, notes }) {
    const request = [
      `Topic: ${topic}`,
      `Count: ${count}`,
      `Types (spread evenly): ${types.join(', ')}`,
      `Difficulty: ${difficulty}`,
      notes ? `Mentor notes: ${notes}` : '',
      '',
      `Reply with a single JSON object matching this JSON Schema:\n${JSON.stringify(QUESTION_SCHEMA)}`,
    ].filter((line) => line !== null).join('\n')

    let response
    try {
      response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
        body: JSON.stringify({
          model: config.model,
          temperature: 0.4,
          max_tokens: Math.min(8000, 400 + count * 350),
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: request },
          ],
        }),
        signal: AbortSignal.timeout(60_000),
      })
    } catch (error) {
      if (error.name === 'TimeoutError') throw new GeneratorError('The AI took too long. Ask for fewer questions at a time.', 504)
      throw new GeneratorError(`Could not reach ${config.label}. Please try again.`, 502)
    }
    const payload = await response.json().catch(() => ({}))
    if (response.status === 401 || response.status === 403) {
      throw new GeneratorError(`${config.label} rejected the API key. Check it in the server settings.`, 503)
    }
    if (response.status === 404) {
      throw new GeneratorError(`${config.label} does not offer the model "${config.model}". Set AI_MODEL to one it lists.`, 503)
    }
    if (response.status === 429) {
      throw new GeneratorError(`The free ${config.label} limit was reached. Wait a minute and try again.`, 429)
    }
    if (!response.ok) throw new GeneratorError('The AI generator could not create questions right now. Please try again.', 502)
    let parsed
    try {
      const content = payload.choices?.[0]?.message?.content || ''
      parsed = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, ''))
    } catch {
      throw new GeneratorError('The AI returned an unreadable answer. Try again or ask for fewer questions.', 502)
    }
    return {
      questions: Array.isArray(parsed.questions) ? parsed.questions : [],
      usage: { inputTokens: payload.usage?.prompt_tokens ?? 0, outputTokens: payload.usage?.completion_tokens ?? 0 },
    }
  }
}

/** Use a hosted AI service when a key is set, otherwise Ollama on this machine. */
export function createQuestionGenerator(options = {}) {
  return createCloudQuestionGenerator(options) || createOllamaQuestionGenerator(options)
}
