import { useState } from 'react'
import apiRequest, { requestCsrfToken } from '../services/adminApi'
import { ACCEPTED_FILE_TYPES, extractTextFromFile } from '../../lib/extractText'

/** Most questions per set, and per server request; bigger sets are generated in batches. */
const MAX_SET = 100
const BATCH = 20
/** Diagrams per AI request (some free vision models accept at most 5 images). Each is sent in one batch only. */
const FIGURES_PER_BATCH = 4

/**
 * Split a set into requests: at most BATCH questions each, and enough requests that every diagram is sent once,
 * spread evenly, so a 100-question set does not resend the same images five times.
 */
function planBatches(total, figures) {
  const batches = Math.max(Math.ceil(total / BATCH), Math.ceil(figures.length / FIGURES_PER_BATCH), 1)
  return Array.from({ length: batches }, (_, i) => ({
    count: Math.floor(total / batches) + (i < total % batches ? 1 : 0),
    figures: figures.filter((_, f) => f % batches === i),
  })).filter((batch) => batch.count > 0)
}

const TYPE_CHOICES = [
  { value: 'mcq', label: 'Multiple choice' },
  { value: 'multi_select', label: 'Multi-select' },
  { value: 'true_false', label: 'True / false' },
  { value: 'short_answer', label: 'Fill in the blank' },
  { value: 'theory', label: 'Theory (written)' },
]
const TYPE_LABELS = Object.fromEntries(TYPE_CHOICES.map((choice) => [choice.value, choice.label]))

function answerKey(question) {
  if (question.type === 'multi_select') return question.correctAnswers.join(', ')
  if (question.type === 'short_answer') return question.acceptedAnswers.join(' / ') || 'Marked by mentor'
  if (question.type === 'theory') return `Rubric: ${question.rubric.map((item) => item.criterion).join('; ') || 'mentor-graded'}`
  return question.correctAnswer
}

