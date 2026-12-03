import { useEffect, useState } from 'react'

function ProviderIcon({ id }) {
  if (id === 'google') {
    return (
      <svg viewBox="0 0 18 18" aria-hidden="true">
        <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z" />
        <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z" />
        <path fill="#FBBC05" d="M3.97 10.72A5.4 5.4 0 0 1 3.68 9c0-.6.1-1.18.29-1.72V4.95H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.05l3.01-2.33z" />
        <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z" />
      </svg>
    )
  }
  if (id === 'github') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path fill="currentColor" d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.33c-2.23.48-2.7-1.08-2.7-1.08-.36-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.72 1.22 1.88.87 2.34.66.07-.52.28-.87.5-1.07-1.78-.2-3.65-.89-3.65-3.95 0-.87.31-1.59.83-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.03 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.28.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 8 0z" />
      </svg>
    )
  }
  return null
}

async function loadProviders(attempts = 2) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const response = await fetch('/api/auth/oauth/providers', { credentials: 'same-origin' })
      if (response.ok) {
        const payload = await response.json()
        return new Set((payload.providers || []).map((provider) => provider.id))
      }
    } catch { /* retry */ }
  }
  return null // unreachable
}

const PROVIDERS = [
  { id: 'google', label: 'Google' },
  { id: 'github', label: 'GitHub' },
]

/**
 * "Continue with Google / GitHub" buttons. They are always shown; a provider the server has not switched on
 * (or a server that cannot be reached) explains itself on click instead of opening a broken page.
 */
export default function SsoButtons({ returnTo = '', divider = 'or' }) {
  const [enabled, setEnabled] = useState(null) // null = checking or unreachable, otherwise a Set of provider ids
  const [message, setMessage] = useState('')

  useEffect(() => {
    let active = true
    loadProviders().then((set) => { if (active) setEnabled(set) })
    return () => { active = false }
  }, [])

  const query = returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ''
  async function handleClick(event, provider) {
    if (enabled?.has(provider.id)) return
    event.preventDefault()
    const href = event.currentTarget.href
    // The first check can fail while the server wakes up, so ask again before giving up.
    const current = enabled || await loadProviders()
    if (current) setEnabled(current)
    if (current?.has(provider.id)) {
      window.location.assign(href)
      return
    }
    setMessage(current
      ? `${provider.label} sign-in hasn't been switched on for this site yet. Use your email and password for now.`
      : 'Google and GitHub sign-in need Muna\'s server, which is not reachable from this site right now. Please try again later.')
  }

  return (
    <>
      <div className="auth-sso">
        {PROVIDERS.map((provider) => (
          <a
            key={provider.id}
            className="auth-sso-button"
            href={`/api/auth/oauth/${provider.id}/start${query}`}
            onClick={(event) => handleClick(event, provider)}
          >
            <ProviderIcon id={provider.id} />
            Continue with {provider.label}
          </a>
        ))}
        {message && <p className="auth-notice" role="status">{message}</p>}
      </div>
      {divider && <div className="auth-divider" role="separator">{divider}</div>}
    </>
  )
}
