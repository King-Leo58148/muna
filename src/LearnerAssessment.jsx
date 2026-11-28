import Brand from './components/ui/Brand'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import LearnerBriefing from './learner/LearnerBriefing'
import LearnerRunner from './learner/LearnerRunner'
import { clearCsrfTokenCache, requestCsrfToken } from './dashboard/services/adminApi'
import './dashboard/Dashboard.css'

/** Policies under which clipboard and context-menu use is blocked rather than only logged. */
const LOCKDOWN_MODES = ['strict_web', 'seb']

/** Send a CSRF-protected learner write, refreshing the token once if the session rotated it. */
async function learnerWrite(path, { method = 'POST', body, keepalive = false } = {}) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { csrfToken } = await requestCsrfToken()
    const response = await fetch(path, {
      method,
      credentials: 'same-origin',
      keepalive,
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
      body: JSON.stringify(body),
    })
    const payload = await response.json().catch(() => ({}))
    if (response.status === 403 && attempt === 0 && /session token/i.test(payload.error || '')) {
      clearCsrfTokenCache()
      continue
    }
    return { response, payload }
  }
  return { response: { ok: false, status: 403 }, payload: { error: 'Your session expired. Refresh the page and try again.' } }
}

export default function LearnerAssessment({ initialMenteeId, initialAssessmentId }) {
  const [menteeId, setMenteeId] = useState(initialMenteeId)
  const [assessments, setAssessments] = useState([])
  const [selectedId, setSelectedId] = useState(initialAssessmentId)
  const [activeAttempt, setActiveAttempt] = useState(null)
  const [activeQuestions, setActiveQuestions] = useState([])
  const [totalQuestions, setTotalQuestions] = useState(0)
  const [advancing, setAdvancing] = useState(false)
  const [currentIndex, setCurrentIndex] = useState(0)
  const [answers, setAnswers] = useState({})
  const [saveState, setSaveState] = useState('idle')
  const [lastSavedAt, setLastSavedAt] = useState(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [starting, setStarting] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [sebStatus, setSebStatus] = useState(null)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const answersRef = useRef({})
  const autoSubmittedRef = useRef(false)
  const fullscreenSupported = typeof document !== 'undefined' && Boolean(document.documentElement?.requestFullscreen)

  useEffect(() => {
    answersRef.current = answers
  }, [answers])

  const selected = useMemo(
    () => assessments.find((assessment) => assessment.id === selectedId),
    [assessments, selectedId],
  )

  useEffect(() => {
    if (!selected || selected.securityMode !== 'seb' || !menteeId.trim()) return undefined
    let active = true
    async function checkSeb() {
      try {
        const response = await fetch(
          `/api/learner/assessments/${encodeURIComponent(selected.id)}/seb-check?menteeId=${encodeURIComponent(menteeId.trim())}`,
        )
        if (!response.ok) return
        const payload = await response.json()
        if (active) setSebStatus(payload)
      } catch {
        // Optional readiness probe; start endpoint enforces SEB server-side.
      }
    }
    checkSeb()
    return () => { active = false }
  }, [selected, menteeId])

  const syncSelectionState = useCallback((list, preferredId) => {
    const target = list.find((item) => item.id === preferredId) || list[0] || null
    setSelectedId(target?.id || '')
    if (target?.activeAttempt) {
      setActiveAttempt(target.activeAttempt)
      setActiveQuestions(target.questions || [])
      setTotalQuestions(target.questionCount ?? (target.questions || []).length)
      setAnswers(target.activeAttempt.draftAnswers || {})
      setLastSavedAt(target.activeAttempt.lastSavedAt || null)
      setSaveState(target.activeAttempt.lastSavedAt ? 'saved' : 'idle')
      setCurrentIndex(target.navigationMode === 'sequential' ? target.activeAttempt.furthestPosition || 0 : 0)
      setNowMs(Date.now())
      autoSubmittedRef.current = false
    } else {
      setActiveAttempt(null)
      setActiveQuestions([])
      setTotalQuestions(0)
      setAnswers({})
      setLastSavedAt(null)
      setSaveState('idle')
      setCurrentIndex(0)
    }
  }, [])

  const loadAssessments = useCallback(async (id, preferredId) => {
    try {
      const response = await fetch(`/api/learner/assessments/${encodeURIComponent(id.trim())}`)
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error || 'Could not load assessments.')
      setError('')
      setAssessments(payload.assessments)
      syncSelectionState(payload.assessments, preferredId)
    } catch (loadError) {
      setError(loadError.message)
      setAssessments([])
      setActiveAttempt(null)
    }
  }, [syncSelectionState])

  useEffect(() => {
    let active = true
    async function loadSignedInMentee() {
      if (!active) return
      if (initialMenteeId) {
        await loadAssessments(initialMenteeId, initialAssessmentId)
        return
      }
      try {
        const response = await fetch('/api/learner/me')
        if (!response.ok) return
        const payload = await response.json()
        const firstMenteeId = payload.mentees?.[0]?.id
        if (!active || !firstMenteeId) return
        setMenteeId(firstMenteeId)
        await loadAssessments(firstMenteeId, initialAssessmentId)
      } catch {
        // Optional session lookup.
      }
    }
    queueMicrotask(loadSignedInMentee)
    return () => { active = false }
  }, [initialMenteeId, initialAssessmentId, loadAssessments])

  const persistDraft = useCallback(async (attemptId, nextAnswers, position) => {
    if (!attemptId) return null
    setSaveState('saving')
    try {
      const { response, payload } = await learnerWrite(`/api/learner/attempts/${encodeURIComponent(attemptId)}/responses`, {
        method: 'PUT',
        body: { menteeId, answers: nextAnswers, ...(position !== undefined ? { position } : {}) },
      })
      if (response.status === 409 && payload.expired) {
        setResult(payload.attempt)
        setActiveAttempt(null)
        await loadAssessments(menteeId, selectedId)
        return null
      }
      if (payload.lastSavedAt) {
        setLastSavedAt(payload.lastSavedAt)
        setSaveState('saved')
      }
      if (Array.isArray(payload.questions)) setActiveQuestions(payload.questions)
      if (!response.ok) {
        if (response.status !== 422) setSaveState('error')
        return payload
      }
      return payload
    } catch {
      setSaveState('error')
      return null
    }
  }, [menteeId, selectedId, loadAssessments])

  useEffect(() => {
    if (!activeAttempt?.id) return undefined
    const timer = window.setTimeout(() => {
      persistDraft(activeAttempt.id, answers)
    }, 800)
    return () => window.clearTimeout(timer)
  }, [answers, activeAttempt?.id, persistDraft])

  const submitAttempt = useCallback(async ({ autoExpired = false } = {}) => {
    if (!selected || !activeAttempt) return
    setError('')
    setSubmitting(true)
    try {
      const { response, payload } = await learnerWrite(`/api/learner/assessments/${encodeURIComponent(selected.id)}/attempts`, {
        body: {
          menteeId,
          attemptId: activeAttempt.id,
          answers: answersRef.current,
          autoExpired,
        },
      })
      if (!response.ok) throw new Error(payload.error || 'Could not submit answers.')
      setResult(payload.attempt)
      setActiveAttempt(null)
      await loadAssessments(menteeId, selected.id)
    } catch (submitError) {
      setError(submitError.message)
    } finally {
      setSubmitting(false)
    }
  }, [selected, activeAttempt, menteeId, loadAssessments])

  const remainingMs = activeAttempt?.expiresAt
    ? Math.max(0, Date.parse(activeAttempt.expiresAt) - nowMs)
    : null

  useEffect(() => {
    if (!activeAttempt?.expiresAt) return undefined
    const expiresMs = Date.parse(activeAttempt.expiresAt)
    const interval = window.setInterval(() => {
      const currentNow = Date.now()
      setNowMs(currentNow)
      if (expiresMs - currentNow <= 0 && !autoSubmittedRef.current) {
        autoSubmittedRef.current = true
        submitAttempt({ autoExpired: true })
      }
    }, 1000)
    return () => window.clearInterval(interval)
  }, [activeAttempt?.expiresAt, submitAttempt])

  const recordSecurityEvent = useCallback(async (attemptId, eventType, detail = '') => {
    if (!attemptId) return
    try {
      const { response, payload } = await learnerWrite(`/api/learner/attempts/${encodeURIComponent(attemptId)}/security-events`, {
        keepalive: true,
        body: {
          menteeId,
          eventType,
          detail,
          clientTimestamp: new Date().toISOString(),
        },
      })
      if (response.ok && payload.terminated && payload.attempt) {
        setResult(payload.attempt)
        setActiveAttempt(null)
        await loadAssessments(menteeId, selectedId)
      }
    } catch {
      // Best-effort event telemetry; server state remains authoritative.
    }
  }, [menteeId, selectedId, loadAssessments])

  useEffect(() => {
    if (!activeAttempt?.id) return undefined
    const attemptId = activeAttempt.id
    const onVisibilityChange = () => {
      recordSecurityEvent(
        attemptId,
        document.visibilityState === 'hidden' ? 'visibility_hidden' : 'visibility_visible',
        document.visibilityState === 'hidden' ? 'Document visibility changed to hidden' : 'Document visibility restored',
      )
    }
    const onWindowBlur = () => recordSecurityEvent(attemptId, 'window_blur')
    const onWindowFocus = () => recordSecurityEvent(attemptId, 'window_focus')
    const onFullscreenChange = () => {
      const activeFs = Boolean(document.fullscreenElement)
      setIsFullscreen(activeFs)
      recordSecurityEvent(attemptId, activeFs ? 'fullscreen_entered' : 'fullscreen_exited')
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('focus', onWindowFocus)
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('blur', onWindowBlur)
      window.removeEventListener('focus', onWindowFocus)
      document.removeEventListener('fullscreenchange', onFullscreenChange)
    }
  }, [activeAttempt?.id, recordSecurityEvent])

  const lockdown = LOCKDOWN_MODES.includes(selected?.securityMode)

  useEffect(() => {
    if (!activeAttempt?.id) return undefined
    const attemptId = activeAttempt.id
    const describe = (event) => {
      const text = event.clipboardData?.getData?.('text') || ''
      return text ? ` (${text.length} characters)` : ''
    }
    const onCopy = (event) => {
      if (lockdown) event.preventDefault()
      recordSecurityEvent(attemptId, 'clipboard_copy', `${event.type === 'cut' ? 'Cut' : 'Copy'} ${lockdown ? 'blocked' : 'used'}`)
    }
    const onPaste = (event) => {
      if (lockdown) event.preventDefault()
      recordSecurityEvent(attemptId, 'clipboard_paste', `Paste ${lockdown ? 'blocked' : 'used'}${describe(event)}`)
    }
    const onContextMenu = (event) => {
      if (!lockdown) return
      event.preventDefault()
      recordSecurityEvent(attemptId, 'context_menu', 'Context menu blocked')
    }
    const onDrop = (event) => {
      if (!lockdown || !event.dataTransfer?.types?.length) return
      event.preventDefault()
      recordSecurityEvent(attemptId, 'clipboard_paste', 'Drag-and-drop text blocked')
    }
    document.addEventListener('copy', onCopy)
    document.addEventListener('cut', onCopy)
    document.addEventListener('paste', onPaste)
    document.addEventListener('contextmenu', onContextMenu)
    document.addEventListener('drop', onDrop)

    // Detect the same attempt open in a second tab of this browser.
    let channel = null
    let reported = false
    const tabId = Math.random().toString(36).slice(2)
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(`muna-attempt-${attemptId}`)
      channel.onmessage = (message) => {
        if (message.data?.tabId === tabId) return
        if (message.data?.type === 'hello') channel.postMessage({ type: 'present', tabId })
        if (!reported) {
          reported = true
          recordSecurityEvent(attemptId, 'multiple_tabs', 'This attempt is open in more than one browser tab')
        }
      }
      channel.postMessage({ type: 'hello', tabId })
    }
    return () => {
      document.removeEventListener('copy', onCopy)
      document.removeEventListener('cut', onCopy)
      document.removeEventListener('paste', onPaste)
      document.removeEventListener('contextmenu', onContextMenu)
      document.removeEventListener('drop', onDrop)
      channel?.close()
    }
  }, [activeAttempt?.id, lockdown, recordSecurityEvent])

  async function requestFullscreenMode() {
    if (!fullscreenSupported || document.fullscreenElement) return
    try {
      await document.documentElement.requestFullscreen()
      setIsFullscreen(true)
    } catch {
      // Full-screen can be declined by the browser/OS; continue with visibility monitoring.
    }
  }

  async function startAttempt() {
    if (!selected) return
    setError('')
    setResult(null)
    setStarting(true)
    if (selected.requireFullscreen || selected.securityMode === 'strict_web') {
      requestFullscreenMode()
    }
    try {
      const { response, payload } = await learnerWrite(`/api/learner/assessments/${encodeURIComponent(selected.id)}/start`, {
        body: { menteeId },
      })
      if (!response.ok) throw new Error(payload.error || 'Could not start the assessment.')
      setActiveAttempt(payload.attempt)
      setActiveQuestions(payload.questions)
      setTotalQuestions(payload.totalQuestions ?? payload.questions.length)
      setAnswers(payload.attempt.draftAnswers || {})
      setLastSavedAt(payload.attempt.lastSavedAt || null)
      setSaveState(payload.attempt.lastSavedAt ? 'saved' : 'idle')
      setCurrentIndex(selected.navigationMode === 'sequential' ? payload.attempt.furthestPosition || 0 : 0)
      setNowMs(Date.now())
      autoSubmittedRef.current = false
    } catch (startError) {
      setError(startError.message)
    } finally {
      setStarting(false)
    }
  }

  function handleSelectAssessment(nextId) {
    setResult(null)
    setError('')
    syncSelectionState(assessments, nextId)
  }

  function toggleMultiSelect(questionId, option) {
    setAnswers((current) => {
      const prev = Array.isArray(current[questionId]) ? current[questionId] : []
      const next = prev.includes(option) ? prev.filter((item) => item !== option) : [...prev, option]
      return { ...current, [questionId]: next }
    })
  }

  /** Sequential mode: lock in the current answer on the server and reveal the next question. */
  async function advanceQuestion() {
    if (!activeAttempt?.id) return
    setError('')
    setAdvancing(true)
    const payload = await persistDraft(activeAttempt.id, answersRef.current, currentIndex + 1)
    setAdvancing(false)
    if (!payload) return
    if (payload.error) {
      setError(payload.error)
      return
    }
    if (Number.isInteger(payload.furthestPosition)) setCurrentIndex(payload.furthestPosition)
  }

  const displayedQuestions = useMemo(() => {
    if (!selected) return []
    if (selected.navigationMode === 'sequential') {
      const q = activeQuestions[currentIndex]
      return q ? [{ question: q, index: currentIndex }] : []
    }
    return activeQuestions.map((question, index) => ({ question, index }))
  }, [selected, activeQuestions, currentIndex])

  return (
    <main className="admin-auth-screen learner-screen">
      <section className="admin-auth-card learner-card learner-card-wide">
        <Brand />
        <p className="eyebrow">MENTEE ASSESSMENT</p>
        <h1>Complete an assessment</h1>
        <form onSubmit={(event) => { event.preventDefault(); setResult(null); loadAssessments(menteeId, selectedId) }}>
          <label className="form-label">Mentee ID<input required value={menteeId} onChange={(event) => setMenteeId(event.target.value)} placeholder="Enter your workspace mentee ID" /></label>
          <button className="button button-primary" type="submit">Load assessments</button>
        </form>

        {error && (
          <p className="inline-message error-message" role="alert">
            {error}{' '}
            {error.toLowerCase().includes('sign-in') && <a href="/login">Log in here</a>}
          </p>
        )}

        {selected && (
          <div className="learner-assessment">
            <label className="form-label">Assessment
              <select value={selectedId} disabled={Boolean(activeAttempt)} onChange={(event) => handleSelectAssessment(event.target.value)}>
                {assessments.map((assessment) => (
                  <option key={assessment.id} value={assessment.id}>{assessment.title}</option>
                ))}
              </select>
            </label>

            {!activeAttempt ? (
              <LearnerBriefing
                selected={selected}
                menteeId={menteeId}
                sebStatus={sebStatus}
                fullscreenSupported={fullscreenSupported}
                result={result}
                starting={starting}
                onStart={startAttempt}
              />
            ) : (
              <LearnerRunner
                selected={selected}
                activeQuestions={activeQuestions}
                totalQuestions={totalQuestions || activeQuestions.length}
                lockdown={lockdown}
                advancing={advancing}
                displayedQuestions={displayedQuestions}
                currentIndex={currentIndex}
                answers={answers}
                setAnswers={setAnswers}
                saveState={saveState}
                lastSavedAt={lastSavedAt}
                remainingMs={remainingMs}
                fullscreenSupported={fullscreenSupported}
                isFullscreen={isFullscreen}
                submitting={submitting}
                onSaveNow={() => persistDraft(activeAttempt.id, answers)}
                onRequestFullscreen={requestFullscreenMode}
                onToggleMultiSelect={toggleMultiSelect}
                onAdvance={advanceQuestion}
                onSubmit={() => submitAttempt({ autoExpired: false })}
              />
            )}
          </div>
        )}
      </section>
    </main>
  )
}
