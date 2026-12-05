import Brand from './components/ui/Brand'
import DesktopOnlyGate from './components/ui/DesktopOnlyGate'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useIsMobileViewport } from './lib/useIsMobileViewport'
import LearnerBriefing from './learner/LearnerBriefing'
import LearnerOnboarding from './learner/LearnerOnboarding'
import LearnerRunner from './learner/LearnerRunner'
import LockdownShell from './learner/LockdownShell'
import MobileMarksView from './learner/MobileMarksView'
import useProctoring from './learner/useProctoring'
import {
  clearLocalAttempt,
  deleteChunk,
  loadLocalDraft,
  pendingChunks,
  queueEvent,
  saveLocalDraft,
  storeChunk,
  takeQueuedEvents,
} from './learner/offlineStore'
import { clearCsrfTokenCache, requestCsrfToken } from './dashboard/services/adminApi'
import './dashboard/Dashboard.css'
import './learner/lockdown.css'

/** Policies under which clipboard and context-menu use is blocked rather than only logged. */
const LOCKDOWN_MODES = ['strict_web', 'seb']
const RETRYABLE_SERVER_STATUSES = new Set([500, 502, 503, 504])
const OFFLINE = { response: { ok: false, status: 0 }, payload: { offline: true, error: 'You are offline. Your answers are saved on this device and will sync when you reconnect.' } }

/** Send a CSRF-protected learner write, refreshing the token once if rotated and retrying brief network/server blips. Never throws. */
async function signOutLearner() {
  try {
    await learnerWrite('/api/auth/logout', { body: {} })
  } catch { /* the session may already be gone */ }
  clearCsrfTokenCache()
  window.location.assign('/login')
}

async function learnerWrite(path, { method = 'POST', body, rawBody, contentType = 'application/json', keepalive = false, retryOnNetwork = false } = {}) {
  const retryDelays = retryOnNetwork ? [450, 900] : []
  const maxNetworkTries = retryDelays.length + 1
  for (let netTry = 0; netTry < maxNetworkTries; netTry += 1) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let response
      try {
        const { csrfToken } = await requestCsrfToken()
        response = await fetch(path, {
          method,
          credentials: 'same-origin',
          keepalive,
          headers: { 'Content-Type': contentType, 'X-CSRF-Token': csrfToken },
          body: rawBody ?? JSON.stringify(body),
        })
      } catch {
        if (netTry < maxNetworkTries - 1) {
          await new Promise((resolve) => setTimeout(resolve, retryDelays[netTry]))
          break
        }
        return OFFLINE
      }
      if (RETRYABLE_SERVER_STATUSES.has(response.status) && !response.headers.has('Retry-After') && netTry < maxNetworkTries - 1) {
        await new Promise((resolve) => setTimeout(resolve, retryDelays[netTry]))
        break
      }
      const payload = await response.json().catch(() => ({}))
      if (response.status === 403 && attempt === 0 && /session token/i.test(payload.error || '')) {
        clearCsrfTokenCache()
        continue
      }
      return { response, payload }
    }
  }
  return OFFLINE
}

const STRIKE_REASONS = {
  visibility_hidden: 'you left the exam page',
  fullscreen_exited: 'you left full screen',
  face_missing: 'your face was not visible on camera',
  multiple_faces: 'more than one person was on camera',
  camera_stopped: 'the camera was turned off',
}

