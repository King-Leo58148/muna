import { formatDateTime } from '../dashboard/format'
import { FEEDBACK_POLICY_COPY } from './learnerUtils'
import ResultReview from './ResultReview'

const CAMERA_COPY = {
  off: 'Camera is off',
  requesting: 'Waiting for camera permission…',
  live: 'Camera is on',
  denied: 'Camera access was blocked. Allow it in your browser settings (the camera icon in the address bar), then try again.',
  error: 'No working camera was found. Connect a camera and try again.',
}

export default function LearnerBriefing({
  selected,
  menteeId,
  sebStatus,
  fullscreenSupported,
  result,
  starting,
  canAttempt = true,
  startPassword = '',
  startPasswordError = '',
  onStartPasswordChange,
  cameraState = 'off',
  onEnableCamera,
  cameraPreviewRef,
  onStart,
}) {
  const attemptsLeft = selected.attemptCount < selected.maxAttempts
  const cameraReady = !selected.requireCamera || cameraState === 'live'
  const blockedReason = !canAttempt
    ? 'Only the assigned mentee can start this assessment.'
    : selected.upcoming
      ? `Your mentor has scheduled this assessment${selected.availableFrom ? ` for ${formatDateTime(selected.availableFrom)}` : ''}. It opens here once it is ready, and you will get a reminder.`
      : selected.availabilityState === 'upcoming'
      ? 'This assessment has not opened yet.'
      : selected.availabilityState === 'closed'
        ? 'This assessment has closed.'
        : !attemptsLeft
          ? 'You have used all your attempts.'
          : ''
  return (
    <div className="learner-briefing">
      {selected.course && <p className="eyebrow">{selected.course}</p>}
      <h2 className="learner-exam-title">{selected.title}</h2>
      {selected.upcoming && <p className="learner-id-badge">Upcoming</p>}
      {selected.description && <p className="assessment-description">{selected.description}</p>}
      <dl className="briefing-grid">
        <div><dt>Questions</dt><dd>{selected.upcoming ? 'Being prepared' : (selected.questionCount ?? selected.questions.length)}</dd></div>
        <div><dt>Time limit</dt><dd>{selected.timeLimitMinutes ? `${selected.timeLimitMinutes} minutes` : 'Untimed'}</dd></div>
        <div>
          <dt>Attempts</dt>
          <dd>
            {selected.attemptCount} of {selected.maxAttempts} used
            {selected.extraAttempts > 0 ? ` (includes +${selected.extraAttempts} granted)` : ''}
          </dd>
        </div>
        <div><dt>Navigation</dt><dd>{selected.navigationMode === 'sequential' ? 'Sequential (one by one)' : 'Free navigation'}</dd></div>
        <div><dt>Availability</dt><dd>
          {selected.availabilityState === 'upcoming' && selected.availableFrom && `Opens ${formatDateTime(selected.availableFrom)}`}
          {selected.upcoming && !selected.availableFrom && 'Date to be confirmed'}
          {selected.availabilityState === 'closed' && `Closed ${formatDateTime(selected.availableUntil)}`}
          {selected.availabilityState === 'open' && (selected.availableUntil ? `Open until ${formatDateTime(selected.availableUntil)}` : 'Open')}
        </dd></div>
        <div><dt>Feedback</dt><dd>{(selected.resultsVisible && selected.feedbackPolicy !== 'immediate') ? 'Results released. Your score is shown below.' : (FEEDBACK_POLICY_COPY[selected.feedbackPolicy] || FEEDBACK_POLICY_COPY.immediate)}</dd></div>
        <div><dt>Security mode</dt><dd>
          {selected.securityMode === 'seb'
            ? 'Safe Exam Browser (SEB required)'
            : selected.lockdown
              ? `Locked exam · ${selected.maxViolations} strikes and it auto-submits`
              : 'Standard web mode'}
        </dd></div>
        {selected.requireCamera && (
          <div><dt>Camera</dt><dd>{selected.recordCamera ? 'Required and recorded for your mentor' : 'Required throughout'}</dd></div>
        )}
        <div><dt>Readiness</dt><dd>
          {selected.securityMode === 'seb'
            ? (sebStatus?.sebVerified
              ? 'SEB session verified — ready to start'
              : 'SEB required — launch using the downloaded .seb file')
            : (fullscreenSupported ? 'Browser ready (full-screen supported)' : 'Browser ready (full-screen unavailable)')}
        </dd></div>
      </dl>

      <p className="assessment-draft-note">
        Starting an assessment consumes <strong>1 attempt</strong>. Your answers autosave as you work, and refreshing resumes an active attempt.{' '}
        {selected.securityMode === 'seb'
          ? 'Open the .seb configuration file in Safe Exam Browser to start. Contact your mentor if you need an accessibility accommodation or fallback.'
          : selected.lockdown
            ? `Once you start, the exam fills your screen. Leaving the page or full screen${selected.requireCamera ? ', moving out of the camera view, or turning the camera off' : ''} gives you a strike; at ${selected.maxViolations} strikes your saved answers are submitted automatically. Copy, paste and right-click are disabled. If your internet drops, keep working — answers save on this device and sync when you reconnect.`
            : 'Tab switches, paste actions and use of the attempt from another tab or device are logged with server timestamps for mentor review.'}
        {selected.navigationMode === 'sequential' && ' Questions appear one at a time and each answer locks when you continue.'}
      </p>

      {selected.securityMode === 'seb' && selected.sebConfigReady && (
        <p style={{ margin: '0 0 12px' }}>
          <a
            className="button button-secondary"
            href={`/api/learner/assessments/${encodeURIComponent(selected.id)}/seb-config?menteeId=${encodeURIComponent(menteeId.trim())}`}
          >
            Download .seb configuration file
          </a>
        </p>
      )}

      {result && (
        <div className={`learner-receipt ${result.status === 'terminated_focus_lost' ? 'learner-terminated' : ''}`} role="status">
          <strong>
            {result.status === 'terminated_focus_lost'
              ? (result.terminationReason === 'violation_limit' ? 'Exam auto-submitted — strike limit reached' : 'Attempt terminated — focus lost')
              : 'Attempt submitted'}
          </strong>
          <span>Submitted: {formatDateTime(result.submittedAt)} · Attempt {result.attemptCount} of {result.maxAttempts}</span>
          {result.status === 'terminated_focus_lost' && (
            <span>Your last saved answers were submitted and the reason was logged for mentor review.</span>
          )}
          {result.terminationReason === 'proctor_exit' && (
            <span>You left the exam with the exit password; your saved answers were submitted.</span>
          )}
          {result.status === 'expired' && <span>Time ran out, so your saved answers were submitted automatically.</span>}
          <span>
            {result.resultsVisible
              ? `Score: ${result.score}${result.needsManualGrading ? ' (pending mentor review for manual items)' : ''}`
              : 'Results will be shown once released under the assessment feedback policy.'}
          </span>
        </div>
      )}
      {result && <ResultReview review={result.review} />}

      {!result && selected.latestSubmission && (
        <div className={`learner-receipt ${selected.latestSubmission.status === 'terminated_focus_lost' ? 'learner-terminated' : ''}`}>
          <strong>
            {selected.latestSubmission.status === 'terminated_focus_lost'
              ? 'Latest submission (terminated — focus lost)'
              : `Latest submission (${selected.latestSubmission.status})`}
          </strong>
          <span>Submitted: {formatDateTime(selected.latestSubmission.submittedAt)}</span>
          <span>
            {selected.latestSubmission.resultsVisible
              ? `Score: ${selected.latestSubmission.score}`
              : 'Results hidden until released by your mentor.'}
          </span>
        </div>
      )}
      {!result && <ResultReview review={selected.latestSubmission?.review} />}

      {canAttempt && attemptsLeft && selected.availabilityState === 'open' && selected.requireCamera && (
        <div className="briefing-camera">
          <video ref={cameraPreviewRef} muted playsInline autoPlay hidden={cameraState !== 'live'} />
          <div>
            <p className={cameraState === 'denied' || cameraState === 'error' ? 'form-error' : 'form-hint'} role="status">{CAMERA_COPY[cameraState]}</p>
            {cameraState !== 'live' && (
              <button type="button" className="button button-secondary" onClick={onEnableCamera} disabled={cameraState === 'requesting'}>
                Turn on camera
              </button>
            )}
          </div>
        </div>
      )}

      {canAttempt && attemptsLeft && selected.availabilityState === 'open' && selected.requiresStartPassword && (
        <div className={`form-field${startPasswordError ? ' form-field-invalid' : ''}`}>
          <label className="form-label" htmlFor="start-password">Start password</label>
          <input
            id="start-password"
            className="form-input"
            type="password"
            autoComplete="off"
            value={startPassword}
            aria-invalid={startPasswordError ? 'true' : undefined}
            aria-describedby={startPasswordError ? 'start-password-error' : 'start-password-hint'}
            onChange={(event) => onStartPasswordChange?.(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') onStart() }}
          />
          {startPasswordError
            ? <p className="form-error" id="start-password-error" role="alert">{startPasswordError}</p>
            : <p className="form-hint" id="start-password-hint">Your mentor gives you this password when the exam begins.</p>}
        </div>
      )}

      {blockedReason && <p className="form-hint" role="note">{blockedReason}</p>}

      <button
        type="button"
        className="button button-primary"
        disabled={starting || Boolean(blockedReason) || !cameraReady}
        onClick={onStart}
      >
        {starting ? 'Starting attempt…' : selected.lockdown ? 'Start locked exam (uses 1 attempt)' : 'Start attempt (uses 1 attempt)'}
      </button>
    </div>
  )
}
