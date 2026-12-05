import process from 'node:process'

export const GENERATABLE_TYPES = ['mcq', 'multi_select', 'true_false', 'short_answer', 'theory']
/** Questions per AI request; larger sets are generated as several requests of this size. */
export const MAX_GENERATED_QUESTIONS = 20

/** Prompt lines for attached diagrams; sent only when figures are attached, so ordinary requests stay short. */
function figureLines(figures) {
  if (!figures?.length) return []
  return [
    `Attached figures: ${figures.map((f) => `${f.id} (${f.label})`).join(', ')}.`,
    'For each figure that is a diagram with readable values (circuit, graph, table, block diagram), write 1-3 questions',
    'that set "figure" to its id and ask the learner to find a specific value from it (e.g. current, voltage, resistance,',
    'power, gain, frequency). Work the answer out step by step before writing it. Use short_answer with acceptedAnswers',
    'like ["2 mA","0.002 A"] (number then unit), or mcq with numeric options. Refer to it as "the diagram".',
    'Never invent values not shown; skip logos, photos and unreadable figures. Fill the remaining count with other',
    'question types from the text, with "figure": "".',
  ]
}

/** Prompt lines listing questions earlier batches already wrote, so a new batch does not repeat them. */
function avoidLines(avoid) {
  if (!Array.isArray(avoid) || avoid.length === 0) return []
  return ['Do NOT repeat or rephrase any of these existing questions:', ...avoid.map((prompt) => `- ${prompt}`)]
}
/** Longest uploaded-material excerpt sent to the AI; keeps requests inside free-tier limits and Vercel's 30 s. */
export const MAX_SOURCE_CHARS = 12_000

