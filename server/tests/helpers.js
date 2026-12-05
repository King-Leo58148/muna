import request from 'supertest'
import { createApp } from '../app.js'
import { createDatabase } from '../db.js'

export function createTestContext(options = {}) {
  const db = createDatabase(':memory:')
  const app = createApp({
    db,
    setupCode: 'test-setup-code',
    sessionSecret: 'test-session-secret-long-enough-for-tests',
    ...options,
  })
  return { db, app, agent: () => request.agent(app) }
}

export async function bootstrapAdmin(client, { name = 'Mentor Lead', email = 'mentor@example.test' } = {}) {
  const csrf = (await client.get('/api/auth/csrf')).body.csrfToken
  const setup = await client.post('/api/auth/setup')
    .set('X-CSRF-Token', csrf)
    .send({
      name,
      email,
      password: 'test-admin-password-2026',
      confirmPassword: 'test-admin-password-2026',
      setupCode: 'test-setup-code',
    })
  return setup
}

/**
 * Give an existing mentee record a real signed-in session, the way a learner gets one in production:
 * an admin issues a personal email invitation, the mentee accepts it, then signs in.
 * Only this session may start, answer, or submit the mentee's attempts.
 */
export async function signInMentee(app, adminClient, adminCsrf, mentee, { password = 'mentee-password-2026' } = {}) {
  const invite = await adminClient.post('/api/invitations').set('X-CSRF-Token', adminCsrf)
    .send({ type: 'email', role: 'Mentee', email: mentee.email, days: 7 })
  if (invite.status !== 201) throw new Error(`Mentee invitation failed: ${invite.status} ${JSON.stringify(invite.body)}`)
  const client = request.agent(app)
  const preCsrf = (await client.get('/api/auth/csrf')).body.csrfToken
  const accepted = await client.post(`/api/invitations/${invite.body.invitation.token}/accept`).set('X-CSRF-Token', preCsrf)
    .send({ name: mentee.name, email: mentee.email, password })
  if (accepted.status !== 201 && accepted.status !== 200) {
    throw new Error(`Mentee invitation acceptance failed: ${accepted.status} ${JSON.stringify(accepted.body)}`)
  }
  const login = await client.post('/api/auth/login').set('X-CSRF-Token', preCsrf).send({ email: mentee.email, password })
  if (login.status !== 200) throw new Error(`Mentee login failed: ${login.status} ${JSON.stringify(login.body)}`)
  return { client, csrf: login.body.csrfToken }
}
