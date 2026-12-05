let activeOrganisationId = ''

export function setActiveOrganisationId(organisationId) {
  activeOrganisationId = organisationId || ''
}

export function getActiveOrganisationId() {
  return activeOrganisationId
}

const TRANSIENT_STATUSES = new Set([502, 503, 504])
const RETRYABLE_SERVER_STATUSES = new Set([500, 502, 503, 504])
const RETRY_DELAYS_MS = [350, 900]

export function isNetworkError(error) {
  return Boolean(error && (error.status === 0 || TRANSIENT_STATUSES.has(error.status) || error.transient))
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Turn an HTTP failure into a message a person can act on when the server did not send one. */
function fallbackMessage(status) {
  if (status === 401) return 'Your session has ended. Sign in again to continue.'
  if (status === 403) return 'You do not have permission to do that.'
  if (status === 404) return 'We could not find what you were looking for.'
  if (status === 413) return 'That is too large to upload. Try something smaller.'
  if (status === 429) return 'Too many attempts. Wait a few minutes and try again.'
  if (status >= 500) return 'The server ran into a problem. Please try again in a moment.'
  return 'The request could not be completed.'
}

async function apiRequest(path, { method = 'GET', body, csrfToken, organisationId, retryOnNetwork } = {}) {
  const headers = { Accept: 'application/json' }
  const orgId = organisationId !== undefined ? organisationId : activeOrganisationId
  if (orgId) headers['X-Organisation-Id'] = orgId
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken

  // Account sign-up, sign-in and invitation acceptance are safe to retry on a
  // dropped connection: the server rejects a duplicate signup and re-accepting
  // an invitation is idempotent, so a laggy network retries instead of failing.
  const authCriticalPost = method === 'POST' && /^(\/auth\/|\/invitations\/)/.test(path)
  const canRetry = retryOnNetwork ?? (method === 'GET' || method === 'HEAD' || authCriticalPost)
  const maxAttempts = canRetry ? RETRY_DELAYS_MS.length + 1 : 2

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    let response
    try {
      response = await fetch(`/api${path}`, {
        method,
        credentials: 'same-origin',
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch {
      if (canRetry && attempt < maxAttempts - 1) {
        await sleep(RETRY_DELAYS_MS[attempt])
        continue
      }
      const error = new Error('We could not reach Muna after several tries. Check your internet connection and try again.')
      error.status = 0
      error.payload = {}
      throw error
    }

    // A proxy or gateway may answer with HTML; never surface a JSON parse error to the user.
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      // Only trust a string message; hosts such as Vercel answer with `error: { code, message }` objects.
      const serverMessage = typeof payload.error === 'string' ? payload.error : ''
      const platformServerError = response.status >= 500 && !serverMessage
      const safeToRetry =
        (canRetry && RETRYABLE_SERVER_STATUSES.has(response.status))
        || response.status === 502
        || response.status === 503
        || (response.status === 500 && !serverMessage)
      if (attempt < maxAttempts - 1 && safeToRetry) {
        await sleep(RETRY_DELAYS_MS[attempt])
        continue
      }
      const backendMissing = response.status === 404 && !serverMessage
      const error = new Error(serverMessage || (backendMissing
        ? 'Muna\'s server is not reachable from this site right now. Please try again later.'
        : fallbackMessage(response.status)))
      error.status = response.status
      error.payload = payload
      error.transient = Boolean(platformServerError || TRANSIENT_STATUSES.has(response.status))
      error.field = typeof payload.field === 'string' ? payload.field : null
      throw error
    }
    return payload
  }

  const error = new Error('We could not reach Muna. Check your internet connection and try again.')
  error.status = 0
  error.payload = {}
  throw error
}

let csrfTokenRequest

export function requestCsrfToken() {
  if (!csrfTokenRequest) {
    csrfTokenRequest = apiRequest('/auth/csrf').catch((error) => {
      csrfTokenRequest = null
      throw error
    })
  }
  return csrfTokenRequest
}

export function cacheCsrfToken(token) {
  csrfTokenRequest = Promise.resolve({ csrfToken: token })
}

export function clearCsrfTokenCache() {
  csrfTokenRequest = null
}

/** Every question in the bank: the API pages at most 100 at a time, so keep reading until the last page. */
async function loadAllQuestions() {
  const first = await apiRequest('/questions?limit=100&page=1')
  const pages = first.pagination?.pages || 1
  const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => apiRequest(`/questions?limit=100&page=${i + 2}`)))
  return { questions: [first, ...rest].flatMap((page) => page.questions) }
}

export async function loadDashboardData() {
  const [questions, answers, flags, summary, mentees, assessments, membersData, invitationsData] = await Promise.all([
    loadAllQuestions(),
    apiRequest('/answers'),
    apiRequest('/flags'),
    apiRequest('/dashboard/summary'),
    apiRequest('/mentees'),
    apiRequest('/assessments'),
    apiRequest('/members'),
    apiRequest('/invitations'),
  ])
  return {
    questions: questions.questions,
    answers: answers.answers,
    flags: flags.flags,
    summary,
    mentees: mentees.mentees,
    assessments: assessments.assessments,
    organisation: membersData.organisation,
    members: membersData.members,
    invitations: invitationsData.invitations,
    pagination: {
      questions: questions.pagination,
      answers: answers.pagination,
      flags: flags.pagination,
      mentees: mentees.pagination,
      assessments: assessments.pagination,
    },
  }
}

export function loadResourcePage(resource, page = 1) {
  return apiRequest(`/${resource}?page=${encodeURIComponent(page)}`)
}

export default apiRequest
