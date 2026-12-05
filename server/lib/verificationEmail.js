import nodemailer from 'nodemailer'
import { verificationEmail } from './emailTemplates.js'

export function createVerificationEmailSender({ appOrigin, smtpUrl, from }) {
  const origin = URL.parse(appOrigin)
  const smtp = URL.parse(smtpUrl)

  if (!origin || origin.protocol !== 'https:' || origin.href !== `${origin.origin}/`) {
    throw new Error('APP_ORIGIN must be the public HTTPS origin of the app.')
  }
  if (!smtp || !['smtp:', 'smtps:'].includes(smtp.protocol) || !smtp.hostname || !from) {
    throw new Error('Configure SMTP_URL and SMTP_FROM for verification emails.')
  }

  const transport = nodemailer.createTransport({
    host: smtp.hostname,
    port: smtp.port ? Number(smtp.port) : smtp.protocol === 'smtps:' ? 465 : 587,
    secure: smtp.protocol === 'smtps:',
    requireTLS: true,
    auth: smtp.username ? {
      user: decodeURIComponent(smtp.username),
      pass: decodeURIComponent(smtp.password),
    } : undefined,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
  })

  return async ({ email, name, token }) => {
    const link = new URL('/verify-email', origin)
    link.hash = new URLSearchParams({ token }).toString()
    await transport.sendMail({
      from,
      to: email,
      ...verificationEmail({ appBaseUrl: origin.origin, name, link: link.toString() }),
    })
  }
}

/**
 * Deliver a verification email through the configured sender.
 * Without a sender (local development) delivery is reported as successful so the dev link can be used;
 * in production a missing or failing sender reports failure.
 */
export async function deliverVerificationEmail({ onVerificationEmail, production }, payload) {
  if (!onVerificationEmail) return !production
  try {
    await onVerificationEmail(payload)
    return true
  } catch (error) {
    console.error('Verification email delivery failed:', error.code || 'unknown')
    return false
  }
}
