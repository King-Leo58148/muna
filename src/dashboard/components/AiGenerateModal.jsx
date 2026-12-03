import { useState } from 'react'
import apiRequest, { requestCsrfToken } from '../services/adminApi'
import { ACCEPTED_FILE_TYPES, extractTextFromFile } from '../../lib/extractText'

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
      const { text, truncated } = await extractTextFromFile(file)
      setSource({ name: file.name, text, truncated })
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
    if (!Number.isInteger(number) || number < 1 || number > 20) errors.count = 'Choose between 1 and 20 questions.'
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
    try {
      const { csrfToken } = await requestCsrfToken()
      const result = await apiRequest('/questions/generate', {
        method: 'POST',
        csrfToken,
        body: {
          topic: topic.trim(), count: Number(count), types, difficulty,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          ...(mode === 'file' && source ? { source: source.text } : {}),
        },
      })
      setDrafts(result.questions)
      setChosen(result.questions.map((_, index) => index))
      if (result.rejected) setNotice(`${result.rejected} draft${result.rejected === 1 ? ' was' : 's were'} dropped because ${result.rejected === 1 ? 'it' : 'they'} failed validation.`)
    } catch (requestError) {
      setError(requestError.message)
      if (requestError.field) setFieldErrors({ [requestError.field]: requestError.message })
    } finally {
      setBusy(false)
    }
  }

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
      const result = await apiRequest('/questions/import', { method: 'POST', csrfToken, body: { questions: selected } })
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
                      : 'PDF, Word (.docx), PowerPoint (.pptx) or text. The AI writes questions only from this material. The file stays on your computer; only its text is sent.'}
                </small>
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
                <input type="number" min="1" max="20" value={count} aria-invalid={fieldErrors.count ? 'true' : undefined} onChange={(event) => { setCount(event.target.value); setFieldErrors({}) }} />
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
              <button type="submit" className="button button-primary" disabled={busy || reading}>{busy ? 'Generating… this can take a minute' : 'Generate drafts'}</button>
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
