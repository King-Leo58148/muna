import assert from 'node:assert/strict'
import { test } from 'node:test'
import request from 'supertest'
import { createTestContext } from './helpers.js'

test('production verification delivers tokens privately and preserves working links when resend fails', async (t) => {
  const sent = []
  let relayAvailable = true
  const { app, db } = createTestContext({
    production: true,
    trustProxyHops: 1,
    onVerificationEmail: async (message) => {
      if (!relayAvailable) throw new Error('Relay offline')
      sent.push(message)
    },
  })
  t.after(() => db.close())

  const client = request(app)
  const csrf = await client.get('/api/auth/csrf').set('X-Forwarded-Proto', 'https').expect(200)
  assert.match(csrf.headers['set-cookie'][0], /; Secure/)
  const signup = await client.post('/api/auth/signup')
    .set('X-Forwarded-Proto', 'https')
    .set('Cookie', csrf.headers['set-cookie'][0].split(';')[0])
    .set('X-CSRF-Token', csrf.body.csrfToken)
    .send({
      name: 'Production Mentor',
      email: 'mentor@example.test',
      password: 'mentor-test-password',
      organisationName: 'Production Workspace',
    })
    .expect(201)
  assert.equal(signup.body.emailSent, true)
  assert.equal(signup.body.verificationToken, undefined)
  assert.equal(sent[0].email, 'mentor@example.test')

  const signedInRequest = (path) => client.post(path)
    .set('X-Forwarded-Proto', 'https')
    .set('Cookie', signup.headers['set-cookie'][0].split(';')[0])
    .set('X-CSRF-Token', signup.body.csrfToken)

  relayAvailable = false
  await signedInRequest('/api/auth/resend-verification').expect(503)
  await signedInRequest('/api/auth/verify-email').send({ token: sent[0].token }).expect(200)
  await signedInRequest('/api/auth/verify-email').send({ token: sent[0].token }).expect(400)
})
