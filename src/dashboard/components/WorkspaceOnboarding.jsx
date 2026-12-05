import { useState } from 'react'
import Icon from '../DashboardIcon'

function storageKey(orgId) {
  return `muna-onboarding-dismissed:${orgId || 'default'}`
}

function readDismissed(orgId) {
  try {
    return window.localStorage.getItem(storageKey(orgId)) === '1'
  } catch {
    return false
  }
}

function writeDismissed(orgId, dismissed) {
  try {
    if (dismissed) window.localStorage.setItem(storageKey(orgId), '1')
    else window.localStorage.removeItem(storageKey(orgId))
  } catch {
    // Ignore storage unavailability (private mode / blocked site data).
  }
}

export default function WorkspaceOnboarding({ dashboard }) {
  const {
    activeOrg,
    questions = [],
    mentees = [],
    invitations = [],
    assessments = [],
    answers = [],
    navigate,
    openQuestionModal,
    openTour,
  } = dashboard

  const orgId = activeOrg?.id || 'default'
  const [dismissedState, setDismissedState] = useState(() => ({
    orgId,
    dismissed: readDismissed(orgId),
  }))

  const dismissed = dismissedState.orgId === orgId
    ? dismissedState.dismissed
    : readDismissed(orgId)

  const setDismissed = (next) => {
    writeDismissed(orgId, next)
    setDismissedState({ orgId, dismissed: next })
  }

  const steps = [
    {
      id: 'questions',
      num: '01',
      title: 'Build your question bank',
      description: 'Create MCQs, rubric-graded theory, or freehand drawing tasks — or import JSON / draft with AI.',
      done: questions.length > 0,
      primaryLabel: questions.length > 0 ? 'Add another' : 'Create question',
      onPrimary: () => {
        navigate('Question bank')
        openQuestionModal()
      },
      secondaryLabel: 'Open bank',
      onSecondary: () => navigate('Question bank'),
    },
    {
      id: 'mentees',
      num: '02',
      title: 'Add or invite mentees',
      description: 'Add learners to your roster or issue role-scoped invitation links for mentees and fellow mentors.',
      done: mentees.length > 0 || invitations.some((item) => item.status === 'Pending' || item.status === 'Accepted'),
      primaryLabel: 'Add mentees',
      onPrimary: () => navigate('Mentees'),
      secondaryLabel: 'Send invites',
      onSecondary: () => navigate('Invitations'),
    },
    {
      id: 'assessments',
      num: '03',
      title: 'Publish an assessment',
      description: 'Bundle questions, set timers & attempt limits, choose Standard, Strict Web, or SEB mode, and publish.',
      done: assessments.some((item) => item.status === 'Published'),
      primaryLabel: assessments.length > 0 ? 'Manage assessments' : 'Create assessment',
      onPrimary: () => navigate('Assessments'),
    },
    {
      id: 'review',
      num: '04',
      title: 'Review work & integrity',
      description: 'Grade theory and drawing answers, inspect integrity flags & recordings fairly, and export CSV reports.',
      done: answers.length > 0,
      primaryLabel: 'Answer review',
      onPrimary: () => navigate('Answer review'),
      secondaryLabel: 'Integrity flags',
      onSecondary: () => navigate('Integrity flags'),
    },
  ]

  const completedCount = steps.filter((step) => step.done).length
  const progressPct = Math.round((completedCount / steps.length) * 100)

  if (dismissed) {
    return (
      <div className="onboarding-collapsed-bar">
        <span>
          <strong>Workspace setup:</strong> {completedCount} of {steps.length} milestones complete
        </span>
        <div className="onboarding-collapsed-actions">
          <button type="button" className="button button-secondary button-sm" onClick={openTour}>
            Interactive tour
          </button>
          <button type="button" className="text-button" onClick={() => setDismissed(false)}>
            Show checklist
          </button>
        </div>
      </div>
    )
  }

  return (
    <section className="onboarding-card" aria-labelledby="onboarding-title">
      <div className="onboarding-hero">
        <div className="onboarding-hero-copy">
          <span className="onboarding-badge">
            {completedCount === steps.length ? 'Workspace ready' : 'Getting started'}
          </span>
          <h2 id="onboarding-title">
            {completedCount === 0
              ? `Welcome to ${activeOrg?.name || 'your Muna workspace'}`
              : `${activeOrg?.name || 'Workspace'} setup checklist`}
          </h2>
          <p>
            Follow these four steps to go from an empty workspace to live, mentor-reviewed assessments.
          </p>
        </div>

        <div className="onboarding-hero-controls">
          <div className="onboarding-progress" aria-label={`Setup progress: ${completedCount} of ${steps.length} steps complete`}>
            <div className="onboarding-progress-labels">
              <span>{completedCount} of {steps.length} completed</span>
              <strong>{progressPct}%</strong>
            </div>
            <div className="onboarding-progress-track">
              <span className="onboarding-progress-fill" style={{ width: `${progressPct}%` }} />
            </div>
          </div>
          <div className="onboarding-hero-buttons">
            <button type="button" className="onboarding-tour-btn" onClick={openTour}>
              Start quick tour
            </button>
            <button type="button" className="onboarding-dismiss-btn" onClick={() => setDismissed(true)}>
              Hide
            </button>
          </div>
        </div>
      </div>

      <div className="onboarding-steps">
        {steps.map((step) => (
          <article key={step.id} className={`onboarding-step${step.done ? ' is-done' : ''}`}>
            <div className="onboarding-step-top">
              <span className="onboarding-step-num" aria-hidden="true">
                {step.done ? <Icon name="check" size={14} /> : step.num}
              </span>
              <span className={`onboarding-step-state${step.done ? ' done' : ''}`}>
                {step.done ? 'Done' : 'Next step'}
              </span>
            </div>
            <h3>{step.title}</h3>
            <p>{step.description}</p>
            <div className="onboarding-step-actions">
              <button type="button" className="button button-primary button-sm" onClick={step.onPrimary}>
                {step.primaryLabel}
              </button>
              {step.secondaryLabel && (
                <button type="button" className="button button-secondary button-sm" onClick={step.onSecondary}>
                  {step.secondaryLabel}
                </button>
              )}
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}
