import { useState } from 'react'
import Button from '../components/ui/Button'
import Input from '../components/ui/Input'
import Brand from '../components/ui/Brand'
import apiRequest, { requestCsrfToken } from '../dashboard/services/adminApi'

function readToken() {
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token')
    ?? new URLSearchParams(window.location.search).get('token') ?? ''
  // Keep the token out of history and referrers once read.
  if (token) window.history.replaceState(null, '', window.location.pathname)
  return token.trim()
}

/** /forgot-password asks for an email; /reset-password (with a token from the email) sets a new password. */
export default function PasswordReset({ mode }) {
  const [token] = useState(() => (mode === 'reset' ? readToken() : ''))
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [status, setStatus] = useState('idle') // idle | busy | done | error
  const [message, setMessage] = useState('')
  const [fieldError, setFieldError] = useState({})

  async function submit(event) {
    event.preventDefault()
    setFieldError({})
    setMessage('')
    if (mode === 'reset' && password !== confirm) {
      setFieldError({ confirm: 'Your passwords do not match.' })
      return
    }
    setStatus('busy')
    try {
      const { csrfToken } = await requestCsrfToken()
      if (mode === 'reset') {
        await apiRequest('/auth/reset-password', { method: 'POST', body: { token, password }, csrfToken })
        setMessage('Your password has been changed. You can log in with it now.')
      } else {
        await apiRequest('/auth/forgot-password', { method: 'POST', body: { email }, csrfToken })
        setMessage(`If ${email} has a Muna account, a reset link is on its way. It expires in 1 hour — check your spam folder too.`)
      }
      setStatus('done')
    } catch (error) {
      setStatus('error')
      setMessage(error.message)
      if (error.field) setFieldError({ [error.field]: error.message })
    }
  }

  const missingToken = mode === 'reset' && !token
  return (
    <main className="auth-page auth-page-single">
      <section className="auth-panel">
        <div className="auth-form-wrap login-form-wrap">
          <Brand className="auth-mobile-brand" />
          <p className="auth-eyebrow">Account recovery</p>
          <h2>{mode === 'reset' ? 'Choose a new password' : 'Forgot your password?'}</h2>
          <p className="auth-description">
            {mode === 'reset'
              ? 'Pick a password of at least 8 characters that you don’t use elsewhere.'
              : 'Enter the email you use for Muna and we’ll send you a link to reset your password.'}
          </p>

          {missingToken ? (
            <p className="auth-notice auth-notice-error" role="alert">
              This reset link is incomplete. Open the link from your email again, or <a href="/forgot-password">request a new one</a>.
            </p>
          ) : status === 'done' ? (
            <>
              <p className="auth-notice" role="status">{message}</p>
              <Button className="auth-submit" type="button" onClick={() => window.location.assign('/login')}>Back to log in</Button>
            </>
          ) : (
            <form className="auth-form" onSubmit={submit}>
              {mode === 'reset' ? (
                <>
                  <Input id="reset-password" label="New password" name="password" type="password" autoComplete="new-password"
                    value={password} onChange={(e) => setPassword(e.target.value)} error={fieldError.password} minLength={8} required />
                  <Input id="reset-confirm" label="Confirm new password" name="confirm" type="password" autoComplete="new-password"
                    value={confirm} onChange={(e) => setConfirm(e.target.value)} error={fieldError.confirm} required />
                </>
              ) : (
                <Input id="forgot-email" label="Email address" name="email" type="email" autoComplete="email" placeholder="you@example.com"
                  value={email} onChange={(e) => setEmail(e.target.value)} error={fieldError.email} required />
              )}
              {status === 'error' && !Object.keys(fieldError).length && (
                <p className="auth-notice auth-notice-error" role="alert">
                  {message} {mode === 'reset' && <a href="/forgot-password">Request a new link</a>}
                </p>
              )}
              <Button className="auth-submit" type="submit" disabled={status === 'busy'}>
                {status === 'busy' ? 'Please wait…' : mode === 'reset' ? 'Change password' : 'Send reset link'}
              </Button>
            </form>
          )}

          <p className="auth-switch">Remembered it? <a href="/login">Log in</a></p>
        </div>
      </section>
    </main>
  )
}
