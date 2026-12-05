import { useEffect, useState } from 'react'
import Button from '../components/ui/Button'
import Input from '../components/ui/Input'
import Brand from '../components/ui/Brand'
import SsoButtons from '../components/ui/SsoButtons'
import apiRequest, { cacheCsrfToken, requestCsrfToken } from '../dashboard/services/adminApi'
import { normalizeInvitationCode } from '../lib/invitationCode'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Client-side checks that mirror the server rules, so people see every problem before submitting. */
function validate({ role, name, email, password, organisation, invitationCode, ssoMode }) {
  const errors = {}
  if (!ssoMode) {
    if (!name.trim()) errors.name = 'Enter your full name.'
    else if (name.trim().length > 120) errors.name = 'Your name must be 120 characters or fewer.'
    if (!email.trim()) errors.email = 'Enter your email address.'
    else if (!EMAIL_PATTERN.test(email.trim())) errors.email = 'Enter a valid email address, like name@example.com.'
    if (!password) errors.password = 'Enter a password.'
    else if (password.length < 8) errors.password = 'Password must be at least 8 characters long.'
    else if (new TextEncoder().encode(password).length > 72) errors.password = 'Password must be no more than 72 bytes.'
  }
  if (role === 'mentor') {
    const orgName = organisation.trim()
    if (orgName.length < 2 || orgName.length > 120) errors.organisationName = 'Organisation name must be between 2 and 120 characters.'
  } else if (!invitationCode.trim()) {
    errors.invitationCode = 'Enter the invitation code from your mentor.'
  }
  return errors
}

