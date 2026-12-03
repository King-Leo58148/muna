import { useEffect, useRef, useState } from 'react'
import Button from '../components/ui/Button'
import Input from '../components/ui/Input'
import Brand from '../components/ui/Brand'
import apiRequest, { requestCsrfToken } from '../dashboard/services/adminApi'

export default function VerifyEmail() {
  const [token, setToken] = useState(() => {
    const fragmentToken = new URLSearchParams(window.location.hash.slice(1)).get('token')
    return (fragmentToken ?? new URLSearchParams(window.location.search).get('token') ?? '').trim()
  })
  const [status, setStatus] = useState('idle')
  const [message, setMessage] = useState('')
  const [resending, setResending] = useState(false)
  const [devToken, setDevToken] = useState('')
  const [activeOrgSlug, setActiveOrgSlug] = useState('')

  const handleSubmit = async (event) => {
    event?.preventDefault()
    const cleanToken = token.trim()
    if (!cleanToken) {
      setStatus('error')
      setMessage('Enter the verification token sent to your email.')
      return
    }
    setStatus('verifying')
    setMessage('')
    try {
      const { csrfToken } = await requestCsrfToken()
      await apiRequest('/auth/verify-email', {
        method: 'POST',
        body: { token: cleanToken },
        csrfToken,
      })
      let slug = ''
      try {
        const me = await apiRequest('/auth/me')
        if (me?.organisation?.slug && ['Owner', 'Admin', 'Mentor'].includes(me.organisation.role)) {
          slug = me.organisation.slug
        }
      } catch {
        // Not signed in yet.
      }
      window.history.replaceState(null, '', window.location.pathname)
      setActiveOrgSlug(slug)
      setStatus('verified')
      setMessage('Your email address is verified. You can now access your workspace.')
    } catch (error) {
      setStatus('error')
      setMessage(error.message)
    }
  }

  const autoSubmitted = useRef(false)
  useEffect(() => {
    // A link from the email carries the token, so verify straight away instead of waiting for a click.
    if (token && !autoSubmitted.current) {
      autoSubmitted.current = true
      handleSubmit()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleResend = async () => {
    setResending(true)
    setMessage('')
    setDevToken('')
    try {
      const { csrfToken } = await requestCsrfToken()
      const data = await apiRequest('/auth/resend-verification', { method: 'POST', csrfToken })
      if (data.alreadyVerified) {
        setStatus('verified')
        setMessage('Your email address is already verified.')
      } else {
        setStatus('idle')
        setMessage('A new verification code has been sent to your email address. It may take a minute to arrive — check the spam folder if you do not see it.')
        if (data.verificationToken) setDevToken(data.verificationToken)
      }
    } catch (error) {
      setStatus('error')
      setMessage(error.message)
    } finally {
      setResending(false)
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-story" aria-label="About Muna">
        <Brand className="auth-brand" />
        <div className="auth-story-content">
          <span className="auth-kicker">Verify your email</span>
          <h1>Confirm your workspace identity.</h1>
          <p>
            Verifying your email unlocks organisation creation, invitations,
            and assessment delivery across your workspaces.
          </p>
          <div className="auth-story-points">
            <span><i aria-hidden="true">01</i> Protects your organisation workspace</span>
            <span><i aria-hidden="true">02</i> Enables team invitations and roles</span>
            <span><i aria-hidden="true">03</i> Takes less than a minute</span>
          </div>
        </div>
        <p className="auth-story-footer">Thoughtful assessment starts here.</p>
      </section>

      <section className="auth-panel">
        <div className="auth-form-wrap login-form-wrap">
          <Brand className="auth-mobile-brand" />
          <p className="auth-eyebrow">Email verification</p>
          <h2>Verify your email</h2>
          <p className="auth-description">
            {status === 'verifying'
              ? 'Verifying your token…'
              : 'We sent a verification code to your email address. Open the email and paste the code below.'}
          </p>

          {status !== 'verified' ? (
            <form className="auth-form" onSubmit={handleSubmit}>
              <Input
                id="verify-token"
                label="Verification code"
                name="token"
                placeholder="Paste the code from your email"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                required
              />
              {message && <p className="auth-notice" role="status">{message}</p>}
              {devToken && (
                <a className="auth-home-link" href={`/verify-email?token=${encodeURIComponent(devToken)}`}>
                  Verify now with issued token
                </a>
              )}
              <Button className="auth-submit" type="submit" disabled={resending || status === 'verifying'}>
                {status === 'verifying' ? 'Verifying…' : 'Verify email'}
              </Button>
              <Button
                className="auth-submit"
                type="button"
                variant="secondary"
                disabled={resending || status === 'verifying'}
                onClick={handleResend}
              >
                {resending ? 'Sending…' : 'Resend verification email'}
              </Button>
            </form>
          ) : (
            <div className="auth-form">
              <p className="auth-notice" role="status">{message}</p>
              <a
                className="auth-home-link"
                href={activeOrgSlug ? `/o/${encodeURIComponent(activeOrgSlug)}` : '/login'}
              >
                {activeOrgSlug ? 'Open your workspace' : 'Continue to log in'}
              </a>
            </div>
          )}

          <p className="auth-switch">
            Need to switch accounts? <a href="/login">Log in</a>
          </p>
          <a className="auth-home-link" href="/">Back to Muna home</a>
        </div>
      </section>
    </main>
  )
}
