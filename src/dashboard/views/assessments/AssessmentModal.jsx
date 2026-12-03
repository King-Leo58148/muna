import { useState } from 'react'
import { QUESTION_TYPE_LABELS } from '../../questionTypes'

/** Modal dialog for creating or editing a draft assessment and its delivery rules. */
export default function AssessmentModal({
  editing,
  form,
  setForm,
  formError,
  questions,
  mentees,
  onToggleSelection,
  onSubmit,
  onClose,
  onWriteQuestion,
  onGenerateQuestions,
}) {
  const [showAllQuestions, setShowAllQuestions] = useState(false)
  const course = (form.course || '').trim().toLowerCase()
  const courses = [...new Set(questions.flatMap((q) => q.tags || []).filter(Boolean))].sort()
  const inCourse = (q) => !course || (q.tags || []).some((tag) => tag.toLowerCase() === course)
  const visibleQuestions = questions.filter((q) => showAllQuestions || inCourse(q) || form.questionIds.includes(q.id))
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section className="modal-card assessment-modal" role="dialog" aria-modal="true" aria-labelledby="create-assessment-title">
        <div className="modal-heading">
          <div><p className="eyebrow">ASSESSMENT BUILDER</p><h2 id="create-assessment-title">{editing ? 'Edit draft' : 'Create assessment'}</h2></div>
          <button className="icon-button" onClick={onClose} aria-label="Close">×</button>
        </div>
        <form onSubmit={onSubmit}>
          <div className="assessment-rules-grid">
            <label className="form-label">Assessment title<input autoFocus maxLength="120" required value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} placeholder="e.g. Mid-semester exam" /></label>
            <label className="form-label">Course <span className="assessment-optional">(groups its questions)</span>
              <input list="assessment-course-list" maxLength="80" value={form.course || ''} onChange={(event) => setForm({ ...form, course: event.target.value })} placeholder="e.g. EE 201 Circuits" />
              <datalist id="assessment-course-list">{courses.map((name) => <option key={name} value={name} />)}</datalist>
            </label>
          </div>
          <label className="form-label">Instructions <span className="assessment-optional">(optional)</span><textarea rows="2" maxLength="1000" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder="Tell mentees what to expect..." /></label>

          <div className="assessment-rules-grid">
            <label className="form-label">Maximum attempts per mentee
              <select value={form.maxAttempts} onChange={(event) => setForm({ ...form, maxAttempts: event.target.value })}>
                <option value="3">3 attempts — default</option>
                <option value="2">2 attempts</option>
                <option value="1">1 attempt</option>
              </select>
            </label>
            <label className="form-label">Time limit (minutes) <span className="assessment-optional">(blank = untimed)</span>
              <input
                type="number"
                min="1"
                max="300"
                placeholder="e.g. 30"
                value={form.timeLimitMinutes}
                onChange={(event) => setForm({ ...form, timeLimitMinutes: event.target.value })}
              />
            </label>
            <label className="form-label">Start time <span className="assessment-optional">(exam opens)</span>
              <input type="datetime-local" value={form.availableFrom} onChange={(event) => setForm({ ...form, availableFrom: event.target.value })} />
            </label>
            <label className="form-label">End time <span className="assessment-optional">(exam closes)</span>
              <input type="datetime-local" value={form.availableUntil} onChange={(event) => setForm({ ...form, availableUntil: event.target.value })} />
            </label>
            <label className="form-label">Navigation policy
              <select value={form.navigationMode} onChange={(event) => setForm({ ...form, navigationMode: event.target.value })}>
                <option value="free">Free navigation</option>
                <option value="sequential">Sequential (in order)</option>
              </select>
            </label>
            <label className="form-label">When mentees see their marks
              <select value={form.feedbackPolicy} onChange={(event) => setForm({ ...form, feedbackPolicy: event.target.value })}>
                <option value="immediate">Right after they submit</option>
                <option value="after_deadline">After the end time</option>
                <option value="manual">Only when I release them</option>
              </select>
            </label>
            <label className="form-label">Security profile
              <select value={form.securityMode} onChange={(event) => setForm({ ...form, securityMode: event.target.value })}>
                <option value="standard">Standard web mode (log focus events)</option>
                <option value="strict_web">Strict web mode (locked screen, strikes, auto-submit)</option>
                <option value="seb">Safe Exam Browser (SEB required)</option>
              </select>
            </label>
            {form.securityMode === 'seb' && (
              <label className="form-label">
                Browser Exam Key <span className="assessment-optional">(optional 64-hex SHA-256)</span>
                <input
                  maxLength="64"
                  placeholder="Auto-generates Config Key on publish if blank"
                  value={form.sebBrowserExamKey}
                  onChange={(event) => setForm({ ...form, sebBrowserExamKey: event.target.value })}
                />
              </label>
            )}
          </div>

          <div className="assessment-toggles">
            <label className="checkbox-inline">
              <input type="checkbox" checked={form.shuffleQuestions} onChange={(event) => setForm({ ...form, shuffleQuestions: event.target.checked })} />
              <span>Shuffle question order per attempt</span>
            </label>
            <label className="checkbox-inline">
              <input type="checkbox" checked={form.shuffleOptions} onChange={(event) => setForm({ ...form, shuffleOptions: event.target.checked })} />
              <span>Shuffle MCQ option order per attempt</span>
            </label>
            <label className="checkbox-inline">
              <input type="checkbox" checked={form.requireFullscreen} onChange={(event) => setForm({ ...form, requireFullscreen: event.target.checked })} />
              <span>Prompt for full-screen mode on start</span>
            </label>
          </div>
          <fieldset className="assessment-proctoring">
            <legend>Exam lockdown &amp; proctoring</legend>
            <div className="assessment-toggles">
              <label className="checkbox-inline">
                <input type="checkbox" checked={form.requireCamera || form.recordCamera} onChange={(event) => setForm({ ...form, requireCamera: event.target.checked, recordCamera: event.target.checked && form.recordCamera })} />
                <span>Require the camera for the whole exam (leaving the frame is a strike)</span>
              </label>
              <label className="checkbox-inline">
                <input type="checkbox" checked={form.recordCamera} onChange={(event) => setForm({ ...form, recordCamera: event.target.checked, requireCamera: event.target.checked || form.requireCamera })} />
                <span>Record the camera and save it for mentor review</span>
              </label>
            </div>
            <div className="assessment-settings-grid">
              <label className="form-label">Strike limit before auto-submit
                <input type="number" min="1" max="10" step="1" value={form.maxViolations} onChange={(event) => setForm({ ...form, maxViolations: event.target.value })} />
              </label>
              <label className="form-label">Start password {form.hasStartPassword && <span className="assessment-optional">(set — type to replace)</span>}
                <input type="text" autoComplete="off" maxLength="64" placeholder={form.hasStartPassword ? '••••••' : 'Optional, 4–64 characters'} value={form.startPassword} onChange={(event) => setForm({ ...form, startPassword: event.target.value })} />
              </label>
              {form.hasStartPassword && (
                <label className="checkbox-inline">
                  <input type="checkbox" checked={form.clearStartPassword} onChange={(event) => setForm({ ...form, clearStartPassword: event.target.checked })} />
                  <span>Remove the start password</span>
                </label>
              )}
              <label className="form-label">Exit password {form.hasExitPassword && <span className="assessment-optional">(set — type to replace)</span>}
                <input type="text" autoComplete="off" maxLength="64" placeholder={form.hasExitPassword ? '••••••' : 'Optional, lets a mentee leave early'} value={form.exitPassword} onChange={(event) => setForm({ ...form, exitPassword: event.target.value })} />
              </label>
              {form.hasExitPassword && (
                <label className="checkbox-inline">
                  <input type="checkbox" checked={form.clearExitPassword} onChange={(event) => setForm({ ...form, clearExitPassword: event.target.checked })} />
                  <span>Remove the exit password</span>
                </label>
              )}
            </div>
          </fieldset>
          <p className="assessment-choice-empty">Strict web mode and camera-required exams lock the screen. Leaving the page, full screen or the camera view is a strike, and reaching the limit auto-submits. Browser controls can&apos;t stop a second device or a phone camera; recordings and the event log help mentors spot that.</p>

          <fieldset className="assessment-choice-group">
            <legend>Questions <span>{form.questionIds.length} selected</span></legend>
            <div className="assessment-question-tools">
              <button type="button" className="button button-secondary button-sm" onClick={onWriteQuestion}>+ Write a question</button>
              <button type="button" className="button button-secondary button-sm" onClick={onGenerateQuestions}>✦ Generate with AI</button>
              {course && <label className="checkbox-inline"><input type="checkbox" checked={showAllQuestions} onChange={(event) => setShowAllQuestions(event.target.checked)} /><span>Show questions from other courses</span></label>}
            </div>
            <p className="assessment-choice-empty">New questions are tagged with this course and added here. You can save the assessment with no questions, notify mentees of the date, and add questions later. Publishing needs at least one.</p>
            {visibleQuestions.length ? visibleQuestions.map((question) => (
              <label className={`assessment-choice ${form.questionIds.includes(question.id) ? 'assessment-choice-selected' : ''}`} key={question.id}>
                <input type="checkbox" checked={form.questionIds.includes(question.id)} onChange={() => onToggleSelection('questionIds', question.id)} />
                <span><strong>{question.prompt}</strong><small>{question.id} · {QUESTION_TYPE_LABELS[question.type || 'mcq']} · {question.points ?? 1} pts</small></span>
              </label>
            )) : <p className="assessment-choice-empty">{course ? 'No questions for this course yet. Write or generate some above.' : 'No questions yet. Write or generate some above.'}</p>}
          </fieldset>
          <fieldset className="assessment-choice-group">
            <legend>Assign to mentees <span>{form.assignAll ? 'Everyone' : `${form.menteeIds.length} selected`}</span></legend>
            <label className={`assessment-choice ${form.assignAll ? 'assessment-choice-selected' : ''}`}>
              <input type="checkbox" checked={Boolean(form.assignAll)} onChange={(event) => setForm({ ...form, assignAll: event.target.checked })} />
              <span><strong>All mentees</strong><small>Everyone in this workspace, including mentees who join later with your invite code.</small></span>
            </label>
            {!form.assignAll && mentees.map((mentee) => (
              <label className={`assessment-choice ${form.menteeIds.includes(mentee.id) ? 'assessment-choice-selected' : ''}`} key={mentee.id}>
                <input type="checkbox" checked={form.menteeIds.includes(mentee.id)} onChange={() => onToggleSelection('menteeIds', mentee.id)} />
                <span><strong>{mentee.name}</strong><small>{mentee.id} · {mentee.email}</small></span>
              </label>
            ))}
          </fieldset>
          <p className="assessment-draft-note">This saves a draft. Use “Notify mentees” to tell them the date before it is ready, then publish once it has questions.</p>
          {formError && <p className="inline-message error-message" role="alert">{formError}</p>}
          <div className="modal-actions"><button type="button" className="button button-secondary" onClick={onClose}>Cancel</button><button type="submit" className="button button-primary">{editing ? 'Save draft' : 'Create draft'}</button></div>
        </form>
      </section>
    </div>
  )
}