export default function Signup() {
  const [ssoMode] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('sso') === '1')
  const [ssoUser, setSsoUser] = useState(null)
  const [role, setRole] = useState(
    new URLSearchParams(window.location.search).get('role') === 'mentee'
      ? 'mentee'
      : 'mentor',
  )
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [organisation, setOrganisation] = useState('')
  const [invitationCode, setInvitationCode] = useState('')
  const [notice, setNotice] = useState('')
  const [noticeIsError, setNoticeIsError] = useState(false)
  const [fieldErrors, setFieldErrors] = useState({})
  const [joinedResult, setJoinedResult] = useState(null)
  const [mentorSignupResult, setMentorSignupResult] = useState(null)
  const [submitting, setSubmitting] = useState(false)

  // After single sign-on, a person without a workspace finishes setup here without a password.
  useEffect(() => {
    if (!ssoMode) return undefined
    let active = true
    apiRequest('/auth/me')
      .then((data) => {
        if (!active) return
        if (data.organisations?.length) {
          window.location.assign('/login')
          return
        }
        setSsoUser(data.user)
      })
      .catch(() => {
        if (active) window.location.assign('/login')
      })
    return () => { active = false }
  }, [ssoMode])

  function clearFieldError(field) {
    setFieldErrors((current) => {
      if (!current[field]) return current
      const next = { ...current }
      delete next[field]
      return next
    })
  }

  function showError(message, field = null) {
    setNotice(message)
    setNoticeIsError(true)
    if (field) setFieldErrors({ [field]: message })
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    setNotice('')
    setNoticeIsError(false)
    setJoinedResult(null)
    setMentorSignupResult(null)

    const errors = validate({ role, name, email, password, organisation, invitationCode, ssoMode })
    setFieldErrors(errors)
    if (Object.keys(errors).length) {
      setNotice('Fix the highlighted fields and try again.')
      setNoticeIsError(true)
      return
    }

    setSubmitting(true)
    try {
      const { csrfToken } = await requestCsrfToken()

      if (role === 'mentor') {
        if (ssoMode) {
          const result = await apiRequest('/organisations', {
            method: 'POST',
            body: { name: organisation.trim() },
            csrfToken,
          })
          window.location.assign(`/o/${encodeURIComponent(result.organisation.slug)}`)
          return
        }
        const result = await apiRequest('/auth/signup', {
          method: 'POST',
          body: {
            name: name.trim(),
            email: email.trim(),
            password,
            organisationName: organisation.trim(),
          },
          csrfToken,
        })
        if (result.csrfToken) cacheCsrfToken(result.csrfToken)
        setMentorSignupResult(result)
        setNotice(result.emailSent === false
          ? `Workspace "${result.organisation.name}" created. The verification email could not be sent right now — you can resend it from the verification page.`
          : `A verification code has been sent to ${email.trim()}. Open your inbox (and the spam folder if it is not there) to verify your email address and activate "${result.organisation.name}".`)
        return
      }

      const token = normalizeInvitationCode(invitationCode)
      const result = await apiRequest(`/invitations/${encodeURIComponent(token)}/accept`, {
        method: 'POST',
        body: ssoMode ? { useSession: true } : { name: name.trim(), email: email.trim(), password },
        csrfToken,
      })
      if (ssoMode && result.menteeId) {
        window.location.assign(`/#/learner/${encodeURIComponent(result.menteeId)}`)
        return
      }
      setJoinedResult(result)
      const joined = result.alreadyMember
        ? `You are already an active ${result.member.role} in ${result.organisation.name}.`
        : `Welcome to ${result.organisation.name}! You joined as ${result.member.role}.`
      setNotice(result.emailVerificationRequired
        ? (result.emailSent === false
          ? `${joined} We could not send the verification email right now — you can resend it after logging in.`
          : `A verification code has been sent to ${email.trim()}. Verify your email address before opening assessments — check your inbox (and the spam folder if it is not there).`)
        : joined)
    } catch (error) {
      // An unknown, expired, revoked or used-up code is a problem with the code field itself.
      const field = error.field || (role === 'mentee' && [404, 410].includes(error.status) ? 'invitationCode' : null)
      showError(error?.message || 'Unable to create account right now.', field)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-story" aria-label="About Muna">
        <Brand className="auth-brand" />
        <div className="auth-story-content">
          <span className="auth-kicker">A better way to assess</span>
          <h1>Make room for every way of thinking.</h1>
          <p>
            Create meaningful assessments, bring your organisation together,
            and help learners show what they know.
          </p>
          <div className="auth-story-points">
            <span><i aria-hidden="true">01</i> Build beyond multiple choice</span>
            <span><i aria-hidden="true">02</i> Keep workspaces organised</span>
            <span><i aria-hidden="true">03</i> Give learners a calm place to focus</span>
          </div>
        </div>
        <p className="auth-story-footer">Thoughtful assessment starts here.</p>
      </section>

      <section className="auth-panel">
        <div className="auth-form-wrap">
          <Brand className="auth-mobile-brand" />
          <p className="auth-eyebrow">{ssoMode ? 'One more step' : 'Create your account'}</p>
          <h2>{ssoMode ? 'Finish setting up Muna' : 'Get started with Muna'}</h2>
          <p className="auth-description">
            {ssoMode && ssoUser
              ? `Signed in as ${ssoUser.email}. Create a workspace or join one with an invitation code.`
              : 'Choose how you’ll use Muna. You can belong to more than one organisation.'}
          </p>

          {!ssoMode && <SsoButtons divider="or sign up with email" />}

          <fieldset className="role-picker">
            <legend>I’m joining as a</legend>
            <label className={role === 'mentor' ? 'role-option selected' : 'role-option'}>
              <input
                type="radio"
                name="role"
                value="mentor"
                checked={role === 'mentor'}
                onChange={() => { setRole('mentor'); setFieldErrors({}); setNotice('') }}
              />
              <span className="role-option-title">Mentor</span>
              <span className="role-option-caption">Create an organisation</span>
            </label>
            <label className={role === 'mentee' ? 'role-option selected' : 'role-option'}>
              <input
                type="radio"
                name="role"
                value="mentee"
                checked={role === 'mentee'}
                onChange={() => { setRole('mentee'); setFieldErrors({}); setNotice('') }}
              />
              <span className="role-option-title">Mentee</span>
              <span className="role-option-caption">Join with an invitation</span>
            </label>
          </fieldset>

          <form className="auth-form" onSubmit={handleSubmit} noValidate>
            {!ssoMode && (
              <>
                <Input
                  id="full-name"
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
                  id="signup-email"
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
                  id="signup-password"
                  label="Password"
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  placeholder="At least 8 characters"
                  hint="Use at least 8 characters."
                  value={password}
                  onChange={(event) => { setPassword(event.target.value); clearFieldError('password') }}
                  error={fieldErrors.password}
                  required
                />
              </>
            )}

            {role === 'mentor' ? (
              <Input
                id="organisation-name"
                label="Organisation name"
                name="organisation"
                autoComplete="organization"
                placeholder="e.g. Acme Academy"
                maxLength={120}
                value={organisation}
                onChange={(event) => { setOrganisation(event.target.value); clearFieldError('organisationName') }}
                error={fieldErrors.organisationName}
                required
              />
            ) : (
              <Input
                id="invitation-code"
                label="Invitation code or Workspace ID"
                name="invitation"
                placeholder="Paste invitation code, Workspace ID (e.g. ORG-...), or link"
                value={invitationCode}
                onChange={(event) => { setInvitationCode(event.target.value); clearFieldError('invitationCode') }}
                error={fieldErrors.invitationCode}
                required
              />
            )}

            {notice && (
              <p className={`auth-notice${noticeIsError ? ' auth-notice-error' : ''}`} role={noticeIsError ? 'alert' : 'status'}>
                {notice}
              </p>
            )}

            <Button type="submit" disabled={submitting || (ssoMode && !ssoUser)}>
              {submitting
                ? (ssoMode ? 'Setting up...' : 'Creating account...')
                : role === 'mentor'
                  ? 'Create workspace'
                  : 'Join workspace'}
            </Button>
          </form>

          {mentorSignupResult && mentorSignupResult.emailSent !== false && (
            <p className="auth-switch" role="status">
              Check <strong>{email.trim()}</strong> for the verification code, then
              {' '}<a href={mentorSignupResult.verificationToken
                ? `/verify-email#token=${encodeURIComponent(mentorSignupResult.verificationToken)}`
                : '/verify-email'}>
                open the verification page
              </a> to enter it.
            </p>
          )}
          {mentorSignupResult && mentorSignupResult.emailSent === false && (
            <p className="auth-switch">
              <a href={mentorSignupResult.verificationToken
                ? `/verify-email#token=${encodeURIComponent(mentorSignupResult.verificationToken)}`
                : '/verify-email'}>
                Open verification page to resend
              </a>
            </p>
          )}
          {joinedResult?.emailVerificationRequired && (
            <p className="auth-switch" role="status">
              Check <strong>{email.trim()}</strong> for the verification code.{' '}
              <a href={joinedResult.verificationToken ? `/verify-email#token=${encodeURIComponent(joinedResult.verificationToken)}` : '/verify-email'}>
                Open the verification page
              </a> to verify your email.
            </p>
          )}
          {joinedResult && (
            <p className="auth-switch">
              <a href="/login">Log in to continue</a>
            </p>
          )}

          {!ssoMode && (
            <p className="auth-switch">
              Already have an account? <a href="/login">Log in</a>
            </p>
          )}
        </div>
      </section>
    </main>
  )
}
