import process from 'node:process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import express from 'express'
import session from 'express-session'
import rateLimit from 'express-rate-limit'
import helmet from 'helmet'
import { ensureWorkspaceBootstrap } from './db.js'
import { DATABASE_RETRY_SECONDS, DATABASE_UNAVAILABLE_MESSAGE, isDatabaseAccessBlocked } from './lib/databaseAvailability.js'
import { SQLiteSessionStore } from './sqlite-session-store.js'
import { createAuthMiddleware, requireAuth, verifyCsrf } from './middleware/auth.js'
import { registerAuthRoutes } from './routes/auth.js'
import {
  createMemberInvitationHandlers,
  registerActiveWorkspaceMemberRoutes,
  registerOrgScopedAdminRoutes,
  registerPublicInvitationRoutes,
} from './routes/invitations.js'
import { registerOrganisationRoutes } from './routes/organisations.js'
import { registerLearnerRoutes } from './routes/learner.js'
import { registerQuestionRoutes } from './routes/questions.js'
import { registerQuestionImageRoutes } from './routes/questionImages.js'
import { registerReminderRoute } from './routes/reminders.js'
import { registerMenteeRoutes } from './routes/mentees.js'
import { registerAssessmentRoutes } from './routes/assessments.js'
import { registerReviewRoutes } from './routes/reviews.js'
import { registerReportRoutes } from './routes/reports.js'
import { registerLearnerRecordingRoutes, registerRecordingReviewRoutes } from './routes/recordings.js'
import { createDiskRecordingStore } from './lib/recordingStore.js'

const SESSION_TTL_MS = 8 * 60 * 60 * 1000

