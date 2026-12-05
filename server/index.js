import 'dotenv/config'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.js'
import { createDatabase } from './db.js'
import { createVerificationEmailSender } from './lib/verificationEmail.js'
import { createMailerFromEnv } from './lib/mailer.js'
import { sweepOverdueAttempts } from './lib/assessmentDelivery.js'
import { oauthConfigFromEnv } from './lib/oauth.js'
import { createQuestionGenerator } from './lib/questionGenerator.js'
import { createRecordingStoreFromEnv } from './lib/recordingStore.js'

const serverDirectory = path.dirname(fileURLToPath(import.meta.url))
const projectDirectory = path.resolve(serverDirectory, '..')
const sessionSecret = process.env.SESSION_SECRET
const setupCode = process.env.SETUP_CODE
const port = Number(process.env.PORT || 3001)
const host = process.env.HOST || '127.0.0.1'
const trustProxyHops = Number(process.env.TRUST_PROXY_HOPS || 0)
const production = process.env.NODE_ENV === 'production'
const distPath = path.join(projectDirectory, 'dist')

if (!sessionSecret || !setupCode) {
  throw new Error('Set SESSION_SECRET and SETUP_CODE in your environment or .env file.')
}
if (sessionSecret.length < 32 || sessionSecret === 'replace-with-a-random-secret-at-least-32-characters') {
  throw new Error('SESSION_SECRET must be a unique random value of at least 32 characters.')
}
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be a valid TCP port.')
}
if (!Number.isInteger(trustProxyHops) || trustProxyHops < 0) {
  throw new Error('TRUST_PROXY_HOPS must be a non-negative integer.')
}

const configuredDatabasePath = process.env.DATABASE_PATH || './data/muna.sqlite'
const databasePath = configuredDatabasePath === ':memory:'
  ? ':memory:'
  : path.resolve(projectDirectory, configuredDatabasePath)
let onVerificationEmail
if (production) {
  if (!existsSync(path.join(distPath, 'index.html'))) {
    throw new Error('Run npm run build before starting the production server.')
  }
  if (databasePath === ':memory:') {
    throw new Error('Production requires a persistent DATABASE_PATH.')
  }
  const { APP_ORIGIN, SMTP_URL, SMTP_FROM } = process.env
  if (!APP_ORIGIN || !SMTP_URL || !SMTP_FROM) {
    throw new Error('Set APP_ORIGIN, SMTP_URL, and SMTP_FROM for production email verification.')
  }
  onVerificationEmail = createVerificationEmailSender({ appOrigin: APP_ORIGIN, smtpUrl: SMTP_URL, from: SMTP_FROM })
}
if (databasePath !== ':memory:') {
  mkdirSync(path.dirname(databasePath), { recursive: true })
}
const db = createDatabase(databasePath, { seed: !production })
const recordingsPath = path.resolve(
  projectDirectory,
  process.env.RECORDINGS_PATH || (databasePath === ':memory:' ? './data/recordings' : path.join(path.dirname(databasePath), 'recordings')),
)
// RECORDINGS_S3_* stores recordings in object storage; otherwise they go to this folder.
const recordingStore = createRecordingStoreFromEnv(process.env, { diskPath: recordingsPath })

const mailer = createMailerFromEnv()
const app = createApp({
  db,
  setupCode,
  sessionSecret,
  production,
  trustProxyHops,
  distPath,
  onVerificationEmail,
  onPasswordResetEmail: (payload) => mailer.sendPasswordResetEmail(payload),
  onInvitationEmail: (payload) => mailer.sendInvitationEmail(payload),
  onResultEmail: mailer.enabled ? (payload) => mailer.sendResultEmail(payload) : undefined,
  onScheduleEmail: mailer.enabled ? (payload) => mailer.sendScheduleEmail(payload) : undefined,
  oauth: oauthConfigFromEnv(),
  questionGenerator: createQuestionGenerator(),
  recordingStore,
})

const server = app.listen(port, host, () => {
  console.log(`Muna server listening on http://${host}:${port}`)
})

// Finalize timed-out attempts server-side even when the learner never returns.
const sweepTimer = setInterval(() => {
  try {
    sweepOverdueAttempts(db)
  } catch (error) {
    console.error('Overdue attempt sweep failed:', error.message)
  }
}, 30 * 1000)
sweepTimer.unref()

function shutdown() {
  clearInterval(sweepTimer)
  server.close(() => {
    db.close()
    process.exit(0)
  })
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
