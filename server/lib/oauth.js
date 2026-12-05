import process from 'node:process'

const HTTP_TIMEOUT_MS = 10000

/** Provider endpoints and profile mapping. Each provider must return an email the provider has verified. */
export const OAUTH_PROVIDERS = {
  google: {
    label: 'Google',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile',
    extraAuthorizeParams: { prompt: 'select_account' },
    async fetchProfile(accessToken, fetchImpl) {
      const info = await getJson(fetchImpl, 'https://openidconnect.googleapis.com/v1/userinfo', accessToken)
      return {
        subject: String(info.sub || ''),
        email: typeof info.email === 'string' ? info.email.toLowerCase() : '',
        emailVerified: info.email_verified === true || info.email_verified === 'true',
        name: typeof info.name === 'string' ? info.name : '',
      }
    },
  },
  github: {
    label: 'GitHub',
    authorizeUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    scope: 'read:user user:email',
    extraAuthorizeParams: { allow_signup: 'true' },
    async fetchProfile(accessToken, fetchImpl) {
      const user = await getJson(fetchImpl, 'https://api.github.com/user', accessToken)
      const emails = await getJson(fetchImpl, 'https://api.github.com/user/emails', accessToken)
      const primary = Array.isArray(emails) ? emails.find((entry) => entry?.primary && entry?.verified) : null
      return {
        subject: String(user.id || ''),
        email: typeof primary?.email === 'string' ? primary.email.toLowerCase() : '',
        emailVerified: Boolean(primary),
        name: typeof user.name === 'string' && user.name ? user.name : (typeof user.login === 'string' ? user.login : ''),
      }
    },
  },
}

async function getJson(fetchImpl, url, accessToken) {
  const response = await fetchImpl(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      'User-Agent': 'Muna-Assessment-Platform',
    },
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`Profile request failed with status ${response.status}`)
  return response.json()
}

/** Exchange an authorization code (with its PKCE verifier) for an access token. */
export async function exchangeCodeForToken(provider, { clientId, clientSecret }, { code, redirectUri, codeVerifier }, fetchImpl) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    client_secret: clientSecret,
    code_verifier: codeVerifier,
  })
  const response = await fetchImpl(OAUTH_PROVIDERS[provider].tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok || typeof payload.access_token !== 'string' || !payload.access_token) {
    throw new Error(`Token exchange failed with status ${response.status}`)
  }
  return payload.access_token
}

/**
 * Read OAuth client credentials from the environment. A provider is enabled only when both its client id and
 * secret are set. `OAUTH_REDIRECT_ORIGIN` (or `APP_ORIGIN`) pins the callback origin; otherwise the request origin is used.
 */
export function oauthConfigFromEnv(env = process.env) {
  const providers = {}
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    providers.google = { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }
  }
  if (env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) {
    providers.github = { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET }
  }
  const redirectOrigin = (env.OAUTH_REDIRECT_ORIGIN || env.APP_ORIGIN || '').replace(/\/+$/, '') || null
  return { providers, redirectOrigin }
}
