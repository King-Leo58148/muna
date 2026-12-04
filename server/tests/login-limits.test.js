import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootstrapAdmin, createTestContext } from './helpers.js'

test('a class sharing one IP can all sign in; only an account being guessed is locked', async () => {
  const { agent } = createTestContext()
  const admin = agent()
  await bootstrapAdmin(admin, { email: 'lead@example.test' })
  // Every person has their own browser session; in tests they all share one IP address, like a school network.
  const login = async (email, password) => {
    const client = agent()
    const csrf = (await client.get('/api/auth/csrf')).body.csrfToken
    return client.post('/api/auth/login').set('X-CSRF-Token', csrf).send({ email, password })
  }

  for (let i = 0; i < 25; i += 1) {
    assert.equal((await login('lead@example.test', 'test-admin-password-2026')).status, 200, `sign-in ${i + 1} from the shared IP`)
  }
  for (let i = 0; i < 10; i += 1) assert.equal((await login('victim@example.test', 'wrong-guess')).status, 401)
  assert.equal((await login('victim@example.test', 'wrong-guess')).status, 429, 'the guessed account is locked')
  assert.equal((await login('lead@example.test', 'test-admin-password-2026')).status, 200, 'classmates are unaffected')
})
