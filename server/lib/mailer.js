import process from 'node:process'
import nodemailer from 'nodemailer'

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character])
}

function normalizeBaseUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '')
}

function buildVerificationLink(appBaseUrl, token) {
  return `${normalizeBaseUrl(appBaseUrl)}/verify-email?token=${encodeURIComponent(token)}`
}

function buildInvitationLink(appBaseUrl, acceptPath, token) {
  const path = acceptPath || `/invite/${encodeURIComponent(token)}`
  return `${normalizeBaseUrl(appBaseUrl)}${path}`
}

function verificationContent({ name, link }) {
  const safeName = escapeHtml(name || 'there')
  return {
    subject: 'Verify your Muna email address',
    text: [
      `Hi ${name || 'there'},`,
      '',
      'Confirm your email address to activate your Muna workspace:',
      link,
      '',
      'This link expires in 24 hours. If you did not create a Muna account, ignore this email.',
    ].join('\n'),
    html: `<p>Hi ${safeName},</p><p>Confirm your email address to activate your Muna workspace:</p><p><a href="${escapeHtml(link)}">Verify my email</a></p><p>This link expires in 24 hours. If you did not create a Muna account, ignore this email.</p>`,
  }
}

function invitationContent({ role, organisationName, inviterName, link }) {
  const org = organisationName || 'a Muna workspace'
  const inviter = inviterName ? `${inviterName} invited you` : 'You have been invited'
  return {
    subject: `You are invited to ${org} on Muna`,
    text: [
      `${inviter} to join ${org} as a ${role || 'member'}.`,
      '',
      'Accept the invitation:',
      link,
      '',
      'If you were not expecting this invitation, ignore this email.',
    ].join('\n'),
    html: `<p>${escapeHtml(inviter)} to join <strong>${escapeHtml(org)}</strong> as a ${escapeHtml(role || 'member')}.</p><p><a href="${escapeHtml(link)}">Accept the invitation</a></p><p>If you were not expecting this invitation, ignore this email.</p>`,
  }
}

function resultContent({ name, assessmentTitle, organisationName, earned, max, pending, link }) {
  const percent = max > 0 ? Math.round((earned / max) * 100) : 0
  const scoreLine = `${earned} / ${max} marks (${percent}%)`
  const pendingLine = pending ? 'Some written answers are still being marked, so this score may go up.' : ''
  const where = organisationName ? ` in ${organisationName}` : ''
  return {
    subject: `Your result: ${assessmentTitle}`,
    text: [
      `Hi ${name || 'there'},`,
      '',
      `Your result for "${assessmentTitle}"${where} is ready.`,
      `Score: ${scoreLine}`,
      pendingLine,
      '',
      'See your answers and feedback:',
      link,
    ].filter((line) => line !== null).join('\n'),
    html: `<p>Hi ${escapeHtml(name || 'there')},</p><p>Your result for <strong>${escapeHtml(assessmentTitle)}</strong>${escapeHtml(where)} is ready.</p><p style="font-size:20px"><strong>${escapeHtml(scoreLine)}</strong></p>${pendingLine ? `<p>${escapeHtml(pendingLine)}</p>` : ''}<p><a href="${escapeHtml(link)}">See your answers and feedback</a></p>`,
  }
}

/**
 * Create a mailer that sends verification and invitation emails.
 *
 * `transport` is injectable for tests. When SMTP is not configured the mailer
 * is disabled: it logs the message and link instead of sending, so local
 * development works without credentials and never throws into request handlers.
 */
export function createMailer({
  host,
  port = 587,
  secure = false,
  user,
  pass,
  from,
  appBaseUrl = 'http://127.0.0.1:3001',
  transport,
  logger = console,
} = {}) {
  const enabled = Boolean(transport || (host && from))
  const mailTransport = transport || (enabled
    ? nodemailer.createTransport({
      host,
      pool: true, // reuse one connection when emailing a whole class their results
      maxConnections: 3,
      port: Number(port),
      secure: Boolean(secure),
      auth: user ? { user, pass } : undefined,
    })
    : null)

  async function deliver(message) {
    if (!enabled) {
      logger.warn(`[mail:disabled] "${message.subject}" to ${message.to} — ${message.link}`)
      return { delivered: false }
    }
    try {
      await mailTransport.sendMail({
        from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      })
      return { delivered: true }
    } catch (error) {
      logger.error(`[mail:error] failed to send "${message.subject}" to ${message.to}: ${error.message}`)
      return { delivered: false, error: error.message }
    }
  }

  return {
    enabled,
    async sendVerificationEmail({ email, name, token }) {
      const link = buildVerificationLink(appBaseUrl, token)
      return deliver({ to: email, link, ...verificationContent({ name, link }) })
    },
    async sendInvitationEmail({ email, token, acceptPath, role, organisationName, inviterName }) {
      const link = buildInvitationLink(appBaseUrl, acceptPath, token)
      return deliver({ to: email, link, ...invitationContent({ role, organisationName, inviterName, link }) })
    },
    async sendResultEmail({ email, menteeId, assessmentId, ...details }) {
      const link = `${normalizeBaseUrl(appBaseUrl)}/#/learner?menteeId=${encodeURIComponent(menteeId)}&assessmentId=${encodeURIComponent(assessmentId)}`
      return deliver({ to: email, link, ...resultContent({ ...details, link }) })
    },
  }
}

/**
 * Build a mailer from the same variables as verification email: SMTP_URL, SMTP_FROM and APP_ORIGIN.
 * Without SMTP_URL the mailer is disabled and logs links instead (local development).
 */
export function createMailerFromEnv(env = process.env, logger = console) {
  const smtp = env.SMTP_URL ? URL.parse(env.SMTP_URL) : null
  const secure = smtp?.protocol === 'smtps:'
  return createMailer({
    host: smtp?.hostname,
    port: smtp?.port ? Number(smtp.port) : secure ? 465 : 587,
    secure,
    user: smtp?.username ? decodeURIComponent(smtp.username) : undefined,
    pass: smtp?.password ? decodeURIComponent(smtp.password) : undefined,
    from: env.SMTP_FROM,
    appBaseUrl: env.APP_ORIGIN || `http://${env.HOST || '127.0.0.1'}:${env.PORT || 3001}`,
    logger,
  })
}
