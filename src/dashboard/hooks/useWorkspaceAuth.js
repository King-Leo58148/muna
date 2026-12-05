import { useCallback, useEffect, useRef, useState } from 'react'
import apiRequest, {
  cacheCsrfToken,
  clearCsrfTokenCache,
  isNetworkError,
  loadDashboardData,
  requestCsrfToken,
  setActiveOrganisationId,
} from '../services/adminApi'

const STAFF_ROLES = ['Owner', 'Admin', 'Mentor']

/** Manage admin session, CSRF tokens, login/setup forms, active organisation state, and auto-reconnect. */
export function useWorkspaceAuth(orgSlug = '', { applyDashboardData, clearDomainState }) {
  const [authStatus, setAuthStatus] = useState('checking')
  const [admin, setAdmin] = useState(null)
  const [organisations, setOrganisations] = useState([])
  const [activeOrg, setActiveOrg] = useState(null)
  const [devVerifyToken, setDevVerifyToken] = useState('')
  const [csrfToken, setCsrfToken] = useState('')
  const [loginEmail, setLoginEmail] = useState('')
  const [loginPassword, setLoginPassword] = useState('')
  const [loginError, setLoginError] = useState('')
  const [loginLoading, setLoginLoading] = useState(false)
  const [setupForm, setSetupForm] = useState({ name: '', email: '', password: '', confirmPassword: '', setupCode: '' })
  const [setupAvailable, setSetupAvailable] = useState(false)
  const [setupError, setSetupError] = useState('')
  const [setupLoading, setSetupLoading] = useState(false)
  const [apiError, setApiError] = useState('')
  const [connectionLost, setConnectionLost] = useState(() => (
    typeof navigator !== 'undefined' ? navigator.onLine === false : false
  ))
  const authStatusRef = useRef(authStatus)
  const reconnecting = useRef(false)

  useEffect(() => {
    authStatusRef.current = authStatus
  }, [authStatus])

  function toggleSetupMode(enableSetup) {
    setApiError('')
    setLoginError('')
    setSetupError('')
    setAuthStatus(enableSetup ? 'setup-required' : 'unauthenticated')
  }

  function clearWorkspaceState() {
    setAdmin(null)
    setOrganisations([])
    setActiveOrg(null)
    setActiveOrganisationId('')
    clearDomainState()
  }

  const syncWorkspaceSession = useCallback(async () => {
    const [{ csrfToken: token }, { setupRequired }] = await Promise.all([
      requestCsrfToken(),
      apiRequest('/auth/status'),
    ])
    setCsrfToken(token)
    setSetupAvailable(Boolean(setupRequired))
    try {
      const me = await apiRequest('/auth/me')
      const user = me.user
      const orgList = me.organisations || []
      setAdmin(user)
      setOrganisations(orgList)
      if (!user.emailVerified) {
        setAuthStatus('verification-required')
        setConnectionLost(false)
        setApiError('')
        return
      }
      const matchedOrg = orgSlug
        ? orgList.find((org) => org.slug === orgSlug)
        : (me.organisation || orgList.find((org) => STAFF_ROLES.includes(org.role)) || orgList[0])
      if (!matchedOrg) {
        setApiError('You do not have access to this organisation.')
        setAuthStatus('unauthenticated')
        setConnectionLost(false)
        return
      }
      if (!STAFF_ROLES.includes(matchedOrg.role)) {
        if (matchedOrg.menteeId) {
          window.location.assign(`/#/learner/${encodeURIComponent(matchedOrg.menteeId)}`)
          return
        }
        setApiError('This workspace requires an Owner, Admin, or Mentor role.')
        setAuthStatus('unauthenticated')
        setConnectionLost(false)
        return
      }
      setActiveOrg(matchedOrg)
      setActiveOrganisationId(matchedOrg.id)
      const data = await loadDashboardData()
      applyDashboardData(data)
      setAuthStatus('authenticated')
      setConnectionLost(false)
      setApiError('')
    } catch (error) {
      if (error.status === 401) {
        setAuthStatus('unauthenticated')
        setConnectionLost(false)
        return
      }
      if (error.payload?.emailVerificationRequired) {
        setAuthStatus('verification-required')
        setConnectionLost(false)
        return
      }
      throw error
    }
  }, [orgSlug, applyDashboardData])

  function handleApiError(error) {
    if (isNetworkError(error)) {
      setConnectionLost(true)
      setApiError('Connection lost. Your workspace stays open and will retry automatically.')
      return
    }
    if (error.status === 401) {
      clearWorkspaceState()
      setAuthStatus('unauthenticated')
      clearCsrfTokenCache()
      requestCsrfToken()
        .then(({ csrfToken: token }) => setCsrfToken(token))
        .catch((refreshError) => {
          if (isNetworkError(refreshError)) setConnectionLost(true)
          else setApiError(refreshError.message)
        })
    } else if (error.payload?.emailVerificationRequired) {
      setAuthStatus('verification-required')
    }
    setApiError(error.message)
  }

  async function withAuth(task) {
    try {
      const result = await task()
      if (connectionLost) setConnectionLost(false)
      return result
    } catch (error) {
      if (isNetworkError(error) || error.status === 401 || error.payload?.emailVerificationRequired) handleApiError(error)
      throw error
    }
  }

  useEffect(() => {
    let active = true
    async function initialize() {
      try {
        await syncWorkspaceSession()
      } catch (error) {
        if (!active) return
        if (isNetworkError(error) || error.status >= 500) {
          setConnectionLost(true)
          // Keep current session/checking state instead of booting the user off on temporary server/network drops.
          if (authStatusRef.current === 'authenticated') {
            setApiError('Connection lost. Reconnecting automatically…')
          } else {
            setApiError(error.message)
          }
          return
        }
        setApiError(error.message)
        setAuthStatus('unauthenticated')
      }
    }
    initialize()
    return () => { active = false }
  }, [syncWorkspaceSession])

  const retryConnection = useCallback(async () => {
    if (reconnecting.current) return
    reconnecting.current = true
    try {
      if (authStatusRef.current === 'authenticated') {
        const data = await loadDashboardData()
        applyDashboardData(data)
        setConnectionLost(false)
        setApiError('')
      } else {
        await syncWorkspaceSession()
      }
    } catch (error) {
      if (!isNetworkError(error) && !(error.status >= 500)) {
        handleApiError(error)
      }
    } finally {
      reconnecting.current = false
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyDashboardData, syncWorkspaceSession])

  // Auto-reattempt when connection returns or periodically while disconnected.
  useEffect(() => {
    const onOffline = () => setConnectionLost(true)
    const onOnline = () => { retryConnection() }
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    const timer = connectionLost ? window.setInterval(retryConnection, 30_000) : null
    return () => {
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
      if (timer) window.clearInterval(timer)
    }
  }, [connectionLost, retryConnection])

  async function selectOrganisation(nextOrgId) {
    setApiError('')
    const { organisation, organisations: nextOrgs } = await apiRequest('/organisations/switch', {
      method: 'POST',
      body: { organisationId: nextOrgId },
      csrfToken,
    })
    setOrganisations(nextOrgs)
    setActiveOrg(organisation)
    setActiveOrganisationId(organisation.id)
    if (orgSlug) window.history.pushState({}, '', `/o/${encodeURIComponent(organisation.slug)}`)
    applyDashboardData(await loadDashboardData())
  }

  function syncWorkspaceJoinState(nextState) {
    if (!activeOrg?.id) return
    const updatedFields = {
      joinCode: nextState.joinCode,
      allowWorkspaceJoin: Boolean(nextState.allowWorkspaceJoin),
    }
    setActiveOrg((prev) => (prev && prev.id === activeOrg.id ? { ...prev, ...updatedFields } : prev))
    setOrganisations((prev) => prev.map((org) => (org.id === activeOrg.id ? { ...org, ...updatedFields } : org)))
  }

  async function rotateWorkspaceJoinCode() {
    const result = await apiRequest('/organisations/join-code/rotate', { method: 'POST', csrfToken })
    syncWorkspaceJoinState(result)
    return result
  }

  async function toggleWorkspaceJoin(allowWorkspaceJoin) {
    const result = await apiRequest('/organisations/join-code', {
      method: 'PATCH',
      body: { allowWorkspaceJoin: Boolean(allowWorkspaceJoin) },
      csrfToken,
    })
    syncWorkspaceJoinState(result)
    return result
  }

  async function createOrganisation(name) {
    const { organisation } = await apiRequest('/organisations', { method: 'POST', body: { name }, csrfToken })
    const { organisations: nextOrgs } = await apiRequest('/organisations')
    setOrganisations(nextOrgs)
    setActiveOrg(organisation)
    setActiveOrganisationId(organisation.id)
    if (orgSlug) window.history.pushState({}, '', `/o/${encodeURIComponent(organisation.slug)}`)
    applyDashboardData(await loadDashboardData())
  }

  async function handleResendVerification() {
    setApiError('')
    try {
      const data = await apiRequest('/auth/resend-verification', { method: 'POST', csrfToken })
      if (data.verificationToken) setDevVerifyToken(data.verificationToken)
      setApiError('Verification email re-issued. Verify your email before opening the workspace.')
    } catch (error) {
      if (isNetworkError(error)) setConnectionLost(true)
      setApiError(error.message)
    }
  }

  async function handleLogin(event) {
    event.preventDefault()
    setLoginLoading(true)
    setLoginError('')
    setApiError('')
    try {
      const { user, organisation, organisations: orgList = [], csrfToken: token } = await apiRequest('/auth/login', {
        method: 'POST',
        body: { email: loginEmail, password: loginPassword },
        csrfToken,
      })
      cacheCsrfToken(token)
      setCsrfToken(token)
      setAdmin(user)
      setOrganisations(orgList)
      setLoginPassword('')
      if (!user.emailVerified) {
        setAuthStatus('verification-required')
        return
      }
      const targetOrg = orgSlug ? orgList.find((org) => org.slug === orgSlug) : (organisation || orgList[0])
      if (!targetOrg) {
        setLoginError('You do not have access to this organisation.')
        return
      }
      if (!STAFF_ROLES.includes(targetOrg.role)) {
        if (targetOrg.menteeId) {
          window.location.assign(`/#/learner/${encodeURIComponent(targetOrg.menteeId)}`)
          return
        }
        setLoginError('Workspace access requires an Owner, Admin, or Mentor role.')
        return
      }
      setActiveOrg(targetOrg)
      setActiveOrganisationId(targetOrg.id)
      applyDashboardData(await loadDashboardData())
      setConnectionLost(false)
      setAuthStatus('authenticated')
    } catch (error) {
      if (isNetworkError(error)) setConnectionLost(true)
      setLoginError(error.message)
    } finally {
      setLoginLoading(false)
    }
  }

  async function handleSetup(event) {
    event.preventDefault()
    setSetupLoading(true)
    setSetupError('')
    setApiError('')
    try {
      const { user, organisation, organisations: orgList = [], csrfToken: token } = await apiRequest('/auth/setup', {
        method: 'POST',
        body: setupForm,
        csrfToken,
      })
      cacheCsrfToken(token)
      setCsrfToken(token)
      setAdmin(user)
      setOrganisations(orgList)
      setActiveOrg(organisation)
      if (organisation?.id) setActiveOrganisationId(organisation.id)
      applyDashboardData(await loadDashboardData())
      setSetupForm({ name: '', email: '', password: '', confirmPassword: '', setupCode: '' })
      setSetupAvailable(false)
      setConnectionLost(false)
      setAuthStatus('authenticated')
    } catch (error) {
      if (isNetworkError(error)) setConnectionLost(true)
      setSetupError(error.message)
    } finally {
      setSetupLoading(false)
    }
  }

  async function handleLogout() {
    try {
      await apiRequest('/auth/logout', { method: 'POST', csrfToken })
      clearWorkspaceState()
      setAuthStatus('unauthenticated')
      clearCsrfTokenCache()
      const { csrfToken: token } = await requestCsrfToken()
      setCsrfToken(token)
    } catch (error) {
      handleApiError(error)
    }
  }

  return {
    authStatus,
    admin,
    organisations,
    activeOrg,
    devVerifyToken,
    csrfToken,
    loginEmail,
    setLoginEmail,
    loginPassword,
    setLoginPassword,
    loginError,
    loginLoading,
    setupForm,
    setSetupForm,
    setupAvailable,
    toggleSetupMode,
    setSetupError,
    setupError,
    setupLoading,
    apiError,
    setApiError,
    connectionLost,
    retryConnection,
    handleApiError,
    withAuth,
    handleLogin,
    handleSetup,
    handleLogout,
    handleResendVerification,
    selectOrganisation,
    createOrganisation,
    rotateWorkspaceJoinCode,
    toggleWorkspaceJoin,
  }
}