export default function LearnerAssessment({ initialMenteeId, initialAssessmentId }) {
  const isMobile = useIsMobileViewport()
  const [menteeId, setMenteeId] = useState(initialMenteeId || '')
  const [assessments, setAssessments] = useState([])
  const [canAttempt, setCanAttempt] = useState(true)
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
  const [isFullscreen, setIsFullscreen] = useState(() => Boolean(document.fullscreenElement))
  const [sebStatus, setSebStatus] = useState(null)
  const [error, setError] = useState('')
  const [verificationRequired, setVerificationRequired] = useState(false)
  const [result, setResult] = useState(null)
  const [online, setOnline] = useState(() => navigator.onLine !== false)
  const [pendingSync, setPendingSync] = useState(false)
  const [violations, setViolations] = useState(0)
  const [strikeNotice, setStrikeNotice] = useState('')
  const [timeUp, setTimeUp] = useState(false)
  const [startPassword, setStartPassword] = useState('')
  const [startPasswordError, setStartPasswordError] = useState('')
  const [showMenteeForm, setShowMenteeForm] = useState(!initialMenteeId)
  const answersRef = useRef({})
  const dirtyAnswersRef = useRef(false)
  const autoSubmittedRef = useRef(false)
  const startingRef = useRef(false)
  const submittingRef = useRef(false)
  const lastSecurityEventRef = useRef(new Map())
  const strikeTimerRef = useRef(0)
  const saveTimerRef = useRef(0)
  const fullscreenSupported = typeof document !== 'undefined' && Boolean(document.documentElement?.requestFullscreen)

  useEffect(() => {
    answersRef.current = answers
  }, [answers])

  const updateAnswers = useCallback((updater) => {
    dirtyAnswersRef.current = true
    setAnswers(updater)
  }, [])

  const selected = useMemo(
    () => assessments.find((assessment) => assessment.id === selectedId),
    [assessments, selectedId],
  )
  const locked = Boolean(activeAttempt && selected?.lockdown)
  const maxViolations = selected?.maxViolations || 3

  useEffect(() => {
    if (!selected || selected.securityMode !== 'seb' || !menteeId.trim()) return undefined
    let active = true
    fetch(`/api/learner/assessments/${encodeURIComponent(selected.id)}/seb-check?menteeId=${encodeURIComponent(menteeId.trim())}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((payload) => { if (active && payload) setSebStatus(payload) })
      .catch(() => {})
    return () => { active = false }
  }, [selected, menteeId])

  /** Prefer the newer of the server draft and this device's offline copy. */
  const restoreAnswers = useCallback((attempt) => {
    const local = loadLocalDraft(attempt.id)
    const serverTime = Date.parse(attempt.lastSavedAt || 0) || 0
    if (local && Date.parse(local.savedAt) > serverTime) {
      return { answers: { ...(attempt.draftAnswers || {}), ...local.answers }, fromDevice: true }
    }
    return { answers: attempt.draftAnswers || {}, fromDevice: false }
  }, [])

  const enterAttempt = useCallback((attempt, questions, total, navigationMode) => {
    const restored = restoreAnswers(attempt)
    dirtyAnswersRef.current = Boolean(restored.fromDevice)
    setActiveAttempt(attempt)
    setActiveQuestions(questions || [])
    setTotalQuestions(total ?? (questions || []).length)
    setAnswers(restored.answers)
    setLastSavedAt(attempt.lastSavedAt || null)
    setSaveState(restored.fromDevice ? 'pending' : attempt.lastSavedAt ? 'saved' : 'idle')
    setCurrentIndex(navigationMode === 'sequential' ? attempt.furthestPosition || 0 : 0)
    setViolations(attempt.violations || 0)
    setNowMs(Date.now())
    setTimeUp(false)
    autoSubmittedRef.current = false
  }, [restoreAnswers])

  const syncSelectionState = useCallback((list, preferredId) => {
    const target = list.find((item) => item.id === preferredId) || list.find((item) => item.activeAttempt) || list[0] || null
    setSelectedId(target?.id || '')
    if (target?.activeAttempt) {
      enterAttempt(target.activeAttempt, target.questions, target.questionCount, target.navigationMode)
    } else {
      dirtyAnswersRef.current = false
      setActiveAttempt(null)
      setActiveQuestions([])
      setTotalQuestions(0)
      setAnswers({})
      setLastSavedAt(null)
      setSaveState('idle')
      setCurrentIndex(0)
      setViolations(0)
    }
  }, [enterAttempt])

  const loadAssessments = useCallback(async (id, preferredId) => {
    if (!id?.trim()) return null
    try {
      let response = await fetch(`/api/learner/assessments/${encodeURIComponent(id.trim())}`)
      if (RETRYABLE_SERVER_STATUSES.has(response.status) && !response.headers.has('Retry-After')) {
        await new Promise((resolve) => setTimeout(resolve, 450))
        response = await fetch(`/api/learner/assessments/${encodeURIComponent(id.trim())}`)
      }
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) {
        setVerificationRequired(Boolean(payload.emailVerificationRequired))
        if (response.status >= 500) {
          setOnline(false)
          throw new Error(typeof payload.error === 'string' ? payload.error : 'Muna is temporarily unavailable. Re-attempting automatically…')
        }
        throw new Error(payload.error || (response.status === 401 ? 'Sign in to see your assessments.' : 'Could not load assessments.'))
      }
      setOnline(true)
      setError('')
      setVerificationRequired(false)
      setAssessments(payload.assessments)
      setCanAttempt(payload.canAttempt !== false)
      setShowMenteeForm(false)
      syncSelectionState(payload.assessments, preferredId)
      return payload
    } catch (loadError) {
      if (loadError.message === 'Failed to fetch') setOnline(false)
      setError(loadError.message === 'Failed to fetch' ? 'We could not reach Muna. Check your connection — re-attempting automatically…' : loadError.message)
      return null
    }
  }, [syncSelectionState])

  const loadSignedInProfile = useCallback(async () => {
    if (initialMenteeId) {
      await loadAssessments(initialMenteeId, initialAssessmentId)
      return
    }
    try {
      let response = await fetch('/api/learner/me')
      if (RETRYABLE_SERVER_STATUSES.has(response.status) && !response.headers.has('Retry-After')) {
        await new Promise((resolve) => setTimeout(resolve, 450))
        response = await fetch('/api/learner/me')
      }
      if (!response.ok) {
        if (response.status === 401) setError('Sign in to see your assessments.')
        else if (response.status >= 500) {
          const payload = await response.json().catch(() => ({}))
          setOnline(false)
          setError(typeof payload?.error === 'string' ? payload.error : 'Muna is temporarily unavailable. Re-attempting automatically…')
        }
        return
      }
      setOnline(true)
      const payload = await response.json()
      const firstMenteeId = payload.mentees?.[0]?.id
      if (!firstMenteeId) return
      setMenteeId(firstMenteeId)
      await loadAssessments(firstMenteeId, initialAssessmentId)
    } catch {
      setOnline(false)
      setError('We could not reach Muna. Check your connection — re-attempting automatically…')
    }
  }, [initialMenteeId, initialAssessmentId, loadAssessments])

  useEffect(() => {
    queueMicrotask(loadSignedInProfile)
  }, [loadSignedInProfile])

  /** End the attempt on screen, keep the results, and release the camera and full screen. */
  const finishAttempt = useCallback((attemptResult, attemptId, stopCameraFn) => {
    setResult(attemptResult)
    setActiveAttempt(null)
    setTimeUp(false)
    setStrikeNotice('')
    if (attemptId) clearLocalAttempt(attemptId)
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
    // Give the recorder a moment to flush its final chunk before the camera turns off.
    window.setTimeout(() => stopCameraFn?.(), 1500)
  }, [])

  const stopCameraRef = useRef(null)

  const persistDraft = useCallback(async (attemptId, nextAnswers, position) => {
    if (!attemptId || !menteeId) return null
    saveLocalDraft(attemptId, nextAnswers, position)
    setSaveState('saving')
    const { response, payload } = await learnerWrite(`/api/learner/attempts/${encodeURIComponent(attemptId)}/responses`, {
      method: 'PUT',
      body: { menteeId, answers: nextAnswers, ...(position !== undefined ? { position } : {}) },
      retryOnNetwork: true,
    })
    if (payload.offline) {
      setOnline(false)
      setSaveState('offline')
      return null
    }
    setOnline(true)
    if (response.status === 409 && payload.expired) {
      finishAttempt(payload.attempt, attemptId, stopCameraRef.current)
      await loadAssessments(menteeId, selectedId)
      return null
    }
    if (payload.lastSavedAt) {
      if (answersRef.current === nextAnswers) dirtyAnswersRef.current = false
      setLastSavedAt(payload.lastSavedAt)
      setSaveState('saved')
    }
    if (Array.isArray(payload.questions)) {
      setActiveQuestions((current) => (payload.questions.length >= current.length ? payload.questions : current))
    }
    if (!response.ok && response.status !== 422) setSaveState('error')
    return payload
  }, [menteeId, selectedId, loadAssessments, finishAttempt])

  // A mentee waiting before the start time sees the exam unlock without reloading the page.
  useEffect(() => {
    if (activeAttempt || !selected || !menteeId) return undefined
    const boundary = selected.availabilityState === 'upcoming' ? selected.availableFrom
      : selected.availabilityState === 'open' ? selected.availableUntil : null
    if (!boundary) return undefined
    const wait = Date.parse(boundary) - Date.now() + 1500
    if (!Number.isFinite(wait)) return undefined
    const timer = window.setTimeout(() => loadAssessments(menteeId, selected.id), Math.min(Math.max(wait, 1000), 60_000))
    return () => window.clearTimeout(timer)
  }, [activeAttempt, selected, menteeId, loadAssessments])

  useEffect(() => {
    if (!activeAttempt?.id || timeUp || !dirtyAnswersRef.current) return undefined
    window.clearTimeout(saveTimerRef.current)
    saveTimerRef.current = window.setTimeout(() => {
      persistDraft(activeAttempt.id, answers)
    }, 800)
    return () => window.clearTimeout(saveTimerRef.current)
  }, [answers, activeAttempt?.id, persistDraft, timeUp])

  const submitAttempt = useCallback(async ({ autoExpired = false } = {}) => {
    if (!selected || !activeAttempt || submittingRef.current) return
    submittingRef.current = true
    window.clearTimeout(saveTimerRef.current)
    setError('')
    setSubmitting(true)
    saveLocalDraft(activeAttempt.id, answersRef.current)
    try {
      const { response, payload } = await learnerWrite(`/api/learner/assessments/${encodeURIComponent(selected.id)}/attempts`, {
        body: { menteeId, attemptId: activeAttempt.id, answers: answersRef.current, autoExpired },
        retryOnNetwork: true,
      })
      setSubmitting(false)
      if (payload.offline) {
        // Answers stay locked on this device and are submitted as soon as the connection returns.
        setOnline(false)
        if (autoExpired) setTimeUp(true)
        setError(autoExpired ? '' : payload.error)
        return
      }
      setOnline(true)
      if (!response.ok) {
        if (response.status === 409) {
          const reloaded = await loadAssessments(menteeId, selected.id)
          const updated = reloaded?.assessments?.find((item) => item.id === selected.id)
          if (updated && !updated.activeAttempt && updated.latestSubmission) {
            finishAttempt(updated.latestSubmission, activeAttempt.id, stopCameraRef.current)
            return
          }
        }
        setError(payload.error || 'Could not submit your answers. Please try again.')
        return
      }
      finishAttempt(payload.attempt, activeAttempt.id, stopCameraRef.current)
      await loadAssessments(menteeId, selected.id)
    } finally {
      setSubmitting(false)
      submittingRef.current = false
    }
  }, [selected, activeAttempt, menteeId, loadAssessments, finishAttempt])

  const remainingMs = activeAttempt?.expiresAt
    ? Math.max(0, Date.parse(activeAttempt.expiresAt) - nowMs)
    : null

  // The countdown runs on this device even offline; at zero the exam locks and auto-submits.
  useEffect(() => {
    if (!activeAttempt?.expiresAt) return undefined
    const expiresMs = Date.parse(activeAttempt.expiresAt)
    const interval = window.setInterval(() => {
      const currentNow = Date.now()
      setNowMs(currentNow)
      if (expiresMs - currentNow <= 0 && !autoSubmittedRef.current) {
        autoSubmittedRef.current = true
        setTimeUp(true)
        submitAttempt({ autoExpired: true })
      }
    }, 1000)
    return () => window.clearInterval(interval)
  }, [activeAttempt?.expiresAt, submitAttempt])

  const showStrike = useCallback((count, eventType) => {
    window.clearTimeout(strikeTimerRef.current)
    const reason = STRIKE_REASONS[eventType] || 'an integrity rule was broken'
    setStrikeNotice(`Warning ${count} of ${maxViolations}: ${reason}. ${count + 1 >= maxViolations
      ? 'One more and your exam will be submitted automatically.'
      : `At ${maxViolations} your exam is submitted automatically.`}`)
    strikeTimerRef.current = window.setTimeout(() => setStrikeNotice(''), 10000)
  }, [maxViolations])

  const handleEventResponse = useCallback(async (attemptId, eventType, payload) => {
    if (payload.terminated && payload.attempt) {
      finishAttempt(payload.attempt, attemptId, stopCameraRef.current)
      await loadAssessments(menteeId, selectedId)
      return
    }
    if (Number.isInteger(payload.violations)) setViolations(payload.violations)
    if (payload.strike) showStrike(payload.violations, eventType)
  }, [finishAttempt, loadAssessments, menteeId, selectedId, showStrike])

  const recordSecurityEvent = useCallback(async (attemptId, eventType, detail = '') => {
    if (!attemptId) return
    const key = `${attemptId}:${eventType}`
    const now = Date.now()
    const prevAt = lastSecurityEventRef.current.get(key) || 0
    if (now - prevAt < 1500) return
    lastSecurityEventRef.current.set(key, now)
    const event = { menteeId, eventType, detail, clientTimestamp: new Date(now).toISOString() }
    const { response, payload } = await learnerWrite(`/api/learner/attempts/${encodeURIComponent(attemptId)}/security-events`, {
      keepalive: true,
      body: event,
      retryOnNetwork: true,
    })
    if (payload.offline) {
      setOnline(false)
      queueEvent(attemptId, event)
      return
    }
    setOnline(true)
    if (response.ok) await handleEventResponse(attemptId, eventType, payload)
  }, [menteeId, handleEventResponse])

  const uploadChunk = useCallback(async (attemptId, seq, blob) => {
    const { response, payload } = await learnerWrite(
      `/api/learner/attempts/${encodeURIComponent(attemptId)}/recording/${seq}?menteeId=${encodeURIComponent(menteeId)}`,
      { method: 'PUT', rawBody: blob, contentType: 'video/webm' },
    )
    if (payload.offline || response.status >= 500 || response.status === 429) {
      await storeChunk(attemptId, seq, blob)
      return false
    }
    return true
  }, [menteeId])

  const proctoring = useProctoring({
    attemptId: activeAttempt?.id,
    enabled: Boolean(!isMobile && activeAttempt && selected?.requireCamera),
    record: Boolean(selected?.recordCamera),
    onViolation: (eventType, detail) => recordSecurityEvent(activeAttempt?.id, eventType, detail),
    onChunk: (seq, blob, attemptId) => { if (attemptId) uploadChunk(attemptId, seq, blob) },
  })
  useEffect(() => {
    stopCameraRef.current = proctoring.stopCamera
  }, [proctoring.stopCamera])

  // Resuming a camera-required exam (reload, sign back in): turn the camera straight back on.
  const { cameraState, startCamera } = proctoring
  useEffect(() => {
    if (!isMobile && activeAttempt?.id && selected?.requireCamera && cameraState === 'off') startCamera()
  }, [isMobile, activeAttempt?.id, selected?.requireCamera, cameraState, startCamera])

  const syncPendingWork = useCallback(async () => {
    const attemptId = activeAttempt?.id
    if (!attemptId) {
      if (menteeId && (!selected || /reach Muna|re-attempting/i.test(error))) {
        await loadAssessments(menteeId, selectedId || initialAssessmentId)
      } else if (!menteeId) {
        await loadSignedInProfile()
      }
      return
    }
    setPendingSync(true)
    queueEvent(attemptId, { menteeId, eventType: 'connection_restored', detail: 'Connection restored', clientTimestamp: new Date().toISOString() })
    for (const event of takeQueuedEvents(attemptId)) {
      const { response, payload } = await learnerWrite(`/api/learner/attempts/${encodeURIComponent(attemptId)}/security-events`, { body: event })
      if (payload.offline) {
        setOnline(false)
        queueEvent(attemptId, event)
        setPendingSync(false)
        return
      }
      if (response.ok && payload.terminated) {
        await handleEventResponse(attemptId, event.eventType, payload)
        setOnline(true)
        setPendingSync(false)
        return
      }
    }
    if (timeUp) await submitAttempt({ autoExpired: true })
    else await persistDraft(attemptId, answersRef.current)
    for (const chunk of await pendingChunks(attemptId)) {
      if (await uploadChunk(attemptId, chunk.seq, chunk.blob)) await deleteChunk(attemptId, chunk.seq)
      else break
    }
    setPendingSync(false)
  }, [activeAttempt?.id, menteeId, selected, selectedId, initialAssessmentId, error, timeUp, loadAssessments, loadSignedInProfile, handleEventResponse, submitAttempt, persistDraft, uploadChunk])

  // Reconnect & periodic auto-reattempt: works both when browser fires 'online' and on silent Wi-Fi drops.
  useEffect(() => {
    const goOffline = () => setOnline(false)
    const goOnline = () => {
      setOnline(true)
      syncPendingWork()
    }
    const markLost = () => {
      if (activeAttempt?.id) queueEvent(activeAttempt.id, { menteeId, eventType: 'connection_lost', detail: 'Connection lost', clientTimestamp: new Date().toISOString() })
      goOffline()
    }
    window.addEventListener('offline', markLost)
    window.addEventListener('online', goOnline)

    const needsRetry = !online || saveState === 'offline' || saveState === 'error' || (Boolean(activeAttempt?.id) && (pendingSync || saveState === 'pending' || timeUp)) || /reach Muna|re-attempting/i.test(error)
    const retryTimer = needsRetry ? window.setInterval(syncPendingWork, online ? 5000 : 30_000) : null

    return () => {
      window.removeEventListener('offline', markLost)
      window.removeEventListener('online', goOnline)
      if (retryTimer) window.clearInterval(retryTimer)
    }
  }, [activeAttempt?.id, menteeId, online, saveState, pendingSync, timeUp, error, syncPendingWork])

  // Focus, visibility and full-screen signals.
  useEffect(() => {
    if (!activeAttempt?.id) return undefined
    const attemptId = activeAttempt.id
    const onVisibilityChange = () => {
      recordSecurityEvent(
        attemptId,
        document.visibilityState === 'hidden' ? 'visibility_hidden' : 'visibility_visible',
        document.visibilityState === 'hidden' ? 'Left the exam page' : 'Returned to the exam page',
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

  const blockClipboard = LOCKDOWN_MODES.includes(selected?.securityMode) || locked

  useEffect(() => {
    if (!activeAttempt?.id) return undefined
    const attemptId = activeAttempt.id
    const describe = (event) => {
      const text = event.clipboardData?.getData?.('text') || ''
      return text ? ` (${text.length} characters)` : ''
    }
    const onCopy = (event) => {
      if (blockClipboard) event.preventDefault()
      recordSecurityEvent(attemptId, 'clipboard_copy', `${event.type === 'cut' ? 'Cut' : 'Copy'} ${blockClipboard ? 'blocked' : 'used'}`)
    }
    const onPaste = (event) => {
      if (blockClipboard) event.preventDefault()
      recordSecurityEvent(attemptId, 'clipboard_paste', `Paste ${blockClipboard ? 'blocked' : 'used'}${describe(event)}`)
    }
    const onContextMenu = (event) => {
      if (!blockClipboard) return
      event.preventDefault()
      recordSecurityEvent(attemptId, 'context_menu', 'Context menu blocked')
    }
    const onDrop = (event) => {
      if (!blockClipboard || !event.dataTransfer?.types?.length) return
      event.preventDefault()
      recordSecurityEvent(attemptId, 'clipboard_paste', 'Drag-and-drop text blocked')
    }
    // Warn before closing or reloading a locked exam (the attempt resumes, but the exit is logged).
    const onBeforeUnload = (event) => {
      if (!locked) return
      event.preventDefault()
      event.returnValue = ''
    }
    // Common shortcuts for printing, saving, viewing source and developer tools are disabled in lockdown.
    const onKeyDown = (event) => {
      if (!locked) return
      const key = event.key.toLowerCase()
      const mod = event.ctrlKey || event.metaKey
      if ((mod && ['p', 's', 'u'].includes(key)) || key === 'f12' || (mod && event.shiftKey && ['i', 'j', 'c'].includes(key))) {
        event.preventDefault()
      }
    }
    document.addEventListener('copy', onCopy)
    document.addEventListener('cut', onCopy)
    document.addEventListener('paste', onPaste)
    document.addEventListener('contextmenu', onContextMenu)
    document.addEventListener('drop', onDrop)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('beforeunload', onBeforeUnload)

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
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('beforeunload', onBeforeUnload)
      channel?.close()
    }
  }, [activeAttempt?.id, blockClipboard, locked, recordSecurityEvent])

  async function requestFullscreenMode() {
    if (!fullscreenSupported || document.fullscreenElement) return
    try {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' })
      setIsFullscreen(true)
    } catch {
      // The browser or OS declined; the lockdown blocker keeps asking.
    }
  }

  async function startAttempt() {
    if (!selected || startingRef.current) return
    startingRef.current = true
    setError('')
    setStartPasswordError('')
    setResult(null)
    if (selected.requiresStartPassword && !startPassword.trim()) {
      startingRef.current = false
      setStartPasswordError('Enter the start password from your mentor.')
      return
    }
    if (selected.requireCamera && !(await proctoring.startCamera())) {
      startingRef.current = false
      setError('This exam needs your camera. Allow camera access in your browser, then try again.')
      return
    }
    setStarting(true)
    try {
      if (selected.lockdown || selected.requireFullscreen) requestFullscreenMode()
      const { response, payload } = await learnerWrite(`/api/learner/assessments/${encodeURIComponent(selected.id)}/start`, {
        body: { menteeId, ...(selected.requiresStartPassword ? { startPassword: startPassword.trim() } : {}) },
        retryOnNetwork: true,
      })
      if (!response.ok) {
        if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
        if (payload.field === 'startPassword') setStartPasswordError(payload.error)
        else setError(payload.error || 'Could not start the assessment.')
        return
      }
      setStartPassword('')
      enterAttempt(payload.attempt, payload.questions, payload.totalQuestions, selected.navigationMode)
    } finally {
      setStarting(false)
      startingRef.current = false
    }
  }

  async function exitWithPassword(exitPassword) {
    if (!activeAttempt) return 'There is no exam in progress.'
    const attemptId = activeAttempt.id
    const { response, payload } = await learnerWrite(`/api/learner/attempts/${encodeURIComponent(attemptId)}/exit`, {
      body: { menteeId, exitPassword, answers: answersRef.current },
    })
    if (payload.offline) return 'You are offline. Reconnect to leave the exam, or keep working — your answers are saved.'
    if (!response.ok) return payload.error || 'Could not leave the exam.'
    finishAttempt(payload.attempt, attemptId, proctoring.stopCamera)
    await loadAssessments(menteeId, selected?.id)
    return null
  }

  function handleSelectAssessment(nextId) {
    setResult(null)
    setError('')
    setStartPassword('')
    setStartPasswordError('')
    syncSelectionState(assessments, nextId)
  }

  function toggleMultiSelect(questionId, option) {
    if (timeUp) return
    updateAnswers((current) => {
      const prev = Array.isArray(current[questionId]) ? current[questionId] : []
      const next = prev.includes(option) ? prev.filter((item) => item !== option) : [...prev, option]
      return { ...current, [questionId]: next }
    })
  }

  /** Sequential mode: lock in the current answer on the server and reveal the next question. */
  async function advanceQuestion() {
    if (!activeAttempt?.id) return
    window.clearTimeout(saveTimerRef.current)
    setError('')
    setAdvancing(true)
    const payload = await persistDraft(activeAttempt.id, answersRef.current, currentIndex + 1)
    setAdvancing(false)
    if (!payload) {
      if (!navigator.onLine) setError('Reconnect to move to the next question. Your answer is saved on this device.')
      return
    }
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

  const runner = selected && activeAttempt ? (
    <LearnerRunner
      selected={selected}
      activeQuestions={activeQuestions}
      totalQuestions={totalQuestions || activeQuestions.length}
      lockdown={blockClipboard}
      advancing={advancing}
      displayedQuestions={displayedQuestions}
      currentIndex={currentIndex}
      answers={answers}
      setAnswers={timeUp ? () => {} : updateAnswers}
      saveState={saveState}
      lastSavedAt={lastSavedAt}
      remainingMs={remainingMs}
      fullscreenSupported={fullscreenSupported && !locked}
      isFullscreen={isFullscreen}
      submitting={submitting || timeUp}
      onSaveNow={() => persistDraft(activeAttempt.id, answers)}
      onRequestFullscreen={requestFullscreenMode}
      onToggleMultiSelect={toggleMultiSelect}
      onAdvance={advanceQuestion}
      onSubmit={() => submitAttempt({ autoExpired: false })}
    />
  ) : null

  return (
    <main className="admin-auth-screen learner-screen">
      <section className="admin-auth-card learner-card learner-card-wide">
        <div className="learner-card-header">
          <Brand />
          {!activeAttempt && (
            <button type="button" className="button button-secondary button-sm" onClick={signOutLearner}>Sign out</button>
          )}
        </div>
        <p className="eyebrow">MENTEE ASSESSMENT</p>
        <h1>{canAttempt ? 'Your assessments' : 'Assessment preview'}</h1>
        {canAttempt && menteeId && !showMenteeForm && !activeAttempt && (
          <p className="learner-id-badge">Your mentee ID <code>{menteeId}</code></p>
        )}

        {showMenteeForm && (
          <form onSubmit={(event) => { event.preventDefault(); setResult(null); loadAssessments(menteeId, selectedId) }}>
            <label className="form-label">Mentee ID<input required value={menteeId} onChange={(event) => setMenteeId(event.target.value)} placeholder="Enter your workspace mentee ID" /></label>
            <button className="button button-primary" type="submit">Load assessments</button>
          </form>
        )}

        {!canAttempt && (
          <p className="inline-message" role="note">
            You are previewing this mentee&apos;s assessments as staff. Only the mentee can start or submit them.
          </p>
        )}

        {error && !locked && (
          <p className="inline-message error-message" role="alert">
            {error}{' '}
            {/sign in/i.test(error) && <a href={`/login?returnTo=${encodeURIComponent(window.location.pathname + window.location.hash)}`}>Log in here</a>}
            {verificationRequired && <a href="/login">Log in to resend the verification email</a>}
          </p>
        )}

        {!activeAttempt && !isMobile && <LearnerOnboarding />}

        {isMobile && (
          <DesktopOnlyGate
            mode="banner"
            badge="PC required for tests"
            title="Can't take tests on a phone"
            description="Assessments and locked exams must be completed on a PC or laptop. You can check your released marks and mentor feedback below."
          />
        )}

        {!selected && !showMenteeForm && !error && !isMobile && (
          <div className="learner-empty-state">
            <h2>No assessments assigned yet</h2>
            <p>Once your mentor publishes and assigns an assessment to you, it will appear right here.</p>
          </div>
        )}

        {isMobile && !showMenteeForm && !error && (
          <MobileMarksView assessments={assessments} />
        )}

        {!isMobile && selected && (
          <div className="learner-assessment">
            {assessments.length > 1 && (
              <label className="form-label">Assessment
                <select value={selectedId} disabled={Boolean(activeAttempt)} onChange={(event) => handleSelectAssessment(event.target.value)}>
                  {assessments.map((assessment) => (
                    <option key={assessment.id} value={assessment.id}>{assessment.title}</option>
                  ))}
                </select>
              </label>
            )}

            {!activeAttempt ? (
              <LearnerBriefing
                selected={selected}
                menteeId={menteeId}
                sebStatus={sebStatus}
                fullscreenSupported={fullscreenSupported}
                result={result}
                starting={starting}
                canAttempt={canAttempt}
                startPassword={startPassword}
                startPasswordError={startPasswordError}
                onStartPasswordChange={(value) => { setStartPassword(value); setStartPasswordError('') }}
                cameraState={proctoring.cameraState}
                onEnableCamera={proctoring.startCamera}
                cameraPreviewRef={proctoring.videoRef}
                onStart={startAttempt}
              />
            ) : (
              <LockdownShell
                locked={locked}
                title={selected.title}
                remainingMs={remainingMs}
                violations={violations}
                maxViolations={maxViolations}
                strikeNotice={timeUp ? "Time's up. Your answers are locked and will be submitted as soon as you are online." : strikeNotice}
                online={online}
                pendingSync={pendingSync || saveState === 'pending'}
                showCamera={Boolean(selected.requireCamera)}
                cameraState={proctoring.cameraState}
                faceState={proctoring.faceState}
                videoRef={proctoring.videoRef}
                onEnableCamera={proctoring.startCamera}
                fullscreenSupported={fullscreenSupported}
                isFullscreen={isFullscreen}
                onRequestFullscreen={requestFullscreenMode}
                hasExitPassword={Boolean(selected.hasExitPassword)}
                onExit={exitWithPassword}
              >
                {runner}
                {locked && error && <p className="inline-message error-message lockdown-error" role="alert">{error}</p>}
              </LockdownShell>
            )}
          </div>
        )}
      </section>
    </main>
  )
}
