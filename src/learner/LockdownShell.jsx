import { useState } from 'react'
import { formatRemaining } from './learnerUtils'

const FACE_COPY = {
  ok: 'Face visible',
  missing: 'Face not visible — stay in front of the camera',
  multiple: 'More than one person visible',
  covered: 'Camera covered or too dark',
  unavailable: 'Camera on (face check unavailable in this browser)',
  unknown: 'Checking camera…',
}

function ExitDialog({ onCancel, onConfirm }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function handleSubmit(event) {
    event.preventDefault()
    if (!password.trim()) {
      setError('Enter the exit password from your mentor.')
      return
    }
    setBusy(true)
    setError('')
    const failure = await onConfirm(password.trim())
    setBusy(false)
    if (failure) setError(failure)
  }

  return (
    <div className="lockdown-dialog-backdrop" role="presentation">
      <form className="lockdown-dialog" role="dialog" aria-modal="true" aria-labelledby="exit-title" onSubmit={handleSubmit} noValidate>
        <h2 id="exit-title">Leave the exam?</h2>
        <p>Your saved answers will be submitted and this attempt will end. Your mentor will see that you left early.</p>
        <label className="form-label" htmlFor="exit-password">Exit password</label>
        <input
          id="exit-password"
          className="form-input"
          type="password"
          autoComplete="off"
          autoFocus
          value={password}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={error ? 'exit-error' : undefined}
          onChange={(event) => { setPassword(event.target.value); setError('') }}
        />
        {error && <p className="form-error" id="exit-error" role="alert">{error}</p>}
        <div className="lockdown-dialog-actions">
          <button type="button" className="button button-secondary" onClick={onCancel} disabled={busy}>Keep going</button>
          <button type="submit" className="button button-danger" disabled={busy}>{busy ? 'Checking…' : 'Submit and leave'}</button>
        </div>
      </form>
    </div>
  )
}

/**
 * Locked-down exam frame. When `locked`, it covers the entire interface; the only ways out are
 * Submit, the password-protected Exit, the timer running out, or reaching the strike limit.
 */
export default function LockdownShell({
  locked,
  title,
  remainingMs,
  violations,
  maxViolations,
  strikeNotice,
  online,
  pendingSync,
  showCamera,
  cameraState,
  faceState,
  videoRef,
  onEnableCamera,
  fullscreenSupported,
  isFullscreen,
  onRequestFullscreen,
  hasExitPassword,
  onExit,
  children,
}) {
  const [exitOpen, setExitOpen] = useState(false)
  if (!locked) return children

  const lowTime = remainingMs !== null && remainingMs <= 60_000
  return (
    <div className="exam-lockdown" role="dialog" aria-modal="true" aria-label={`${title} — exam in progress`}>
      <header className="lockdown-bar">
        <div className="lockdown-title">
          <span className="lockdown-badge">Exam mode</span>
          <strong>{title}</strong>
        </div>
        <div className={`lockdown-timer${lowTime ? ' lockdown-timer-low' : ''}`} aria-live={lowTime ? 'assertive' : 'off'}>
          {remainingMs !== null ? formatRemaining(remainingMs) : 'Untimed'}
        </div>
        <div className="lockdown-status">
          <span className="lockdown-strikes" aria-label={`${violations} of ${maxViolations} strikes`}>
            {Array.from({ length: maxViolations }, (_, index) => (
              <i key={index} className={index < violations ? 'strike-used' : ''} aria-hidden="true" />
            ))}
            <span>{violations}/{maxViolations} strikes</span>
          </span>
          <span className={`lockdown-connection${online ? '' : ' lockdown-offline'}`} role="status">
            {online ? (pendingSync ? 'Syncing…' : 'Online · saved') : 'Offline · answers saved on this device'}
          </span>
          {hasExitPassword && (
            <button type="button" className="button button-secondary lockdown-exit" onClick={() => setExitOpen(true)}>
              Exit exam
            </button>
          )}
        </div>
      </header>

      {strikeNotice && (
        <div className="lockdown-strike-notice" role="alert">{strikeNotice}</div>
      )}

      <div className="lockdown-body">
        <div className="lockdown-content">{children}</div>
        {showCamera && (
          <aside className={`lockdown-camera lockdown-camera-${faceState}`} aria-label="Camera">
            <video ref={videoRef} muted playsInline autoPlay />
            <p role="status">{cameraState === 'live' ? FACE_COPY[faceState] : 'Camera is off — turn it back on to continue'}</p>
            {cameraState !== 'live' && cameraState !== 'requesting' && (
              <button type="button" className="button button-secondary" onClick={onEnableCamera}>Turn camera on</button>
            )}
          </aside>
        )}
      </div>

      {fullscreenSupported && !isFullscreen && (
        <div className="lockdown-blocker" role="alertdialog" aria-modal="true" aria-labelledby="fs-title">
          <div className="lockdown-dialog">
            <h2 id="fs-title">Return to full screen</h2>
            <p>This exam must stay in full screen. Leaving it counts as a strike; at {maxViolations} strikes your answers are submitted automatically.</p>
            <button type="button" className="button button-primary" onClick={onRequestFullscreen}>Return to full screen</button>
          </div>
        </div>
      )}

      {exitOpen && <ExitDialog onCancel={() => setExitOpen(false)} onConfirm={onExit} />}
    </div>
  )
}
