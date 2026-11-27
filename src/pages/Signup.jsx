import { useState } from 'react'
import Button from '../components/ui/Button'
import Input from '../components/ui/Input'
import Brand from '../components/ui/Brand'
import apiRequest, { cacheCsrfToken, requestCsrfToken } from '../dashboard/services/adminApi'

export default function Signup() {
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
  const [joinedResult, setJoinedResult] = useState(null)
  const [mentorSignupResult, setMentorSignupResult] = useState(null)
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = async (event) => {
    event.preventDefault()
    setNotice('')
    setJoinedResult(null)
    setMentorSignupResult(null)
    setSubmitting(true)

    try {
      const { csrfToken } = await requestCsrfToken()

      if (role === 'mentor') {
        const result = await apiRequest('/auth/signup', {
          method: 'POST',
          body: {
            name,
            email,
            password,
            organisationName: organisation,
          },
          csrfToken,
        })
        if (result.csrfToken) cacheCsrfToken(result.csrfToken)
        setMentorSignupResult(result)
        setNotice(result.emailSent === false
          ? `Workspace "${result.organisation.name}" created. The verification email could not be sent. Open the verification page to resend it.`
          : `Workspace "${result.organisation.name}" created. Verify your email address to activate it.`)
        return
      }

      const token = invitationCode.trim()
      if (!token) {
        setNotice('Enter the invitation code from your mentor.')
        return
      }

      const result = await apiRequest(`/invitations/${encodeURIComponent(token)}/accept`, {
        method: 'POST',
        body: { name, email, password },
        csrfToken,
      })
      if (result.csrfToken) cacheCsrfToken(result.csrfToken)
      setJoinedResult(result)
      setNotice(
        result.alreadyMember
          ? `You are already an active ${result.member.role} in ${result.organisation.name}.`
          : `Welcome to ${result.organisation.name}! Joined as ${result.member.role}.`,
      )
    } catch (error) {
      setNotice(error?.message || 'Unable to create account right now.')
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
          <p className="auth-eyebrow">Create your account</p>
          <h2>Get started with Muna</h2>
          <p className="auth-description">Choose how you’ll use Muna. You can belong to more than one organisation.</p>

          <fieldset className="role-picker">
            <legend>I’m joining as a</legend>
            <label className={role === 'mentor' ? 'role-option selected' : 'role-option'}>
              <input
                type="radio"
                name="role"
                value="mentor"
                checked={role === 'mentor'}
                onChange={() => setRole('mentor')}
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
                onChange={() => setRole('mentee')}
              />
              <span className="role-option-title">Mentee</span>
              <span className="role-option-caption">Join with an invitation</span>
            </label>
          </fieldset>

          <form className="auth-form" onSubmit={handleSubmit}>
            <Input
              id="full-name"
              label="Full name"
              name="name"
              autoComplete="name"
              placeholder="Your name"
              value={name}
              onChange={(event) => setName(event.target.value)}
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
              onChange={(event) => setEmail(event.target.value)}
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
              onChange={(event) => setPassword(event.target.value)}
              required
            />

            {role === 'mentor' ? (
              <Input
                id="organisation-name"
                label="Organisation name"
                name="organisation"
                autoComplete="organization"
                placeholder="e.g. Acme Academy"
                value={organisation}
                onChange={(event) => setOrganisation(event.target.value)}
                required
              />
            ) : (
              <Input
                id="invitation-code"
                label="Invitation code"
                name="invitation"
                placeholder="Paste your invitation code"
                value={invitationCode}
                onChange={(event) => setInvitationCode(event.target.value)}
                required
              />
            )}

            {notice && (
              <p className="auth-notice" role="status">
                {notice}
              </p>
            )}

            <Button type="submit" disabled={submitting}>
              {submitting
                ? 'Creating account...'
                : role === 'mentor'
                  ? 'Create workspace'
                  : 'Join workspace'}
            </Button>
          </form>

          {mentorSignupResult && (
            <p className="auth-switch">
              <a href={mentorSignupResult.verificationToken
                ? `/verify-email#token=${encodeURIComponent(mentorSignupResult.verificationToken)}`
                : '/verify-email'}>
                Open verification page
              </a>
            </p>
          )}
          {joinedResult && (
            <p className="auth-switch">
              <a href="/login">Log in to continue</a>
            </p>
          )}

          <p className="auth-switch">
            Already have an account? <a href="/login">Log in</a>
          </p>
        </div>
      </section>
    </main>
  )
}
