import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootstrapAdmin, createTestContext } from './helpers.js'

test('forgot password emails a single-use link that sets a new password', async () => {
  const sent = []
  const { agent } = createTestContext({ onPasswordResetEmail: async (payload) => { sent.push(payload); return { delivered: true } } })
  const admin = agent()
  await bootstrapAdmin(admin, { email: 'lead@example.test' })

  const client = agent()
  const csrf = (await client.get('/api/auth/csrf')).body.csrfToken
  const unknown = await client.post('/api/auth/forgot-password').set('X-CSRF-Token', csrf).send({ email: 'nobody@example.test' })
  assert.equal(unknown.status, 200)
  assert.equal(sent.length, 0)

  const known = await client.post('/api/auth/forgot-password').set('X-CSRF-Token', csrf).send({ email: 'LEAD@example.test' })
  assert.equal(known.status, 200)
  assert.equal(sent.length, 1)
  const { token } = sent[0]

  const short = await client.post('/api/auth/reset-password').set('X-CSRF-Token', csrf).send({ token, password: 'short' })
  assert.equal(short.status, 400)
  const reset = await client.post('/api/auth/reset-password').set('X-CSRF-Token', csrf).send({ token, password: 'brand-new-password-1' })
  assert.equal(reset.status, 200)
  const reused = await client.post('/api/auth/reset-password').set('X-CSRF-Token', csrf).send({ token, password: 'another-password-22' })
  assert.equal(reused.status, 400)

  assert.equal((await admin.get('/api/auth/me')).status, 401, 'existing sessions are signed out by a reset')

  const oldLogin = await client.post('/api/auth/login').set('X-CSRF-Token', csrf).send({ email: 'lead@example.test', password: 'test-admin-password-2026' })
  assert.equal(oldLogin.status, 401)
  const newLogin = await client.post('/api/auth/login').set('X-CSRF-Token', csrf).send({ email: 'lead@example.test', password: 'brand-new-password-1' })
  assert.equal(newLogin.status, 200)
})
