let activeOrganisationId = ''

export function setActiveOrganisationId(organisationId) {
  activeOrganisationId = organisationId || ''
}

export function getActiveOrganisationId() {
  return activeOrganisationId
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

async function apiRequest(path, { method = 'GET', body, csrfToken, organisationId } = {}) {
  const headers = { Accept: 'application/json' }
  const orgId = organisationId !== undefined ? organisationId : activeOrganisationId
  if (orgId) headers['X-Organisation-Id'] = orgId
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken
  let response
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    const error = new Error('We could not reach Muna. Check your internet connection and try again.')
    error.status = 0
    error.payload = {}
    throw error
  }
  // A proxy or gateway may answer with HTML; never surface a JSON parse error to the user.
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    // Only trust a string message; hosts such as Vercel answer with `error: { code, message }` objects.
    const serverMessage = typeof payload.error === 'string' ? payload.error : ''
    const backendMissing = response.status === 404 && typeof payload.error !== 'string'
    const error = new Error(serverMessage || (backendMissing
      ? 'Muna\'s server is not reachable from this site right now. Please try again later.'
      : fallbackMessage(response.status)))
    error.status = response.status
    error.payload = payload
    error.field = typeof payload.field === 'string' ? payload.field : null
    throw error
  }
  return payload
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

export async function loadDashboardData() {
  const [questions, answers, flags, summary, mentees, assessments, membersData, invitationsData] = await Promise.all([
    apiRequest('/questions'),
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
