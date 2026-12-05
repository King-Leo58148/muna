import { useState } from 'react'
import Icon from '../DashboardIcon'

const TOUR_STEPS = [
  {
    kicker: '01 · Workspaces & Roles',
    title: 'Isolated organisation workspaces',
    summary: 'Everything in Muna lives inside your organisation workspace. Questions, mentees, submissions, and recordings stay strictly isolated from other organisations.',
    bullets: [
      'Use the workspace switcher in the sidebar to move between organisations or create a new one.',
      'Invite team members as Admin or Mentor, and learners as Mentee via Invitations.',
      'Manage active roles or suspend access anytime from Members.',
    ],
    actionLabel: 'Open Invitations',
    view: 'Invitations',
  },
  {
    kicker: '02 · Question Studio & AI Drafting',
    title: 'Rich question types in one bank',
    summary: 'Build reusable questions tagged by topic and difficulty. Muna supports auto-graded and human-reviewed formats side by side.',
    bullets: [
      'Choose MCQ, Multi-select (partial credit), True/False, Short answer, Theory (with rubric criteria), or Freehand Drawing.',
      'Upload questions in bulk using the JSON template from Question bank.',
      'If enabled on your server, draft questions with AI from a topic and difficulty — without ever sharing learner data.',
    ],
    actionLabel: 'Open Question bank',
    view: 'Question bank',
  },
  {
    kicker: '03 · Assessments & Exam Security',
    title: 'Clear, server-enforced exam rules',
    summary: 'When assembling an assessment, pick questions, assign mentees, and tune rules to match the stakes of the exam.',
    bullets: [
      'Set attempt limits (1–3), server timers, availability windows, shuffling, and free or sequential navigation.',
      'Choose Standard Web mode, Strict Web lockdown (fullscreen, strike limit, optional start/exit passwords), or Safe Exam Browser (SEB).',
      'Optionally require webcam proctoring (local face-presence checks) or chunked video recording for mentor review.',
    ],
    actionLabel: 'Open Assessments',
    view: 'Assessments',
  },
  {
    kicker: '04 · Fair Human Review & Reports',
    title: 'Signals for review, never silent verdicts',
    summary: 'Muna records focus-loss, paste, duplicate tabs, and camera signals with timestamps so mentors have full context before deciding.',
    bullets: [
      'Grade theory and vector drawing responses in Answer review with custom rubric feedback.',
      'Inspect timelines and optional exam recordings in Integrity flags and log your review decision.',
      'Track cohort scores, grant auditable extra attempts, and export formula-safe CSVs in Reports and Mentees.',
    ],
    actionLabel: 'Open Answer review',
    view: 'Answer review',
  },
]

export default function WorkspaceTourModal({ onClose, onNavigate }) {
  const [stepIndex, setStepIndex] = useState(0)
  const step = TOUR_STEPS[stepIndex]
  const isFirst = stepIndex === 0
  const isLast = stepIndex === TOUR_STEPS.length - 1

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <section className="modal-card tour-modal" role="dialog" aria-modal="true" aria-labelledby="workspace-tour-title">
        <div className="modal-heading">
          <div>
            <p className="eyebrow">{step.kicker}</p>
            <h2 id="workspace-tour-title">{step.title}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close workspace tour">
            <Icon name="close" />
          </button>
        </div>

        <p className="tour-summary">{step.summary}</p>

        <ul className="tour-bullets">
          {step.bullets.map((bullet) => (
            <li key={bullet}>{bullet}</li>
          ))}
        </ul>

        <div className="tour-dots" role="tablist" aria-label="Tour steps">
          {TOUR_STEPS.map((entry, index) => (
            <button
              key={entry.kicker}
              type="button"
              role="tab"
              aria-selected={index === stepIndex}
              aria-label={`Step ${index + 1}: ${entry.title}`}
              className={`tour-dot${index === stepIndex ? ' active' : ''}`}
              onClick={() => setStepIndex(index)}
            />
          ))}
        </div>

        <div className="tour-actions">
          <button
            type="button"
            className="button button-secondary"
            onClick={() => { onNavigate(step.view); onClose() }}
          >
            {step.actionLabel}
          </button>

          <div className="tour-nav-buttons">
            <button
              type="button"
              className="button button-secondary"
              disabled={isFirst}
              onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
            >
              Previous
            </button>
            {isLast ? (
              <button type="button" className="button button-primary" onClick={onClose}>
                Finish tour
              </button>
            ) : (
              <button
                type="button"
                className="button button-primary"
                onClick={() => setStepIndex((i) => Math.min(TOUR_STEPS.length - 1, i + 1))}
              >
                Next step
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  )
}