/** Prompt lines for questions written from a mentor's uploaded material, or nothing. */
function sourceLines(source) {
  const text = typeof source === 'string' ? source.trim().slice(0, MAX_SOURCE_CHARS) : ''
  if (!text) return []
  return [
    'Write every question ONLY from the source material below. Do not use facts that are not in it.',
    '<source>', text, '</source>',
  ]
}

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
          figure: { type: 'string', description: 'Id of the attached figure this question is about, or empty.' },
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

  return async function generateQuestions({ topic, count, types, difficulty, notes, source, avoid }) {
    const model = await resolveModel()
    const request = [
      `Topic: ${topic}`,
      `Count: ${count}`,
      `Types (spread evenly): ${types.join(', ')}`,
      `Difficulty: ${difficulty}`,
      notes ? `Mentor notes: ${notes}` : '',
      ...sourceLines(source),
      ...avoidLines(avoid),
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
 * Free hosted AI providers with OpenAI-compatible chat APIs. Each needs only an API key, no card.
 * Set as many keys as you like: Muna tries them in this order and moves on to the next one when a
 * provider hits its free limit, is down, or rejects its key, so mentors rarely see a failure.
 * - Groq: console.groq.com/keys (fastest, generous free tier)
 * - Cerebras: cloud.cerebras.ai (very fast, generous free tier)
 * - Google Gemini: aistudio.google.com/apikey
 * - OpenRouter: openrouter.ai/keys (free ":free" models)
 * - Mistral: console.mistral.ai/api-keys (free "Experiment" plan)
 * - GitHub Models (same family as Copilot): github.com/settings/personal-access-tokens, "Models: read"
 * Each provider's model can be changed with <PROVIDER>_MODEL, e.g. GROQ_MODEL.
 * Questions about slide diagrams need a model that reads images: `visionModel` (override with
 * <PROVIDER>_VISION_MODEL). Cerebras has none, so diagram requests skip it.
 */
export const CLOUD_PROVIDERS = {
  groq: { keyVar: 'GROQ_API_KEY', modelVar: 'GROQ_MODEL', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b', fallbackModels: ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b'], visionModel: 'qwen/qwen3.8-27b' },
  cerebras: { keyVar: 'CEREBRAS_API_KEY', modelVar: 'CEREBRAS_MODEL', label: 'Cerebras', baseUrl: 'https://api.cerebras.ai/v1', model: 'gpt-oss-120b', fallbackModels: ['llama3.1-8b'] },
  gemini: { keyVar: 'GEMINI_API_KEY', modelVar: 'GEMINI_MODEL', label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', fallbackModels: ['gemini-2.5-flash-lite'], visionModel: 'gemini-2.5-flash' },
  openrouter: { keyVar: 'OPENROUTER_API_KEY', modelVar: 'OPENROUTER_MODEL', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-oss-120b:free', fallbackModels: ['meta-llama/llama-3.3-70b-instruct:free'], visionModel: 'meta-llama/llama-4-maverick:free' },
  mistral: { keyVar: 'MISTRAL_API_KEY', modelVar: 'MISTRAL_MODEL', label: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-small-latest', visionModel: 'mistral-small-latest' },
  github: { keyVar: 'GITHUB_MODELS_TOKEN', modelVar: 'GITHUB_MODELS_MODEL', label: 'GitHub Models', baseUrl: 'https://models.github.ai/inference', model: 'openai/gpt-4.1-mini', visionModel: 'openai/gpt-4.1-mini' },
}

/** Every configured provider, in failover order. AI_API_KEY + AI_BASE_URL adds any other OpenAI-compatible service first. */
export function cloudProvidersFromEnv(env) {
  const providers = []
  if (env.AI_API_KEY && env.AI_BASE_URL) {
    const model = env.AI_MODEL || 'gpt-4o-mini'
    providers.push({ label: 'AI service', apiKey: env.AI_API_KEY, baseUrl: env.AI_BASE_URL, model, visionModel: env.AI_VISION_MODEL || model })
  }
  for (const provider of Object.values(CLOUD_PROVIDERS)) {
    if (!env[provider.keyVar]) continue
    // AI_MODEL (older setting) still overrides the model of the first provider.
    const chosen = env[provider.modelVar] || (providers.length === 0 && env.AI_MODEL) || provider.model
    // Providers retire models often; backup models are tried automatically when the chosen one is gone.
    const models = [...new Set([chosen, provider.model, ...(provider.fallbackModels || [])])]
    const visionModel = env[provider.modelVar.replace('_MODEL', '_VISION_MODEL')] || provider.visionModel
    for (const model of models) providers.push({ ...provider, apiKey: env[provider.keyVar], model, visionModel })
  }
  return providers
}

/** Vercel stops the function at 30 s, so all attempts together must finish well before that. */
const DEFAULT_CLOUD_DEADLINE_MS = 27_000

const isReasoningModel = (model) => /gpt-oss/i.test(model)
// Qwen 3.x thinks before answering by default; on Groq that breaks JSON mode and spends tokens, so it is turned off.
const isQwenThinkingModel = (model) => /qwen3/i.test(model)

/** True when the provider says the request is too big for the model (long source text, many or huge images). */
function isPayloadTooLarge(status, payload) {
  if (status === 413) return true
  if (status !== 400 && status !== 422) return false
  return /too large|too long|too many (?:tokens|images)|context (?:length|window|exceeded)|exceeds|max_tokens.*exceed|image.*exceed|reduce the/i.test(payload?.error?.message || '')
}

/** True when the provider says the model is retired or unknown (Groq: 400 model_decommissioned, 404 model_not_found). */
function isModelUnavailable(status, payload) {
  if (status === 404) return true
  if (status !== 400) return false
  const error = payload?.error || {}
  const text = `${error.code || ''} ${error.type || ''} ${error.message || ''}`
  return /model_(?:not_found|decommissioned)|decommissioned|(?:model|`[^`]*`)\s+(?:does not exist|not found|is not (?:supported|available))|unknown model|invalid model/i.test(text)
}

/** One request to one provider. Throws a GeneratorError; `retryable` says whether the next provider should be tried. */
async function callProvider(config, { content, count, fetchImpl, timeoutMs }) {
  const fail = (message, statusCode, retryable = true) => Object.assign(new GeneratorError(message, statusCode), { retryable })
  let response
  try {
    response = await fetchImpl(`${config.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({
        model: config.model,
        temperature: 0.4,
        // Reasoning models (gpt-oss) spend part of max_tokens thinking, so they get extra room and low effort.
        max_tokens: Math.min(8000, 400 + count * 350) + (isReasoningModel(config.model) ? 1500 : 0),
        response_format: { type: 'json_object' },
        ...(isReasoningModel(config.model) ? { reasoning_effort: 'low' } : {}),
        ...(isQwenThinkingModel(config.model) ? { reasoning_effort: 'none' } : {}),
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (error.name === 'TimeoutError') throw fail('The AI took too long. Ask for fewer questions at a time.', 504)
    // A very large diagram can push past a provider's payload cap; the next provider should still be tried.
    if (/body size|payload too large|request entity|too large|request_too_large|413/i.test(error.message || '')) {
      throw fail(`The diagrams are too large for ${config.label}. Remove some or use a smaller file.`, 413)
    }
    throw fail(`Could not reach ${config.label}. Please try again.`, 502)
  }
  const payload = await response.json().catch(() => ({}))
  if (response.status === 401 || response.status === 403) {
    throw fail(`${config.label} rejected the API key. Check it in the server settings.`, 503)
  }
  if (isPayloadTooLarge(response.status, payload)) {
    throw fail(`${config.label} could not take this request: the source text or the diagrams are too large. Remove a diagram or shorten the material.`, 413)
  }
  if (isModelUnavailable(response.status, payload)) {
    throw Object.assign(
      fail(`${config.label} does not offer the model "${config.model}". Set ${config.modelVar || 'AI_MODEL'} to one it lists.`, 503),
      { modelUnavailable: true },
    )
  }
  if (response.status === 429) throw fail(`The free ${config.label} limit was reached. Wait a minute and try again.`, 429)
  if (!response.ok) {
    // Providers reject requests a model cannot serve (e.g. a non-vision model given a diagram);
    // that is worth retrying elsewhere, not a dead end for the mentor.
    throw fail(`The AI generator could not create questions right now. Please try again.`, 502)
  }
  let parsed
  try {
    const content = payload.choices?.[0]?.message?.content || ''
    parsed = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, ''))
  } catch {
    throw fail('The AI returned an unreadable answer. Try again or ask for fewer questions.', 502)
  }
  return {
    questions: Array.isArray(parsed.questions) ? parsed.questions : [],
    usage: { inputTokens: payload.usage?.prompt_tokens ?? 0, outputTokens: payload.usage?.completion_tokens ?? 0 },
    provider: config.label,
  }
}

/** Question generator backed by free hosted AI services, with automatic failover. Returns null when no key is configured. */
export function createCloudQuestionGenerator({ env = process.env, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const providers = cloudProvidersFromEnv(env)
  if (!providers.length) return null
  const deadlineMs = Number(env.AI_TIMEOUT_MS) > 0 ? Number(env.AI_TIMEOUT_MS) : DEFAULT_CLOUD_DEADLINE_MS

  return async function generateQuestions({ topic, count, types, difficulty, notes, source, avoid, figures = [] }) {
    // Diagrams need a model that reads images; with none configured, write text-only questions instead.
    const visionProviders = []
    for (const config of providers) {
      if (config.visionModel && !visionProviders.some((p) => p.baseUrl === config.baseUrl)) {
        visionProviders.push({ ...config, model: config.visionModel })
      }
    }
    const useFigures = figures.length > 0 && visionProviders.length > 0
    const request = [
      `Topic: ${topic}`,
      `Count: ${count}`,
      `Types (spread evenly): ${types.join(', ')}`,
      `Difficulty: ${difficulty}`,
      notes ? `Mentor notes: ${notes}` : '',
      ...sourceLines(source),
      ...avoidLines(avoid),
      ...(useFigures ? figureLines(figures) : []),
      '',
      `Reply with a single JSON object matching this JSON Schema:\n${JSON.stringify(QUESTION_SCHEMA)}`,
    ].join('\n')
    // OpenAI-style multi-part message: each figure after its id, then the request. Vision models answer reliably
    // with the images first; with the request first, Qwen on Groq returned empty JSON.
    const content = useFigures
      ? [...figures.flatMap((f) => [
        { type: 'text', text: `Figure ${f.id}:` },
        { type: 'image_url', image_url: { url: f.dataUrl } },
      ]), { type: 'text', text: request }]
      : request
    const candidates = useFigures ? visionProviders : providers

    const stopAt = now() + deadlineMs
    const errors = []
    // A provider's backup models are only worth trying when its model was retired; any other failure
    // (limit, outage, bad key) moves straight on to the next provider.
    const skipped = new Set()
    for (const config of candidates) {
      if (skipped.has(config.baseUrl)) continue
      const timeoutMs = stopAt - now()
      if (timeoutMs < 1_000) break
      try {
        const result = await callProvider(config, { content, count, fetchImpl, timeoutMs })
        return figures.length ? { ...result, figuresUsed: useFigures } : result
      } catch (error) {
        errors.push(error)
        if (!error.retryable) break
        if (!error.modelUnavailable) skipped.add(config.baseUrl)
      }
    }
    // Every attempt failed. A retired model that a backup replaced is not the real problem, so report what
    // stopped the backups: a rate limit if any, otherwise the first other error.
    const limited = errors.find((error) => error.statusCode === 429)
    if (limited && errors.length > 1) throw new GeneratorError('All free AI services are busy right now. Wait a minute and try again.', 429)
    const first = errors.find((error) => !error.modelUnavailable) || errors[0]
      || new GeneratorError('The AI took too long. Ask for fewer questions at a time.', 504)
    throw new GeneratorError(first.message, first.statusCode)
  }
}

/** Use a hosted AI service when a key is set, otherwise Ollama on this machine. */
export function createQuestionGenerator(options = {}) {
  return createCloudQuestionGenerator(options) || createOllamaQuestionGenerator(options)
}
