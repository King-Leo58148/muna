import DrawingCanvas from '../components/DrawingCanvas'
import { QUESTION_TYPE_LABELS } from '../dashboard/questionTypes'
import { formatRemaining, isQuestionAnswered } from './learnerUtils'

export default function LearnerRunner({
  selected,
  activeQuestions,
  totalQuestions,
  lockdown,
  advancing,
  displayedQuestions,
  currentIndex,
  answers,
  setAnswers,
  saveState,
  lastSavedAt,
  remainingMs,
  fullscreenSupported,
  isFullscreen,
  submitting,
  onSaveNow,
  onRequestFullscreen,
  onToggleMultiSelect,
  onAdvance,
  onSubmit,
}) {
  const sequential = selected.navigationMode === 'sequential'
  const onLastQuestion = currentIndex >= totalQuestions - 1
  return (
    <form
      className={`learner-runner ${lockdown ? 'learner-runner-lockdown' : ''}`}
      onSubmit={(event) => {
        event.preventDefault()
        if (sequential && !onLastQuestion) onAdvance()
        else onSubmit()
      }}
    >
      <div className="runner-status-bar">
        <div className="runner-timer" aria-live="polite">
          {remainingMs !== null
            ? <>Time remaining: <strong>{formatRemaining(remainingMs)}</strong></>
            : <span>Untimed attempt</span>}
        </div>
        <div className="runner-save-status" role="status">
          {saveState === 'saving' && 'Saving…'}
          {saveState === 'saved' && `Saved ${lastSavedAt ? new Date(lastSavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}`}
          {saveState === 'error' && 'Save pending — check connection'}
          {saveState === 'idle' && 'Autosave ready'}
          <button type="button" className="small-button" onClick={onSaveNow}>
            Save now
          </button>
        </div>
      </div>

      {(selected.requireFullscreen || selected.securityMode === 'strict_web') && fullscreenSupported && !isFullscreen && (
        <div className="runner-fullscreen-banner" role="note">
          <span>Full-screen mode is recommended for this assessment.</span>
          <button type="button" className="small-button" onClick={onRequestFullscreen}>Enter full-screen</button>
        </div>
      )}

      {selected.navigationMode === 'free' && activeQuestions.length > 1 && (
        <div className="runner-navigator" aria-label="Question navigator">
          {activeQuestions.map((q, idx) => {
            const answered = isQuestionAnswered(q, answers[q.id])
            return (
              <a
                key={q.id}
                href={`#question-${q.id}`}
                className={`nav-pill ${answered ? 'nav-pill-answered' : ''}`}
              >
                Q{idx + 1}
              </a>
            )
          })}
        </div>
      )}

      {lockdown && (
        <p className="runner-integrity-note" role="note">
          Copy, paste and right-click are disabled for this assessment. Attempts are logged for your mentor.
        </p>
      )}

      {sequential && (
        <p className="learner-attempts">
          Question {currentIndex + 1} of {totalQuestions} · answers lock when you move to the next question
        </p>
      )}

      {displayedQuestions.map(({ question, index }) => {
        const type = question.type || 'mcq'
        return (
          <fieldset className="learner-question" id={`question-${question.id}`} key={question.id}>
            <legend>
              {index + 1}. {question.prompt}
              <span className="learner-question-meta">
                {QUESTION_TYPE_LABELS[type] || type} · {question.points ?? 1} pts
                {type === 'multi_select' && question.partialCredit ? ' · Partial credit' : ''}
              </span>
            </legend>
            {question.instructions && <p className="learner-question-instructions">{question.instructions}</p>}
            {question.imageId && type !== 'drawing' && (
              <a className="learner-question-image" href={`/api/question-images/${question.imageId}`} target="_blank" rel="noreferrer">
                <img src={`/api/question-images/${question.imageId}`} alt="Diagram for this question (opens larger)" />
              </a>
            )}

            {(type === 'mcq' || type === 'true_false') && (question.options || []).map((option) => (
              <label key={option}>
                <input
                  type="radio"
                  name={question.id}
                  checked={answers[question.id] === option}
                  onChange={() => setAnswers((current) => ({ ...current, [question.id]: option }))}
                />
                {option}
              </label>
            ))}

            {type === 'multi_select' && (question.options || []).map((option) => {
              const selectedList = Array.isArray(answers[question.id]) ? answers[question.id] : []
              return (
                <label key={option}>
                  <input
                    type="checkbox"
                    checked={selectedList.includes(option)}
                    onChange={() => onToggleMultiSelect(question.id, option)}
                  />
                  {option}
                </label>
              )
            })}

            {type === 'short_answer' && (
              <input
                type="text"
                className="learner-text-input"
                maxLength={1000}
                placeholder="Type your answer..."
                value={typeof answers[question.id] === 'string' ? answers[question.id] : ''}
                onChange={(event) => setAnswers((current) => ({ ...current, [question.id]: event.target.value }))}
              />
            )}

            {type === 'theory' && (
              <div className="learner-theory-wrap">
                <textarea
                  rows={5}
                  maxLength={20000}
                  placeholder="Write your response..."
                  value={typeof answers[question.id] === 'string' ? answers[question.id] : ''}
                  onChange={(event) => setAnswers((current) => ({ ...current, [question.id]: event.target.value }))}
                />
                <small className="learner-word-count">
                  {(typeof answers[question.id] === 'string' ? answers[question.id] : '').trim()
                    ? answers[question.id].trim().split(/\s+/).length
                    : 0}{' '}
                  words
                </small>
              </div>
            )}

            {type === 'drawing' && (
              <DrawingCanvas
                value={answers[question.id] || { strokes: [], altText: '' }}
                onChange={(nextDrawing) => setAnswers((current) => ({ ...current, [question.id]: nextDrawing }))}
                altTextId={`drawing-alt-${question.id}`}
                backgroundUrl={question.imageId ? `/api/question-images/${question.imageId}` : undefined}
              />
            )}

            {question.rubric?.length > 0 && (
              <div className="learner-rubric">
                <strong>Grading rubric</strong>
                <ul>
                  {question.rubric.map((item, rIndex) => (
                    <li key={rIndex}>
                      <strong>{item.criterion} ({item.points} pts)</strong>
                      {item.description ? ` — ${item.description}` : ''}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </fieldset>
        )
      })}

      <div className="runner-actions">
        {sequential && !onLastQuestion ? (
          <button
            type="button"
            className="button button-primary"
            disabled={advancing}
            onClick={onAdvance}
          >
            {advancing ? 'Saving…' : 'Lock answer & continue'}
          </button>
        ) : (
          <button className="button button-primary" type="submit" disabled={submitting}>
            {submitting ? 'Submitting…' : 'Submit assessment'}
          </button>
        )}
      </div>
    </form>
  )
}
