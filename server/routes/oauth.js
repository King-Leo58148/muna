import { createHash, randomBytes, randomUUID } from 'node:crypto'
import rateLimit from 'express-rate-limit'
import { OAUTH_PROVIDERS, exchangeCodeForToken } from '../lib/oauth.js'

const STATE_COOKIE = 'muna.oauth'
const STATE_COOKIE_PATH = '/api/auth/oauth'
const STATE_TTL_MS = 10 * 60 * 1000

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function base64UrlSha256(value) {
  return createHash('sha256').update(value).digest('base64url')
}

function readCookie(req, name) {
  const header = req.get('cookie')
  if (!header) return ''
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index === -1) continue
    if (part.slice(0, index).trim() === name) {
      try {
        return decodeURIComponent(part.slice(index + 1).trim())
      } catch {
        return ''
      }
    }
  }
  return ''
}

/** Only same-site, path-relative destinations are allowed after sign-in, so the flow cannot be used as an open redirect. */
export function safeReturnTo(value) {
  if (typeof value !== 'string' || value.length > 500) return null
  if (!/^\/(?![/\\])[^\s\\]*$/.test(value)) return null
  return value
}

function defaultDestination(payload) {
  const org = payload.organisation || payload.organisations?.[0]
  if (org && ['Owner', 'Admin', 'Mentor'].includes(org.role)) return `/o/${encodeURIComponent(org.slug)}`
  if (org?.menteeId) return `/#/learner/${encodeURIComponent(org.menteeId)}`
  if (!org) return '/signup#sso=1'
  return '/#/learner'
}

