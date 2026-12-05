import { useEffect, useState } from 'react'
import Button from '../components/ui/Button'
import Input from '../components/ui/Input'
import Brand from '../components/ui/Brand'
import SsoButtons from '../components/ui/SsoButtons'
import apiRequest, { requestCsrfToken } from '../dashboard/services/adminApi'

export default function InviteAccept({ token }) {
  const [status, setStatus] = useState('loading') // 'loading' | 'ready' | 'error' | 'accepted'
  const [invitation, setInvitation] = useState(null)
  const [csrfToken, setCsrfToken] = useState('')
  const [loadError, setLoadError] = useState('')
  const [submitError, setSubmitError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [acceptedResult, setAcceptedResult] = useState(null)
  const [sessionUser, setSessionUser] = useState(null)
  const [fieldErrors, setFieldErrors] = useState({})
  const [signInRequired, setSignInRequired] = useState(false)
  const returnPath = `/invite/${encodeURIComponent(token)}`

  useEffect(() => {
    let active = true
    async function load() {
      setStatus('loading')
      setLoadError('')
      setSubmitError('')
      try {
        if (!token) throw new Error('This invitation link is incomplete. Ask your mentor to send it again.')
        const [{ csrfToken: nextCsrf }, preview, me] = await Promise.all([
          requestCsrfToken(),
          apiRequest(`/invitations/${encodeURIComponent(token)}`),
          apiRequest('/auth/me').catch(() => null),
        ])
        if (!active) return
        setCsrfToken(nextCsrf)
        setSessionUser(me?.user || null)
        setInvitation(preview.invitation)
        setStatus('ready')
      } catch (error) {
        if (!active) return
        setLoadError(error.message)
        setStatus('error')
      }
    }
    load()
    return () => { active = false }
  }, [token])

  function validateForm() {
    const errors = {}
    if (!name.trim()) errors.name = 'Enter your full name.'
    else if (name.trim().length > 120) errors.name = 'Your name must be 120 characters or fewer.'
    if (!email.trim()) errors.email = 'Enter your email address.'
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errors.email = 'Enter a valid email address, like name@example.com.'
    if (!password) errors.password = 'Enter a password.'
    else if (password.length < 8) errors.password = 'Password must be at least 8 characters long.'
    return errors
  }

  async function accept(body) {
    setSubmitError('')
    setSignInRequired(false)
    setSubmitting(true)
    try {
      const result = await apiRequest(`/invitations/${encodeURIComponent(token)}/accept`, {
        method: 'POST',
        body,
        csrfToken,
      })
      setAcceptedResult(result)
      setStatus('accepted')
    } catch (error) {
      setSubmitError(error.message)
      if (error.field) setFieldErrors({ [error.field]: error.message })
      if (error.payload?.state === 'SignInRequired') setSignInRequired(true)
    } finally {
      setSubmitting(false)
    }
  }

  async function handleAccept(event) {
    event.preventDefault()
    const errors = validateForm()
    setFieldErrors(errors)
    if (Object.keys(errors).length) {
      setSubmitError('Fix the highlighted fields and try again.')
      return
    }
    await accept({ name: name.trim(), email: email.trim(), password })
  }

  function clearFieldError(field) {
    setFieldErrors((current) => {
      if (!current[field]) return current
      const next = { ...current }
      delete next[field]
      return next
    })
  }

  return (
    <main className="auth-page">
      <section className="auth-story" aria-label="About Muna">
        <Brand className="auth-brand" />
        <div className="auth-story-content">
          <span className="auth-kicker">Organisation invitation</span>
          <h1>Join your workspace on Muna.</h1>
          <p>
            Review who invited you and your assigned role before accepting membership.
          </p>
          <div className="auth-story-points">
            <span><i aria-hidden="true">01</i> Membership is scoped to this organisation</span>
            <span><i aria-hidden="true">02</i> Clear assessment rules before you begin</span>
            <span><i aria-hidden="true">03</i> Your progress stays synced with the workspace</span>
          </div>
        </div>
        <p className="auth-story-footer">Thoughtful assessment starts here.</p>
      </section>

      <section className="auth-panel">
        <div className="auth-form-wrap">
          <Brand className="auth-mobile-brand" />

          {status === 'loading' && (
            <>
              <p className="auth-eyebrow">Checking invitation</p>
              <h2>Verifying your invite…</h2>
              <p className="auth-description">One moment while we validate this invitation with the workspace.</p>
            </>
          )}

          {status === 'error' && (
            <>
              <p className="auth-eyebrow">Invitation unavailable</p>
              <h2>This invitation can&apos;t be used</h2>
              <p className="auth-notice" role="alert">{loadError}</p>
              <a className="auth-home-link" href="/">Back to Muna home</a>
            </>
          )}

          {status === 'ready' && invitation && (
            <>
              <p className="auth-eyebrow">{invitation.type === 'workspace' ? 'Workspace invite' : 'You\u2019re invited'}</p>
              <h2>Join {invitation.organisationName}</h2>
              <p className="auth-description">
                {invitation.type === 'workspace' ? (
                  <>Joining via the <strong>{invitation.organisationName}</strong> Workspace ID as a <strong>{invitation.role}</strong>.</>
                ) : (
                  <>
                    Invited by <strong>{invitation.inviterName}</strong> as a <strong>{invitation.role}</strong>.
                    {invitation.requiresEmailMatch && invitation.emailHint
                      ? ` Use ${invitation.emailHint} to accept.`
                      : ''}
                  </>
                )}
              </p>

              {sessionUser && (
                <div className="auth-form">
                  <Button className="auth-submit" type="button" disabled={submitting} onClick={() => accept({ useSession: true })}>
                    {submitting ? 'Accepting…' : `Accept as ${sessionUser.email}`}
                  </Button>
                  {submitError && <p className="auth-notice auth-notice-error" role="alert">{submitError}</p>}
                  <p className="auth-description">Not you? <a className="auth-inline-link" href={`/login?returnTo=${encodeURIComponent(returnPath)}`}>Sign in with a different account</a>.</p>
                </div>
              )}

              {!sessionUser && <SsoButtons returnTo={returnPath} divider="or create an account with email" />}

              {!sessionUser && (
              <form className="auth-form" onSubmit={handleAccept} noValidate>
                <Input
                  id="invite-name"
                  label="Full name"
                  name="name"
                  autoComplete="name"
                  placeholder="Your name"
                  maxLength={120}
                  value={name}
                  onChange={(event) => { setName(event.target.value); clearFieldError('name') }}
                  error={fieldErrors.name}
                  required
                />
                <Input
                  id="invite-email"
                  label="Email address"
                  name="email"
                  type="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(event) => { setEmail(event.target.value); clearFieldError('email') }}
                  error={fieldErrors.email}
                  required
                />
                <Input
                  id="invite-password"
                  label="Password"
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  placeholder="At least 8 characters"
                  hint="New accounts need at least 8 characters. Existing accounts must enter their current password."
                  value={password}
                  onChange={(event) => { setPassword(event.target.value); clearFieldError('password') }}
                  error={fieldErrors.password}
                  required
                />
                {submitError && !Object.keys(fieldErrors).length && <p className="auth-notice auth-notice-error" role="alert">{submitError}</p>}
                {signInRequired && (
                  <a className="auth-home-link" href={`/login?returnTo=${encodeURIComponent(returnPath)}`}>Sign in to accept this invitation</a>
                )}
                <Button className="auth-submit" type="submit" disabled={submitting}>
                  {submitting ? 'Accepting…' : `Accept invitation as ${invitation.role}`}
                </Button>
              </form>
              )}
              <a className="auth-home-link" href="/">Back to Muna home</a>
            </>
          )}

          {status === 'accepted' && acceptedResult && (
            <>
              <p className="auth-eyebrow">Membership confirmed</p>
              <h2>Welcome to {acceptedResult.organisation.name}</h2>
              <p className="auth-notice" role="status">
                {acceptedResult.alreadyMember
                  ? `You are already an active ${acceptedResult.member.role} in ${acceptedResult.organisation.name}.`
                  : `You joined ${acceptedResult.organisation.name} as ${acceptedResult.member.role}.`}
              </p>
              {acceptedResult.emailVerificationRequired && (
                <p className="auth-notice" role="status">
                  {acceptedResult.emailSent === false
                    ? 'We could not send your verification email. Log in and choose “Resend verification email”.'
                    : 'Check your inbox and verify your email address before opening assessments.'}
                </p>
              )}
              {acceptedResult.verificationToken && (
                <a className="auth-home-link" href={`/verify-email#token=${encodeURIComponent(acceptedResult.verificationToken)}`}>
                  Verify your email (development link)
                </a>
              )}
              {acceptedResult.menteeId && (
                <a className="auth-home-link" href={`/#/learner/${encodeURIComponent(acceptedResult.menteeId)}`}>
                  Open assigned assessments
                </a>
              )}
              {!sessionUser && <a className="auth-home-link" href="/login">Log in to continue</a>}
            </>
          )}
        </div>
      </section>
    </main>
  )
}
