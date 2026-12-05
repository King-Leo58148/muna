import process from 'node:process'
import nodemailer from 'nodemailer'
import { invitationEmail, passwordResetEmail, resultEmail, scheduleEmail, verificationEmail } from './emailTemplates.js'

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
      // No pooling: on serverless hosts an idle pooled connection breaks while the function is paused.
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 20000,
      port: Number(port),
      secure: Boolean(secure),
      auth: user ? { user, pass } : undefined,
    })
    : null)

  // A brief connection hiccup (rate limit, cold SMTP connection) should retry
  // before giving up, so verification and invitation emails do get through.
  const SEND_RETRIES = 2
  const SEND_RETRY_MS = 1500
  const retryDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  async function deliver(message) {
    if (!enabled) {
      logger.warn(`[mail:disabled] "${message.subject}" to ${message.to} — ${message.link}`)
      return { delivered: false }
    }
    for (let attempt = 0; ; attempt += 1) {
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
        const temporary = error && (error.code === 'ETIMEDOUT'
          || error.code === 'ECONNRESET'
          || error.code === 'ECONNREFUSED'
          || error.responseCode === 421
          || error.responseCode === 450)
        if (temporary && attempt < SEND_RETRIES) {
          logger.warn(`[mail:retry] "${message.subject}" to ${message.to} failed (${error.message}); retrying`)
          await retryDelay(SEND_RETRY_MS)
          continue
        }
        logger.error(`[mail:error] failed to send "${message.subject}" to ${message.to}: ${error.message}`)
        return { delivered: false, error: error.message }
      }
    }
  }

  return {
    enabled,
    async sendVerificationEmail({ email, name, token }) {
      const link = buildVerificationLink(appBaseUrl, token)
      return deliver({ to: email, link, ...verificationEmail({ appBaseUrl, name, link }) })
    },
    async sendPasswordResetEmail({ email, name, token }) {
      const link = `${normalizeBaseUrl(appBaseUrl)}/reset-password#token=${encodeURIComponent(token)}`
      return deliver({ to: email, link, ...passwordResetEmail({ appBaseUrl, name, link }) })
    },
    async sendInvitationEmail({ email, token, acceptPath, role, organisationName, inviterName }) {
      const link = buildInvitationLink(appBaseUrl, acceptPath, token)
      return deliver({ to: email, link, ...invitationEmail({ appBaseUrl, role, organisationName, inviterName, link }) })
    },
    async sendScheduleEmail({ email, menteeId, ...details }) {
      const link = `${normalizeBaseUrl(appBaseUrl)}/#/learner/${encodeURIComponent(menteeId)}`
      return deliver({ to: email, link, ...scheduleEmail({ appBaseUrl, ...details, link, timeZone: process.env.APP_TIMEZONE || 'Africa/Accra' }) })
    },
    async sendResultEmail({ email, menteeId, assessmentId, ...details }) {
      const link = `${normalizeBaseUrl(appBaseUrl)}/#/learner?menteeId=${encodeURIComponent(menteeId)}&assessmentId=${encodeURIComponent(assessmentId)}`
      return deliver({ to: email, link, ...resultEmail({ appBaseUrl, ...details, link }) })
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
