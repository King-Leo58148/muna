import { questionFromRow } from '../db.js'
import { verifyCsrf } from '../middleware/auth.js'
import { normalizeQuestionInput, validateQuestion } from '../question-utils.js'
import { pagination } from '../lib/validation.js'
import { addQuestion } from '../lib/workspaceHelpers.js'
import rateLimit from 'express-rate-limit'
import { GENERATABLE_TYPES, GeneratorError, MAX_GENERATED_QUESTIONS, MAX_SOURCE_CHARS, draftToQuestionInput } from '../lib/questionGenerator.js'

export const MAX_FIGURES_PER_REQUEST = 4
const MAX_FIGURE_CHARS = 800_000 // ~600 KB of image as base64

/** Validate an AI generation request, returning `{ error, field }` for the first problem found. */
export function validateGenerateRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Describe the questions you want generated.' }
  const topic = typeof body.topic === 'string' ? body.topic.trim() : ''
  if (topic.length < 3) return { error: 'Enter a topic of at least 3 characters.', field: 'topic' }
  if (topic.length > 300) return { error: 'Keep the topic to 300 characters or fewer.', field: 'topic' }
  const count = Number(body.count ?? 5)
  if (!Number.isInteger(count) || count < 1 || count > MAX_GENERATED_QUESTIONS) {
    return { error: `Choose between 1 and ${MAX_GENERATED_QUESTIONS} questions per request.`, field: 'count' }
  }
  const types = body.types ?? ['mcq']
  if (!Array.isArray(types) || types.length === 0) return { error: 'Choose at least one question type.', field: 'types' }
  if (types.some((type) => !GENERATABLE_TYPES.includes(type))) return { error: 'One of the chosen question types is not supported.', field: 'types' }
  const difficulty = body.difficulty ?? 'Mixed'
  if (!['Easy', 'Medium', 'Hard', 'Mixed'].includes(difficulty)) return { error: 'Difficulty must be Easy, Medium, Hard, or Mixed.', field: 'difficulty' }
  if (body.notes !== undefined && (typeof body.notes !== 'string' || body.notes.length > 500)) {
    return { error: 'Keep notes to 500 characters or fewer.', field: 'notes' }
  }
  if (body.avoid !== undefined && (!Array.isArray(body.avoid) || body.avoid.length > 100
    || body.avoid.some((prompt) => typeof prompt !== 'string' || prompt.length > 300))) {
    return { error: 'The list of questions to avoid is invalid.', field: 'avoid' }
  }
  if (body.figures !== undefined) {
    // A few small JPEGs per request: each image costs AI input tokens, and the request must stay under the body limit.
    if (!Array.isArray(body.figures) || body.figures.length > MAX_FIGURES_PER_REQUEST
      || body.figures.some((f) => !f || typeof f !== 'object'
        || typeof f.id !== 'string' || !/^F\d{1,2}$/.test(f.id)
        || typeof f.label !== 'string' || f.label.length > 40
        || typeof f.dataUrl !== 'string' || f.dataUrl.length > MAX_FIGURE_CHARS
        || !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(f.dataUrl))) {
      return { error: `Send up to ${MAX_FIGURES_PER_REQUEST} diagram images under 600 KB each.`, field: 'figures' }
    }
  }
  if (body.source !== undefined && typeof body.source !== 'string') return { error: 'The uploaded material could not be read.', field: 'source' }
  // The browser trims files to MAX_SOURCE_CHARS; allow some slack, refuse anything far bigger.
  if (typeof body.source === 'string' && body.source.length > MAX_SOURCE_CHARS * 2) {
    return { error: 'The uploaded material is too long. Upload a shorter file or a single chapter.', field: 'source' }
  }
  return null
}