/** Generate draft questions with AI, review them, then add the chosen ones to the question bank. */
export default function AiGenerateModal({ onClose, onAdded, extraTags = [] }) {
  const [topic, setTopic] = useState('')
  const [count, setCount] = useState('5')
  const [types, setTypes] = useState(['mcq', 'true_false', 'short_answer'])
  const [difficulty, setDifficulty] = useState('Mixed')
  const [notes, setNotes] = useState('')
  const [drafts, setDrafts] = useState([])
  const [progress, setProgress] = useState(null)
  const [chosen, setChosen] = useState([])
  const [fieldErrors, setFieldErrors] = useState({})
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState('topic') // 'topic' | 'file'
  const [source, setSource] = useState(null) // { name, text, truncated }
  const [reading, setReading] = useState(false)

  async function handleFile(event) {
    const file = event.target.files?.[0]
    setFieldErrors({})
    setError('')
    if (!file) return
    setReading(true)
    try {
      const { text, truncated, figures } = await extractTextFromFile(file, { withFigures: true })
      setSource({ name: file.name, text, truncated, figures: figures.map((figure, i) => ({ ...figure, id: `F${i + 1}` })) })
      // Diagram questions are "find the value" answers or numeric MCQs, so make sure both types are on.
      if (figures.length) setTypes((current) => [...new Set([...current, 'mcq', 'short_answer'])])
      if (!topic.trim()) setTopic(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 300))
    } catch (readError) {
      setSource(null)
      setFieldErrors({ source: readError.message })
    } finally {
      setReading(false)
    }
  }

  function validate() {
    const errors = {}
    if (mode === 'file' && !source) errors.source = 'Upload a file for the AI to read.'
    if (topic.trim().length < 3) errors.topic = 'Enter a topic of at least 3 characters.'
    else if (topic.trim().length > 300) errors.topic = 'Keep the topic to 300 characters or fewer.'
    const number = Number(count)
    if (!Number.isInteger(number) || number < 1 || number > MAX_SET) errors.count = `Choose between 1 and ${MAX_SET} questions.`
    if (types.length === 0) errors.types = 'Choose at least one question type.'
    if (notes.length > 500) errors.notes = 'Keep notes to 500 characters or fewer.'
    return errors
  }

  async function generate(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    const errors = validate()
    setFieldErrors(errors)
    if (Object.keys(errors).length) return
    setBusy(true)
    setProgress(null)
    const target = Number(count)
    const figures = mode === 'file' ? source?.figures || [] : []
    const collected = []
    const seen = new Set()
    let rejected = 0
    let figuresSkipped = false
    try {
      const { csrfToken } = await requestCsrfToken()
      // Each batch is told what earlier ones wrote so it does not repeat them. A batch that comes back short is
      // topped up by extra text-only batches (at most two) instead of resending diagrams.
      const queue = planBatches(target, figures)
      let extra = 0
      let failures = 0
      while (collected.length < target && (queue.length || extra < 2)) {
        const batch = queue.shift() || { count: Math.min(BATCH, target - collected.length), figures: [], extra: extra++ }
        setProgress({ done: collected.length, total: target })
        try {
          const result = await apiRequest('/questions/generate', {
            method: 'POST',
            csrfToken,
            body: {
              topic: topic.trim(), count: Math.min(batch.count, target - collected.length), types, difficulty,
              ...(notes.trim() ? { notes: notes.trim() } : {}),
              ...(mode === 'file' && source ? { source: source.text } : {}),
              ...(collected.length ? { avoid: collected.slice(-100).map((q) => q.prompt.slice(0, 120)) } : {}),
              ...(batch.figures.length ? { figures: batch.figures.map(({ id, label, dataUrl }) => ({ id, label, dataUrl })) } : {}),
            },
          })
          for (const question of result.questions) {
            const key = question.prompt.trim().toLowerCase()
            if (collected.length >= target || seen.has(key)) continue
            seen.add(key)
            collected.push(question)
          }
          rejected += result.rejected || 0
          figuresSkipped ||= Boolean(result.figuresSkipped)
          failures = 0
        } catch (batchError) {
          // Validation and set-up errors will not fix themselves; a flaky batch gets one retry.
          failures += 1
          if (batchError.field || collected.length === 0 || failures > 1) throw batchError
          if (batch.extra === undefined) queue.unshift(batch)
        }
      }
      if (collected.length < target) {
        setNotice(`The AI wrote ${collected.length} of ${target} questions. Review these, or generate more afterwards.`)
      }
    } catch (requestError) {
      if (!collected.length) {
        setError(requestError.message)
        if (requestError.field) setFieldErrors({ [requestError.field]: requestError.message })
      } else {
        setNotice(`Only ${collected.length} of ${target} questions could be generated (${requestError.message}). Review these, or generate more afterwards.`)
      }
    } finally {
      if (collected.length) {
        setDrafts(collected)
        setChosen(collected.map((_, index) => index))
        const messages = []
        if (figuresSkipped) messages.push('The AI service set up on this server cannot read images, so no diagram questions were written. Add a GROQ_API_KEY or GEMINI_API_KEY to enable them.')
        if (rejected) messages.push(`${rejected} draft${rejected === 1 ? ' was' : 's were'} dropped because ${rejected === 1 ? 'it' : 'they'} failed validation.`)
        if (messages.length && collected.length >= target) setNotice(messages.join(' '))
      }
      setProgress(null)
      setBusy(false)
    }
  }

  const figureById = new Map((source?.figures || []).map((figure) => [figure.id, figure]))

  async function addToBank() {
    const selected = drafts
      .filter((_, index) => chosen.includes(index))
      .map((draft) => ({ ...draft, tags: [...new Set([...(draft.tags || []), ...extraTags.filter(Boolean)])] }))
    if (selected.length === 0) {
      setError('Tick at least one question to add.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const { csrfToken } = await requestCsrfToken()
      // Upload each diagram a chosen draft uses once, then attach it to every question about it.
      const imageIds = new Map()
      for (const id of new Set(selected.map((draft) => draft.figure).filter(Boolean))) {
        const figure = figureById.get(id)
        if (!figure) continue
        const uploaded = await apiRequest('/question-images', { method: 'POST', body: { dataUrl: figure.dataUrl }, csrfToken })
        imageIds.set(id, uploaded.id)
      }
      const questions = selected.map(({ figure, ...draft }) => (imageIds.has(figure) ? { ...draft, imageId: imageIds.get(figure) } : draft))
      const result = await apiRequest('/questions/import', { method: 'POST', csrfToken, body: { questions } })
      onAdded?.(selected.length, result.questions || [])
      onClose()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" role="presentation">
      <section className="modal-card ai-generate-modal" role="dialog" aria-modal="true" aria-labelledby="ai-generate-title">
        <div className="modal-heading">
          <div>
            <p className="eyebrow">AI ASSISTANT</p>
            <h2 id="ai-generate-title">Generate questions</h2>
          </div>
          <button type="button" className="small-button" onClick={onClose} aria-label="Close">Close</button>
        </div>

        {drafts.length === 0 ? (
          <form className="ai-generate-form" onSubmit={generate} noValidate>
            <div className="ai-mode-toggle" role="radiogroup" aria-label="Where questions come from">
              <label className={`radio-pill ${mode === 'topic' ? 'radio-pill-active' : ''}`}><input type="radio" name="ai-mode" checked={mode === 'topic'} onChange={() => { setMode('topic'); setFieldErrors({}) }} />From a topic</label>
              <label className={`radio-pill ${mode === 'file' ? 'radio-pill-active' : ''}`}><input type="radio" name="ai-mode" checked={mode === 'file'} onChange={() => { setMode('file'); setFieldErrors({}) }} />From a file (notes, slides, PDF)</label>
            </div>
            {mode === 'file' && (
              <div className={`ai-file-drop ${source ? 'ai-file-drop-ready' : ''}`}>
                <label className="form-label">Study material
                  <input type="file" accept={ACCEPTED_FILE_TYPES} onChange={handleFile} disabled={reading || busy} />
                </label>
                <small>
                  {reading ? 'Reading file…'
                    : source ? `✓ ${source.name}: ${source.text.length.toLocaleString()} characters read${source.truncated ? ' (long file, the first part is used)' : ''}.`
                      : 'PDF, Word (.docx), PowerPoint (.pptx) or text. The AI writes questions only from this material. The file stays on your computer; only its text and any diagrams found are sent.'}
                </small>
                {source?.figures?.length > 0 && (
                  <div className="ai-figures">
                    <small>{source.figures.length} diagram{source.figures.length === 1 ? '' : 's'} found. The AI will ask mentees to find values from {source.figures.length === 1 ? 'it' : 'them'}, alongside other questions. Remove any that are not useful (each one sent costs AI usage).</small>
                    <ul>
                      {source.figures.map((figure) => (
                        <li key={figure.id}>
                          <img src={figure.dataUrl} alt={`Diagram from ${figure.label}`} />
                          <span>{figure.label}</span>
                          <button type="button" className="small-button" aria-label={`Remove diagram from ${figure.label}`}
                            onClick={() => setSource((current) => ({ ...current, figures: current.figures.filter((f) => f.id !== figure.id) }))}>×</button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {fieldErrors.source && <span className="form-error" role="alert">{fieldErrors.source}</span>}
              </div>
            )}
            <label className="form-label">{mode === 'file' ? 'Title / topic' : 'Topic'}
              <input
                value={topic}
                maxLength={300}
                placeholder="e.g. Photosynthesis for Grade 8"
                aria-invalid={fieldErrors.topic ? 'true' : undefined}
                onChange={(event) => { setTopic(event.target.value); setFieldErrors({}) }}
              />
              {fieldErrors.topic && <span className="form-error" role="alert">{fieldErrors.topic}</span>}
            </label>
            <fieldset className="ai-type-picker">
              <legend>Question types (mixed evenly)</legend>
              {TYPE_CHOICES.map((choice) => (
                <label key={choice.value} className="checkbox-inline">
                  <input
                    type="checkbox"
                    checked={types.includes(choice.value)}
                    onChange={() => { setTypes((current) => current.includes(choice.value) ? current.filter((t) => t !== choice.value) : [...current, choice.value]); setFieldErrors({}) }}
                  />
                  <span>{choice.label}</span>
                </label>
              ))}
              {fieldErrors.types && <span className="form-error" role="alert">{fieldErrors.types}</span>}
            </fieldset>
            <div className="assessment-settings-grid">
              <label className="form-label">How many
                <input type="number" min="1" max={MAX_SET} value={count} aria-invalid={fieldErrors.count ? 'true' : undefined} onChange={(event) => { setCount(event.target.value); setFieldErrors({}) }} />
                {fieldErrors.count && <span className="form-error" role="alert">{fieldErrors.count}</span>}
              </label>
              <label className="form-label">Difficulty
                <select value={difficulty} onChange={(event) => setDifficulty(event.target.value)}>
                  <option value="Mixed">Mix (easy, medium and hard)</option>
                  <option value="Easy">Easy</option>
                  <option value="Medium">Medium</option>
                  <option value="Hard">Hard</option>
                </select>
              </label>
            </div>
            <label className="form-label">Notes for the AI <span className="assessment-optional">(optional)</span>
              <textarea rows="2" maxLength={500} value={notes} placeholder="e.g. Focus on the light-dependent reactions" onChange={(event) => setNotes(event.target.value)} />
              {fieldErrors.notes && <span className="form-error" role="alert">{fieldErrors.notes}</span>}
            </label>
            {error && !Object.keys(fieldErrors).length && <p className="inline-message error-message" role="alert">{error}</p>}
            <div className="modal-actions">
              <button type="button" className="button button-secondary" onClick={onClose}>Cancel</button>
              <button type="submit" className="button button-primary" disabled={busy || reading}>{!busy ? 'Generate drafts' : progress && progress.total > BATCH ? `Generating… ${progress.done} of ${progress.total}` : 'Generating… this can take a minute'}</button>
            </div>
          </form>
        ) : (
          <div className="ai-drafts">
            <p className="subheading">Review each draft. Only the ones you tick are added to your question bank.</p>
            {notice && <p className="inline-message" role="status">{notice}</p>}
            <ol>
              {drafts.map((draft, index) => (
                <li key={`${draft.prompt}-${index}`}>
                  <label className="ai-draft">
                    <input
                      type="checkbox"
                      checked={chosen.includes(index)}
                      onChange={() => setChosen((current) => current.includes(index) ? current.filter((i) => i !== index) : [...current, index])}
                    />
                    <span>
                      <small>{TYPE_LABELS[draft.type]} · {draft.difficulty} · {draft.points} pts</small>
                      <strong>{draft.prompt}</strong>
                      {draft.figure && figureById.has(draft.figure) && (
                        <img className="ai-draft-figure" src={figureById.get(draft.figure).dataUrl} alt={`Diagram from ${figureById.get(draft.figure).label}`} />
                      )}
                      {draft.options?.length > 0 && draft.type !== 'true_false' && <em>Options: {draft.options.join(' · ')}</em>}
                      <em>Answer: {answerKey(draft)}</em>
                    </span>
                  </label>
                </li>
              ))}
            </ol>
            {error && <p className="inline-message error-message" role="alert">{error}</p>}
            <div className="modal-actions">
              <button type="button" className="button button-secondary" onClick={() => { setDrafts([]); setChosen([]) }} disabled={busy}>Start over</button>
              <button type="button" className="button button-primary" onClick={addToBank} disabled={busy || chosen.length === 0}>
                {busy ? 'Adding…' : `Add ${chosen.length} to question bank`}
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
