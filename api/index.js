// Vercel serverless entry: runs the Muna API on Vercel with the database on Turso (free, no card).
// Required Vercel environment variables: SESSION_SECRET, SETUP_CODE, TURSO_DATABASE_URL, TURSO_AUTH_TOKEN.
// Optional: GROQ_API_KEY, CEREBRAS_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY, MISTRAL_API_KEY, GITHUB_MODELS_TOKEN (free AI questions, failover in that order), SMTP_URL + SMTP_FROM (real emails), GOOGLE_/GITHUB_CLIENT_ID + _SECRET (SSO), APP_ORIGIN.
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { createApp } from '../server/app.js'
import { createDatabase } from '../server/db.js'
import { DATABASE_RETRY_SECONDS, DATABASE_UNAVAILABLE_MESSAGE, isDatabaseAccessBlocked } from '../server/lib/databaseAvailability.js'
import { createVerificationEmailSender } from '../server/lib/verificationEmail.js'
import { createMailerFromEnv } from '../server/lib/mailer.js'
import { sweepOverdueAttempts } from '../server/lib/assessmentDelivery.js'
import { oauthConfigFromEnv } from '../server/lib/oauth.js'
import { createCloudQuestionGenerator } from '../server/lib/questionGenerator.js'
import { createRecordingStoreFromEnv } from '../server/lib/recordingStore.js'

const env = process.env
const missing = ['SESSION_SECRET', 'SETUP_CODE', 'TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN'].filter((name) => !env[name])

function setupErrorHandler(req, res) {
  res.statusCode = 503
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify({ error: `Muna's server is not configured yet (missing ${missing.join(', ')}).` }))
}

/** A half-finished recording setup should not take the whole site down: log it and leave recording off. */
function recordingStoreOrNull() {
  try {
    return createRecordingStoreFromEnv(env)
  } catch (error) {
    console.error(`[recordings] ${error.message}`)
    return null
  }
}

const REPLICA_PATH = process.env.MUNA_REPLICA_PATH || '/tmp/muna/replica.db'
const REPLICA_CORRUPT_RE = /InvalidLocalState|metadata file|SQLITE_CORRUPT|SQLITE_NOTADB|database disk image is malformed|no such table/i

function removeReplicaFiles() {
  const dir = path.dirname(REPLICA_PATH)
  const base = path.basename(REPLICA_PATH)
  try {
    for (const entry of readdirSync(dir)) {
      if (entry === base || entry.startsWith(`${base}-`) || entry.startsWith(`${base}.`)) {
        rmSync(path.join(dir, entry), { recursive: true, force: true })
      }
    }
  } catch {
    for (const suffix of ['', '-wal', '-shm', '-info', '-journal', '-client_wal_index']) {
      rmSync(REPLICA_PATH + suffix, { recursive: true, force: true })
    }
  }
}

function sendJsonError(res, statusCode, message, retryAfter) {
  if (res.headersSent) return
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  if (retryAfter) res.setHeader('Retry-After', String(retryAfter))
  res.end(JSON.stringify({ error: message }))
}

/**
 * Open the local Turso replica. The file in /tmp is only a cache of the Turso database: when Vercel stops an
 * instance in the middle of a sync it can be left half-written ("db file exists but metadata file does not"),
 * and every request on that instance would fail. So a replica that will not open is deleted and pulled fresh.
 */
function openReplica(env) {
  mkdirSync(path.dirname(REPLICA_PATH), { recursive: true })
  const open = () => createDatabase(REPLICA_PATH, { seed: false, syncUrl: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN })
  try {
    return open()
  } catch (error) {
    if (!REPLICA_CORRUPT_RE.test(error?.message || '')) throw error
    console.error('Turso replica unusable, rebuilding it:', error.message)
    removeReplicaFiles()
    return open()
  }
}

