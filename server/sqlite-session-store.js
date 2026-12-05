import session from 'express-session'
import { runWithBusyRetry } from './db.js'

const DEFAULT_SESSION_TTL_MS = 8 * 60 * 60 * 1000
// Only persist sliding-expiration touch writes when expiry advances by more than 30 minutes,
// preventing every static asset or learner API poll from issuing a DB write under 50+ concurrent students.
const TOUCH_WRITE_THRESHOLD_MS = 30 * 60 * 1000
const MAX_CACHED_EXPIRIES = 5000

function resolveCookieExpiry(sessionData) {
  const expires = sessionData?.cookie?.expires
  if (expires) {
    const ms = new Date(expires).getTime()
    if (Number.isFinite(ms)) return ms
  }
  const maxAge = Number(sessionData?.cookie?.maxAge)
  return Date.now() + (Number.isFinite(maxAge) && maxAge > 0 ? maxAge : DEFAULT_SESSION_TTL_MS)
}

export class SQLiteSessionStore extends session.Store {
  constructor(db) {
    super()
    this.db = db
    this.touchedExpiries = new Map()
    this.getStatement = db.prepare('SELECT data, expires FROM sessions WHERE sid = ?')
    this.expiryStatement = db.prepare('SELECT expires FROM sessions WHERE sid = ?')
    this.setStatement = db.prepare(`
      INSERT INTO sessions (sid, data, expires) VALUES (?, ?, ?)
      ON CONFLICT(sid) DO UPDATE SET data = excluded.data, expires = excluded.expires
    `)
    this.deleteStatement = db.prepare('DELETE FROM sessions WHERE sid = ?')
    this.expireStatement = db.prepare('UPDATE sessions SET expires = ? WHERE sid = ?')
    try {
      const now = Date.now()
      const hasExpired = db.prepare('SELECT 1 FROM sessions WHERE expires <= ? LIMIT 1').get(now)
      if (hasExpired) db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now)
    } catch {
      // Never block server initialization if expired-session cleanup hits a transient lock.
    }
  }

  rememberExpiry(sid, expires) {
    if (!Number.isFinite(expires)) return
    if (this.touchedExpiries.size >= MAX_CACHED_EXPIRIES && !this.touchedExpiries.has(sid)) {
      this.touchedExpiries.delete(this.touchedExpiries.keys().next().value)
    }
    this.touchedExpiries.set(sid, expires)
  }

  get(sid, callback) {
    try {
      let row = this.getStatement.get(sid)
      // On a Turso replica a sign-in handled by another instance may not have arrived yet: pull once and look again.
      // Throttled, so made-up session cookies cannot force a blocking sync on every request.
      if (!row && this.db.isReplica && Date.now() - (this.lastMissSync || 0) > 500) {
        this.lastMissSync = Date.now()
        this.db.syncIfStale(250)
        row = this.getStatement.get(sid)
      }
      if (!row || row.expires <= Date.now()) {
        this.touchedExpiries.delete(sid)
        if (row) {
          try { this.deleteStatement.run(sid) } catch { /* ignore cleanup errors */ }
        }
        callback(null, null)
        return
      }
      this.rememberExpiry(sid, row.expires)
      try {
        callback(null, JSON.parse(row.data))
      } catch {
        this.touchedExpiries.delete(sid)
        try { this.deleteStatement.run(sid) } catch { /* ignore cleanup errors */ }
        callback(null, null)
      }
    } catch (error) {
      callback(error)
    }
  }

  set(sid, sessionData, callback) {
    try {
      const cookieExpiry = resolveCookieExpiry(sessionData)
      runWithBusyRetry(this.db, () => this.setStatement.run(sid, JSON.stringify(sessionData), cookieExpiry))
      this.rememberExpiry(sid, cookieExpiry)
      if (callback) callback(null)
    } catch (error) {
      if (callback) callback(error)
    }
  }

  touch(sid, sessionData, callback) {
    try {
      const cookieExpiry = resolveCookieExpiry(sessionData)
      let knownExpiry = this.touchedExpiries.get(sid)
      if (!Number.isFinite(knownExpiry)) {
        const row = this.expiryStatement.get(sid)
        if (!row) {
          if (callback) callback(null)
          return
        }
        knownExpiry = row.expires
        this.rememberExpiry(sid, knownExpiry)
      }
      if (cookieExpiry - knownExpiry <= TOUCH_WRITE_THRESHOLD_MS) {
        if (callback) callback(null)
        return
      }
      runWithBusyRetry(this.db, () => this.expireStatement.run(cookieExpiry, sid))
      this.rememberExpiry(sid, cookieExpiry)
      if (callback) callback(null)
    } catch (error) {
      if (callback) callback(error)
    }
  }

  destroy(sid, callback) {
    try {
      this.touchedExpiries.delete(sid)
      runWithBusyRetry(this.db, () => this.deleteStatement.run(sid))
      if (callback) callback(null)
    } catch (error) {
      if (callback) callback(error)
    }
  }
}
