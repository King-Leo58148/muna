import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootstrapAdmin, createTestContext } from './helpers.js'
import { safeReturnTo } from '../routes/oauth.js'

/** Fake Google endpoints: the profile returned is whatever the test puts in `profile.current`. */
function fakeGoogle(profile) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
      const body = new URLSearchParams(init.body.toString())
      if (body.get('code') !== 'good-code' || !body.get('code_verifier')) {
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
      }
      return new Response(JSON.stringify({ access_token: 'token-123', token_type: 'Bearer' }), { status: 200 })
    }
    if (String(url).startsWith('https://openidconnect.googleapis.com/v1/userinfo')) {
      return new Response(JSON.stringify(profile.current), { status: 200 })
    }
    return new Response('{}', { status: 404 })
  }
  return { fetchImpl, calls }
}

async function startFlow(client, returnTo) {
  const start = await client.get(`/api/auth/oauth/google/start${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ''}`)
  assert.equal(start.status, 302)
  const location = new URL(start.headers.location)
  return { location, state: location.searchParams.get('state') }
}

test('OAuth sign-in uses PKCE and browser-bound state, links verified emails, and cannot be used for takeover or open redirects', async () => {
  const profile = { current: { sub: 'g-1', email: 'Lena@Example.test', email_verified: true, name: 'Lena Park' } }
  const { fetchImpl } = fakeGoogle(profile)
  const { db, agent } = createTestContext({
    oauth: { providers: { google: { clientId: 'cid', clientSecret: 'secret' } }, fetch: fetchImpl },
  })

  const providers = await agent().get('/api/auth/oauth/providers')
  assert.deepEqual(providers.body.providers, [{ id: 'google', label: 'Google' }])
  const disabled = await agent().get('/api/auth/oauth/github/start')
  assert.equal(disabled.status, 302)
  assert.match(disabled.headers.location, /^\/login#oauth_error=/)

  // Start: PKCE S256 challenge, state, and a Lax state cookie scoped to the OAuth path
  const client = agent()
  const { location, state } = await startFlow(client, '/#/learner')
  assert.equal(location.origin + location.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256')
  assert.ok(location.searchParams.get('code_challenge'))
  assert.match(location.searchParams.get('redirect_uri'), /\/api\/auth\/oauth\/google\/callback$/)

  // A callback from a different browser (no state cookie) is refused: blocks login-CSRF
  const foreign = await agent().get(`/api/auth/oauth/google/callback?code=good-code&state=${state}`)
  assert.match(foreign.headers.location, /oauth_error=/)

  const callback = await client.get(`/api/auth/oauth/google/callback?code=good-code&state=${state}`)
  assert.equal(callback.status, 302)
  assert.equal(callback.headers.location, '/#/learner')
  const me = await client.get('/api/auth/me')
  assert.equal(me.status, 200)
  assert.equal(me.body.user.email, 'lena@example.test')
  assert.equal(me.body.user.emailVerified, true)
  assert.equal(db.prepare('SELECT password_hash FROM users WHERE email = ?').get('lena@example.test').password_hash, null)

  // State is single-use
  const replay = await client.get(`/api/auth/oauth/google/callback?code=good-code&state=${state}`)
  assert.match(replay.headers.location, /oauth_error=/)

  // Open redirects are dropped
  assert.equal(safeReturnTo('//evil.example'), null)
  assert.equal(safeReturnTo('https://evil.example'), null)
  assert.equal(safeReturnTo('/\\evil.example'), null)
  assert.equal(safeReturnTo('/invite/MUNA-abc'), '/invite/MUNA-abc')
  const evilClient = agent()
  const evil = await startFlow(evilClient, '//evil.example/steal')
  const evilCallback = await evilClient.get(`/api/auth/oauth/google/callback?code=good-code&state=${evil.state}`)
  assert.ok(evilCallback.headers.location.startsWith('/'), 'never redirects off-site')
  assert.ok(!evilCallback.headers.location.startsWith('//'))

  // Unverified provider emails are refused
  profile.current = { sub: 'g-2', email: 'nobody@example.test', email_verified: false, name: 'Nobody' }
  const unverifiedClient = agent()
  const unverified = await startFlow(unverifiedClient)
  const unverifiedCallback = await unverifiedClient.get(`/api/auth/oauth/google/callback?code=good-code&state=${unverified.state}`)
  assert.match(decodeURIComponent(unverifiedCallback.headers.location), /Verify your email address with Google/)
  assert.equal(db.prepare('SELECT 1 FROM users WHERE email = ?').get('nobody@example.test'), undefined)

  // A stranger pre-created an unverified account with the victim's email (e.g. via a class code).
  // When the real owner signs in with Google, the stranger's password and sessions are revoked.
  const now = new Date().toISOString()
  db.prepare(`INSERT INTO users (id, email, name, password_hash, email_verified_at, created_at) VALUES ('U-SQUAT', 'victim@example.test', 'Squatter', 'bcrypt-hash', NULL, ?)`).run(now)
  db.prepare(`INSERT INTO sessions (sid, data, expires) VALUES ('squat-sid', ?, ?)`).run(JSON.stringify({ user: { id: 'U-SQUAT' } }), Date.now() + 60000)
  profile.current = { sub: 'g-3', email: 'victim@example.test', email_verified: true, name: 'Real Owner' }
  const ownerClient = agent()
  const owner = await startFlow(ownerClient)
  await ownerClient.get(`/api/auth/oauth/google/callback?code=good-code&state=${owner.state}`)
  const squatRow = db.prepare("SELECT password_hash, email_verified_at FROM users WHERE id = 'U-SQUAT'").get()
  assert.equal(squatRow.password_hash, null)
  assert.ok(squatRow.email_verified_at)
  assert.equal(db.prepare("SELECT 1 FROM sessions WHERE sid = 'squat-sid'").get(), undefined)
  assert.equal((await ownerClient.get('/api/auth/me')).body.user.id, 'U-SQUAT')

  // A bad authorization code fails cleanly
  const badClient = agent()
  const bad = await startFlow(badClient)
  const badCallback = await badClient.get(`/api/auth/oauth/google/callback?code=wrong&state=${bad.state}`)
  assert.match(decodeURIComponent(badCallback.headers.location), /could not reach Google/)

  db.close()
})

test('a signed-in SSO user can accept an invitation with their session, and email invitations still require the right address', async () => {
  const profile = { current: { sub: 'g-10', email: 'sso.mentee@example.test', email_verified: true, name: 'Sso Mentee' } }
  const { fetchImpl } = fakeGoogle(profile)
  const { db, agent } = createTestContext({
    oauth: { providers: { google: { clientId: 'cid', clientSecret: 'secret' } }, fetch: fetchImpl },
  })
  const admin = agent()
  const adminCsrf = (await bootstrapAdmin(admin)).body.csrfToken
  const invite = (await admin.post('/api/invitations').set('X-CSRF-Token', adminCsrf)
    .send({ type: 'email', role: 'Mentee', email: 'sso.mentee@example.test' })).body.invitation
  const otherInvite = (await admin.post('/api/invitations').set('X-CSRF-Token', adminCsrf)
    .send({ type: 'email', role: 'Mentee', email: 'someone.else@example.test' })).body.invitation

  const client = agent()
  const { state } = await startFlow(client, `/invite/${invite.token}`)
  const callback = await client.get(`/api/auth/oauth/google/callback?code=good-code&state=${state}`)
  assert.equal(callback.headers.location, `/invite/${invite.token}`)
  const csrf = (await client.get('/api/auth/csrf')).body.csrfToken

  const mismatch = await client.post(`/api/invitations/${otherInvite.token}/accept`).set('X-CSRF-Token', csrf).send({ useSession: true })
  assert.equal(mismatch.status, 403)
  assert.equal(mismatch.body.state, 'EmailMismatch')

  const accepted = await client.post(`/api/invitations/${invite.token}/accept`).set('X-CSRF-Token', csrf).send({ useSession: true })
  assert.equal(accepted.status, 201)
  assert.ok(accepted.body.menteeId)
  assert.equal(accepted.body.emailVerificationRequired, undefined)
  assert.equal((await client.get(`/api/learner/assessments/${accepted.body.menteeId}`)).status, 200)

  // Accepting with a session requires being signed in
  const anon = agent()
  const anonCsrf = (await anon.get('/api/auth/csrf')).body.csrfToken
  assert.equal((await anon.post(`/api/invitations/${invite.token}/accept`).set('X-CSRF-Token', anonCsrf).send({ useSession: true })).status, 401)

  db.close()
})
