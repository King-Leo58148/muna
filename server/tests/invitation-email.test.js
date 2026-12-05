import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootstrapAdmin, createTestContext } from './helpers.js'

test('email invitations trigger the mail hook; code invitations do not', async () => {
  const emails = []
  const { agent } = createTestContext({
    orgName: 'Bright Minds',
    orgSlug: 'bright-minds',
    onInvitationEmail: (payload) => emails.push(payload),
  })
  const client = agent()

  const setup = await bootstrapAdmin(client, { name: 'Alex Owner', email: 'owner@example.test' })
  assert.equal(setup.status, 200)
  const csrfToken = setup.body.csrfToken

  const emailInvite = await client.post('/api/invitations')
    .set('X-CSRF-Token', csrfToken)
    .send({ type: 'email', email: 'invitee@example.test', role: 'Mentee', days: 7 })
  assert.equal(emailInvite.status, 201)
  assert.equal(emails.length, 1)
  const sent = emails[0]
  assert.equal(sent.email, 'invitee@example.test')
  assert.equal(sent.role, 'Mentee')
  assert.equal(sent.organisationName, 'Bright Minds')
  assert.ok(sent.token.startsWith('MUNA-'))
  assert.equal(sent.acceptPath, `/invite/${sent.token}`)

  const codeInvite = await client.post('/api/invitations')
    .set('X-CSRF-Token', csrfToken)
    .send({ type: 'code', role: 'Mentee', days: 7, maxUses: 3 })
  assert.equal(codeInvite.status, 201)
  assert.equal(emails.length, 1, 'code invitations must not send email')
})