/** Register organisation-scoped question bank routes. */
export function registerQuestionRoutes(router, db, { questionGenerator = null } = {}) {
  const generateLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    // A 100-question set takes 5 requests, so this still allows several full sets an hour.
    limit: 60,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `ai:${req.session?.user?.id || 'anon'}`,
    message: { error: 'You have generated a lot of questions this hour. Try again later.' },
  })

  /** Ask the AI for draft questions. Drafts are returned for mentor review and are not saved until imported. */
  router.post('/questions/generate', verifyCsrf, generateLimiter, async (req, res, next) => {
    const validationError = validateGenerateRequest(req.body)
    if (validationError) {
      res.status(400).json(validationError)
      return
    }
    if (!questionGenerator) {
      res.status(503).json({ error: 'AI question generation is not set up yet. Ask the site admin to add a free GROQ_API_KEY, GEMINI_API_KEY, or GITHUB_MODELS_TOKEN.' })
      return
    }
    const topic = req.body.topic.trim()
    const types = [...new Set(req.body.types ?? ['mcq'])]
    const count = Number(req.body.count ?? 5)
    try {
      const result = await questionGenerator({
        topic,
        count,
        types,
        difficulty: req.body.difficulty ?? 'Mixed',
        notes: typeof req.body.notes === 'string' ? req.body.notes.trim() : '',
        source: typeof req.body.source === 'string' ? req.body.source : '',
        // Trimmed so even a 100-question set adds only a few thousand input characters.
        avoid: (req.body.avoid ?? []).map((prompt) => prompt.trim().slice(0, 120)).filter(Boolean),
        figures: (req.body.figures ?? []).map(({ id, label, dataUrl }) => ({ id, label, dataUrl })),
      })
      const figureIds = new Set((req.body.figures ?? []).map((figure) => figure.id))
      const tags = [topic.slice(0, 40)]
      const drafts = []
      let rejected = 0
      for (const raw of result.questions.slice(0, count)) {
        if (!raw || !types.includes(raw.type)) {
          rejected += 1
          continue
        }
        const input = draftToQuestionInput(raw, tags)
        if (validateQuestion(input)) rejected += 1
        // `figure` tells the browser which uploaded diagram to attach to this draft.
        else drafts.push(figureIds.has(raw.figure) ? { ...input, figure: raw.figure } : input)
      }
      if (drafts.length === 0) {
        res.status(502).json({ error: 'The AI did not return any usable questions. Try a more specific topic.' })
        return
      }
      res.json({ questions: drafts, rejected, usage: result.usage, figuresSkipped: figureIds.size > 0 && !result.figuresUsed })
    } catch (error) {
      if (error instanceof GeneratorError) {
        res.status(error.statusCode).json({ error: error.message })
      } else {
        next(error)
      }
    }
  })

  router.get('/questions', (req, res) => {
    const { page, limit, offset } = pagination(req)
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : ''
    const clauses = ['organisation_id = ?']
    const params = [req.org.id]
    if (search) {
      clauses.push('(lower(prompt) LIKE ? OR lower(id) LIKE ?)')
      params.push(`%${search}%`, `%${search}%`)
    }
    const where = `WHERE ${clauses.join(' AND ')}`
    const total = db.prepare(`SELECT COUNT(*) AS count FROM questions ${where}`).get(...params).count
    const rows = db.prepare(`SELECT * FROM questions ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset)
    res.json({ questions: rows.map(questionFromRow), pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } })
  })

  router.post('/questions', verifyCsrf, (req, res) => {
    const validationError = validateQuestion(req.body)
    if (validationError) {
      res.status(400).json({ error: validationError })
      return
    }
    res.status(201).json({ question: addQuestion(db, req.body, req.org.id) })
  })

  router.post('/questions/import', verifyCsrf, (req, res) => {
    const questions = req.body?.questions
    if (!Array.isArray(questions) || questions.length === 0 || questions.length > 500) {
      res.status(400).json({ error: 'Provide between 1 and 500 questions to import.' })
      return
    }
    const invalidIndex = questions.findIndex((question) => validateQuestion(question))
    if (invalidIndex !== -1) {
      res.status(400).json({ error: `Question ${invalidIndex + 1}: ${validateQuestion(questions[invalidIndex])}` })
      return
    }
    const insertQuestions = db.transaction((items) => items.map((item) => addQuestion(db, item, req.org.id)))
    const imported = insertQuestions(questions)
    res.status(201).json({ questions: imported })
  })

  router.patch('/questions/:id', verifyCsrf, (req, res) => {
    const validationError = validateQuestion(req.body)
    if (validationError) {
      res.status(400).json({ error: validationError })
      return
    }
    const existing = db.prepare('SELECT * FROM questions WHERE id = ? AND organisation_id = ?').get(req.params.id, req.org.id)
    if (!existing) {
      res.status(404).json({ error: 'Question not found.' })
      return
    }
    const normalized = normalizeQuestionInput(req.body)
    db.prepare(`
      UPDATE questions
      SET type = ?, prompt = ?, options_json = ?, correct_answer = ?,
          points = ?, difficulty = ?, tags_json = ?, config_json = ?, rubric_json = ?,
          status = 'Published'
      WHERE id = ? AND organisation_id = ?
    `).run(
      normalized.type,
      normalized.prompt,
      JSON.stringify(normalized.options),
      normalized.correctAnswer,
      normalized.points,
      normalized.difficulty,
      JSON.stringify(normalized.tags),
      JSON.stringify(normalized.config),
      JSON.stringify(normalized.rubric),
      req.params.id,
      req.org.id,
    )
    const row = db.prepare('SELECT * FROM questions WHERE id = ? AND organisation_id = ?').get(req.params.id, req.org.id)
    res.json({ question: questionFromRow(row) })
  })

  router.delete('/questions/:id', verifyCsrf, (req, res) => {
    const existing = db.prepare('SELECT id FROM questions WHERE id = ? AND organisation_id = ?').get(req.params.id, req.org.id)
    if (!existing) {
      res.status(404).json({ error: 'Question not found.' })
      return
    }
    const inUse = db.prepare('SELECT COUNT(*) AS count FROM assessment_questions WHERE question_id = ?').get(req.params.id).count
    if (inUse) {
      res.status(409).json({ error: 'This question is used by one or more assessments and cannot be deleted.' })
      return
    }
    db.prepare('DELETE FROM questions WHERE id = ? AND organisation_id = ?').run(req.params.id, req.org.id)
    res.json({ ok: true })
  })
}