/** Register OAuth 2.0 (authorization code + PKCE) sign-in for the configured providers. */
export function registerOAuthRoutes(router, { db, production, oauth, establishSession }) {
  const configured = oauth?.providers || {}
  const fetchImpl = oauth?.fetch || globalThis.fetch
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 40,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many sign-in attempts. Try again in 15 minutes.' },
  })

  function callbackUrl(req, provider) {
    const origin = oauth?.redirectOrigin || `${req.protocol}://${req.get('host')}`
    return `${origin}/api/auth/oauth/${provider}/callback`
  }

  function fail(res, message) {
    res.clearCookie(STATE_COOKIE, { path: STATE_COOKIE_PATH })
    res.redirect(302, `/login#oauth_error=${encodeURIComponent(message)}`)
  }

  router.get('/auth/oauth/providers', (req, res) => {
    res.json({
      providers: Object.keys(configured)
        .filter((key) => OAUTH_PROVIDERS[key])
        .map((key) => ({ id: key, label: OAUTH_PROVIDERS[key].label })),
    })
  })

  router.get('/auth/oauth/:provider/start', limiter, (req, res) => {
    const provider = req.params.provider
    const credentials = configured[provider]
    if (!OAUTH_PROVIDERS[provider] || !credentials) {
      fail(res, 'That sign-in provider is not enabled on this server.')
      return
    }
    const state = randomBytes(32).toString('base64url')
    const codeVerifier = randomBytes(48).toString('base64url')
    const returnTo = safeReturnTo(req.query.returnTo)
    const now = Date.now()
    db.prepare('DELETE FROM oauth_states WHERE expires_at <= ?').run(new Date(now).toISOString())
    db.prepare(`
      INSERT INTO oauth_states (state_hash, provider, code_verifier, return_to, expires_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(sha256(state), provider, codeVerifier, returnTo, new Date(now + STATE_TTL_MS).toISOString())

    // SameSite=Lax so the cookie survives the top-level redirect back from the provider; it binds the
    // callback to the browser that started the flow, which blocks login-CSRF.
    res.cookie(STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: 'lax',
      secure: production,
      maxAge: STATE_TTL_MS,
      path: STATE_COOKIE_PATH,
    })
    const definition = OAUTH_PROVIDERS[provider]
    const url = new URL(definition.authorizeUrl)
    url.search = new URLSearchParams({
      client_id: credentials.clientId,
      redirect_uri: callbackUrl(req, provider),
      response_type: 'code',
      scope: definition.scope,
      state,
      code_challenge: base64UrlSha256(codeVerifier),
      code_challenge_method: 'S256',
      ...definition.extraAuthorizeParams,
    }).toString()
    res.redirect(302, url.toString())
  })

  router.get('/auth/oauth/:provider/callback', limiter, async (req, res, next) => {
    const provider = req.params.provider
    const credentials = configured[provider]
    if (!OAUTH_PROVIDERS[provider] || !credentials) {
      fail(res, 'That sign-in provider is not enabled on this server.')
      return
    }
    if (typeof req.query.error === 'string') {
      fail(res, req.query.error === 'access_denied' ? 'Sign-in was cancelled.' : 'The provider could not complete sign-in.')
      return
    }
    const state = typeof req.query.state === 'string' ? req.query.state : ''
    const code = typeof req.query.code === 'string' ? req.query.code : ''
    const cookieState = readCookie(req, STATE_COOKIE)
    if (!state || !code || !cookieState || cookieState !== state) {
      fail(res, 'Your sign-in request expired or came from another browser. Please try again.')
      return
    }
    const stateRow = db.prepare('SELECT * FROM oauth_states WHERE state_hash = ?').get(sha256(state))
    db.prepare('DELETE FROM oauth_states WHERE state_hash = ?').run(sha256(state))
    if (!stateRow || stateRow.provider !== provider || Date.parse(stateRow.expires_at) <= Date.now()) {
      fail(res, 'Your sign-in request expired. Please try again.')
      return
    }

    let profile
    try {
      const accessToken = await exchangeCodeForToken(provider, credentials, {
        code,
        redirectUri: callbackUrl(req, provider),
        codeVerifier: stateRow.code_verifier,
      }, fetchImpl)
      profile = await OAUTH_PROVIDERS[provider].fetchProfile(accessToken, fetchImpl)
    } catch (error) {
      console.error(`OAuth ${provider} sign-in failed:`, error.message)
      fail(res, `We could not reach ${OAUTH_PROVIDERS[provider].label}. Please try again.`)
      return
    }
    if (!profile.subject || !profile.email) {
      fail(res, `${OAUTH_PROVIDERS[provider].label} did not share an email address for this account.`)
      return
    }
    if (!profile.emailVerified) {
      fail(res, `Verify your email address with ${OAUTH_PROVIDERS[provider].label} first, then try again.`)
      return
    }

    const linkTx = db.transaction(() => {
      const now = new Date().toISOString()
      const identity = db.prepare('SELECT user_id FROM oauth_identities WHERE provider = ? AND subject = ?').get(provider, profile.subject)
      if (identity) {
        return db.prepare('SELECT * FROM users WHERE id = ?').get(identity.user_id)
      }
      let user = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(profile.email)
      if (user) {
        if (!user.email_verified_at) {
          // Nobody had proven ownership of this address, so a password set on it may belong to someone else.
          // The provider has now proven ownership: revoke that password and any sessions it opened.
          db.prepare('UPDATE users SET email_verified_at = ?, password_hash = NULL WHERE id = ?').run(now, user.id)
          db.prepare('DELETE FROM sessions WHERE data LIKE ?').run(`%"id":${JSON.stringify(user.id)}%`)
          db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(user.id)
        }
      } else {
        const userId = `U-${randomUUID().slice(0, 8).toUpperCase()}`
        const name = (profile.name || profile.email.split('@')[0]).trim().slice(0, 120)
        db.prepare(`
          INSERT INTO users (id, email, name, password_hash, email_verified_at, created_at)
          VALUES (?, ?, ?, NULL, ?, ?)
        `).run(userId, profile.email, name, now, now)
      }
      user = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(profile.email)
      db.prepare(`
        INSERT INTO oauth_identities (provider, subject, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)
      `).run(provider, profile.subject, user.id, profile.email, now)
      return user
    })

    let user
    try {
      user = linkTx.immediate()
    } catch (error) {
      next(error)
      return
    }
    if (!user) {
      fail(res, 'This sign-in is linked to an account that no longer exists.')
      return
    }
    res.clearCookie(STATE_COOKIE, { path: STATE_COOKIE_PATH })
    establishSession(req, user, null, (error, payload) => {
      if (error) {
        next(error)
        return
      }
      res.redirect(302, stateRow.return_to || defaultDestination(payload))
    })
  })
}