function buildHandler() {
  if (missing.length) return setupErrorHandler

  // Vercel gives every request the public origin; use it for links unless APP_ORIGIN pins one.
  env.APP_ORIGIN ||= env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : ''
  env.OAUTH_REDIRECT_ORIGIN ||= env.APP_ORIGIN

  mkdirSync('/tmp/muna', { recursive: true })
  // `file:` URLs open a plain local database (handy for testing this entry point without Turso).
  const local = env.TURSO_DATABASE_URL.startsWith('file:')
  const db = local
    ? createDatabase(env.TURSO_DATABASE_URL.slice(5), { seed: false })
    : openReplica(env)

  const emailConfigured = Boolean(env.SMTP_URL && env.SMTP_FROM && env.APP_ORIGIN)
  const mailer = createMailerFromEnv(env)
  const app = createApp({
    db,
    setupCode: env.SETUP_CODE,
    sessionSecret: env.SESSION_SECRET,
    production: true,
    // Until SMTP is set, show the verification link on screen so sign-up still works.
    onScreenVerification: !emailConfigured,
    trustProxyHops: 1,
    distPath: null,
    onVerificationEmail: emailConfigured
      ? createVerificationEmailSender({ appOrigin: env.APP_ORIGIN, smtpUrl: env.SMTP_URL, from: env.SMTP_FROM })
      : undefined,
    onPasswordResetEmail: (payload) => mailer.sendPasswordResetEmail(payload),
    onInvitationEmail: (payload) => mailer.sendInvitationEmail(payload),
    onResultEmail: mailer.enabled ? (payload) => mailer.sendResultEmail(payload) : undefined,
    onScheduleEmail: mailer.enabled ? (payload) => mailer.sendScheduleEmail(payload) : undefined,
    oauth: oauthConfigFromEnv(),
    questionGenerator: createCloudQuestionGenerator({ env }),
    // Vercel has no permanent disk: recordings need object storage (RECORDINGS_S3_*), otherwise recording is off.
    recordingStore: recordingStoreOrNull(),
  })

  let lastSweep = 0
  return function handleRequest(req, res, retriedReplica = false) {
    const resetReplica = () => {
      try { db.close() } catch { /* already unusable */ }
      removeReplicaFiles()
      handler = null
    }
    // Share the sync throttle with session and attempt lookups on this instance.
    try {
      db.syncIfStale(5_000)
    } catch (error) {
      if (!REPLICA_CORRUPT_RE.test(error.message)) throw error
      resetReplica()
      if (retriedReplica) {
        sendJsonError(res, 503, DATABASE_UNAVAILABLE_MESSAGE, DATABASE_RETRY_SECONDS)
        return undefined
      }
      handler = buildHandler()
      return handler(req, res, true)
    }
    // Serverless has no background timer, so finalize a small batch of overdue attempts at most every 30 s on traffic.
    if (Date.now() - lastSweep > 30_000) {
      lastSweep = Date.now()
      try { sweepOverdueAttempts(db, Date.now(), { limit: 15 }) } catch (error) { console.error('Overdue sweep failed:', error.message) }
    }
    try {
      return app(req, res)
    } catch (error) {
      console.error('Serverless request failed:', error)
      if (!local && REPLICA_CORRUPT_RE.test(error?.message || '')) {
        resetReplica()
        if (!retriedReplica && !res.headersSent) {
          handler = buildHandler()
          return handler(req, res, true)
        }
      }
      sendJsonError(res, 503, 'The server ran into a problem. Please try again in a moment.')
      return undefined
    }
  }
}

let handler
let databaseBlockedUntil = 0
export default function muna(req, res) {
  const retryAfter = Math.ceil((databaseBlockedUntil - Date.now()) / 1000)
  if (retryAfter > 0) {
    sendJsonError(res, 503, DATABASE_UNAVAILABLE_MESSAGE, retryAfter)
    return undefined
  }
  try {
    handler ||= buildHandler()
    return handler(req, res)
  } catch (error) {
    if (isDatabaseAccessBlocked(error)) {
      console.error('Turso denied database access:', error.message)
      databaseBlockedUntil = Date.now() + DATABASE_RETRY_SECONDS * 1000
      sendJsonError(res, 503, DATABASE_UNAVAILABLE_MESSAGE, DATABASE_RETRY_SECONDS)
      return undefined
    }
    console.error('Server initialization failed:', error)
    handler = null
    if (REPLICA_CORRUPT_RE.test(error?.message || '')) {
      removeReplicaFiles()
    }
    sendJsonError(res, 503, 'The server is waking up. Please try again in a moment.')
    return undefined
  }
}
