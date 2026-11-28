import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMailer } from '../lib/mailer.js'

function createFakeTransport() {
  const sent = []
  return {
    sent,
    async sendMail(message) {
      sent.push(message)
      return { messageId: 'test' }
    },
  }
}

test('verification emails contain the verify link and recipient', async () => {
  const transport = createFakeTransport()
  const mailer = createMailer({
    transport,
    from: 'Muna <no-reply@muna.test>',
    appBaseUrl: 'https://app.muna.test',
  })

  const result = await mailer.sendVerificationEmail({
    email: 'ada@example.test',
    name: 'Ada',
    token: 'TOKEN-123',
  })

  assert.equal(result.delivered, true)
  assert.equal(transport.sent.length, 1)
  const message = transport.sent[0]
  assert.equal(message.to, 'ada@example.test')
  assert.equal(message.from, 'Muna <no-reply@muna.test>')
  assert.match(message.subject, /verify/i)
  assert.ok(message.text.includes('https://app.muna.test/verify-email?token=TOKEN-123'))
  assert.ok(message.html.includes('https://app.muna.test/verify-email?token=TOKEN-123'))
})

test('invitation emails use the accept path and describe the role', async () => {
  const transport = createFakeTransport()
  const mailer = createMailer({
    transport,
    from: 'no-reply@muna.test',
    appBaseUrl: 'https://app.muna.test/',
  })

  const result = await mailer.sendInvitationEmail({
    email: 'mentee@example.test',
    token: 'INV-TOKEN',
    acceptPath: '/invite/INV-TOKEN',
    role: 'Mentee',
    organisationName: 'Bright Minds',
    inviterName: 'Ada',
  })

  assert.equal(result.delivered, true)
  const message = transport.sent[0]
  assert.equal(message.to, 'mentee@example.test')
  assert.ok(message.text.includes('https://app.muna.test/invite/INV-TOKEN'))
  assert.ok(message.text.includes('Bright Minds'))
  assert.ok(message.text.includes('Mentee'))
})

test('an unconfigured mailer logs the link instead of sending', async () => {
  const warnings = []
  const mailer = createMailer({
    appBaseUrl: 'http://127.0.0.1:3001',
    logger: { warn: (line) => warnings.push(line), error: () => {} },
  })

  assert.equal(mailer.enabled, false)
  const result = await mailer.sendVerificationEmail({ email: 'ada@example.test', name: 'Ada', token: 'DEV-TOKEN' })

  assert.equal(result.delivered, false)
  assert.equal(warnings.length, 1)
  assert.ok(warnings[0].includes('http://127.0.0.1:3001/verify-email?token=DEV-TOKEN'))
})