/** Compose the Express application with security middleware, auth, learner, and workspace routers. */
export function createApp({
  db,
  setupCode,
  sessionSecret,
  production = false,
  onScreenVerification = false,
  trustProxyHops = 0,
  distPath,
  orgName = 'Muna Workspace',
  orgSlug = 'muna-workspace',
  onVerificationEmail,
  onPasswordResetEmail,
  onInvitationEmail,
  onResultEmail,
  onScheduleEmail,
  oauth = { providers: {} },
  questionGenerator = null,
  recordingStore = null,
  recordingsPath = null,
}) {
  // `recordingsPath` (a disk folder) is kept for callers that predate pluggable recording storage.
  recordingStore ||= recordingsPath ? createDiskRecordingStore(recordingsPath) : null
  const app = express()
  const router = express.Router()
  ensureWorkspaceBootstrap(db, { orgName, orgSlug })

  // A whole class often shares one school IP address, so the per-IP ceiling is generous and only stops floods.
  // Password guessing is stopped per account instead, by loginLimiter (failed attempts only).
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 1500,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many authentication attempts. Try again in 15 minutes.' },
  })
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `login:${String(req.body?.email || '').trim().toLowerCase().slice(0, 254)}`,
    message: { error: 'Too many failed sign-in attempts for this account. Try again in 15 minutes, or reset your password.' },
  })
  const inviteLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 500,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many invitation checks. Try again in 15 minutes.' },
  })

  app.disable('x-powered-by')
  if (trustProxyHops > 0) app.set('trust proxy', trustProxyHops)
  app.use(helmet({
    contentSecurityPolicy: production ? {
      directives: {
        defaultSrc: ["'self'"],
        // 'wasm-unsafe-eval' lets the self-hosted face-detection WebAssembly compile; no inline script is allowed.
        scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        fontSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        mediaSrc: ["'self'", 'blob:'],
        workerSrc: ["'self'", 'blob:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
      },
    } : false,
    strictTransportSecurity: production ? undefined : false,
  }))
  // Only this site may use the camera and microphone (for proctoring); everything else is off.
  app.use((req, res, next) => {
    res.set('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(), payment=(), usb=(), display-capture=()')
    next()
  })
  // Behind a TLS-terminating proxy, never serve the app or accept credentials, answers, or video over plain HTTP.
  if (production) {
    app.use((req, res, next) => {
      if (req.get('x-forwarded-proto') === 'http') {
        res.redirect(308, `https://${req.get('host')}${req.originalUrl}`)
        return
      }
      next()
    })
  }
  app.get('/api/health', (req, res) => {
    db.prepare('SELECT 1').get()
    res.set('Cache-Control', 'no-store').json({ ok: true })
  })
  const jsonBody = express.json({ limit: '512kb' })
  const learnerBody = express.json({ limit: '2mb' }) // 250-question answer maps and vector drawings stay under Vercel's 4.5 MB cap
  const imageBody = express.json({ limit: '3mb' }) // question images arrive as base64 data URLs
  // Question images and AI requests carrying slide diagrams arrive as base64 data URLs.
  const largeBodyPaths = new Set(['/api/question-images', '/api/questions/generate'])
  app.use((req, res, next) => {
    if (largeBodyPaths.has(req.path)) return imageBody(req, res, next)
    if (req.path.startsWith('/api/learner/')) return learnerBody(req, res, next)
    return jsonBody(req, res, next)
  })
  app.use(session({
    name: 'muna.sid',
    secret: sessionSecret,
    store: new SQLiteSessionStore(db),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'strict',
      secure: production,
      maxAge: SESSION_TTL_MS,
      path: '/',
    },
  }))

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })

  const auth = createAuthMiddleware(db)
  const memberInviteHandlers = createMemberInvitationHandlers(db, { onInvitationEmail })

  registerAuthRoutes(router, {
    db,
    setupCode,
    production,
    onScreenVerification,
    orgName,
    orgSlug,
    authLimiter,
    loginLimiter,
    onVerificationEmail,
    onPasswordResetEmail,
    oauth,
  })
  registerPublicInvitationRoutes(router, { db, inviteLimiter, production, onScreenVerification, onVerificationEmail })
  registerLearnerRoutes(router, { db, checkLearnerAccess: auth.checkLearnerAccess })
  registerLearnerRecordingRoutes(router, { db, checkLearnerAccess: auth.checkLearnerAccess, recordingStore })
  registerOrganisationRoutes(router, { db, requireVerifiedEmail: auth.requireVerifiedEmail })
  registerOrgScopedAdminRoutes(router, { auth, handlers: memberInviteHandlers })

  registerReminderRoute(router, db, { onScheduleEmail, cronSecret: process.env.CRON_SECRET })
  registerQuestionImageRoutes(router, db, { requireAuth, verifyCsrf })

  router.use(requireAuth, auth.requireVerifiedEmail, auth.resolveOrgContext)

  registerQuestionRoutes(router, db, { questionGenerator })
  registerMenteeRoutes(router, db)
  registerAssessmentRoutes(router, db, { onResultEmail, onScheduleEmail, recordingEnabled: Boolean(recordingStore) })
  registerReviewRoutes(router, db)
  registerReportRoutes(router, db)
  registerRecordingReviewRoutes(router, { db, recordingStore })
  registerActiveWorkspaceMemberRoutes(router, { requireOrgAdmin: auth.requireOrgAdmin, handlers: memberInviteHandlers })

  app.use('/api', router)

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'API route not found.' })
  })

  if (distPath && existsSync(path.join(distPath, 'index.html'))) {
    app.use(express.static(distPath, { index: false }))
    app.get(/.*/, (req, res, next) => {
      if (req.path.startsWith('/assets/')) return next()
      return res.set('Cache-Control', 'no-cache').sendFile(path.join(distPath, 'index.html'))
    })
  }

  app.use((error, req, res, next) => {
    if (res.headersSent) {
      next(error)
      return
    }
    if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large') {
      const message = error.status === 413 ? 'Request body is too large.' : 'Invalid JSON request body.'
      res.status(error.status).json({ error: message })
      return
    }
    console.error('Request failed:', error)
    if (isDatabaseAccessBlocked(error)) {
      res.set('Cache-Control', 'no-store').set('Retry-After', String(DATABASE_RETRY_SECONDS))
        .status(503).json({ error: DATABASE_UNAVAILABLE_MESSAGE })
      return
    }
    res.status(500).json({ error: 'An unexpected server error occurred.' })
  })

  return app
}
