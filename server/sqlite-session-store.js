import session from 'express-session'

const DEFAULT_SESSION_TTL_MS = 8 * 60 * 60 * 1000

function resolveCookieExpiry(sessionData) {
  const expires = sessionData?.cookie?.expires
  if (expires) {
    const ms = new Date(expires).getTime()
    if (Number.isFinite(ms)) return ms
  }
  const maxAge = Number(sessionData?.cookie?.maxAge)
  return Date.now() + (Number.isFinite(maxAge) && maxAge > 0 ? maxAge : DEFAULT_SESSION_TTL_MS)
}

function runWithBusyRetry(fn) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return fn()
    } catch (error) {
      const busy = error?.code === 'SQLITE_BUSY' || /database is locked|SQLITE_BUSY/i.test(error?.message || '')
      if (attempt < 2 && busy) {
        try {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1))
        } catch {
          // Ignore wait restriction and retry immediately.
        }
        continue
      }
      throw error
    }
  }
}

export class SQLiteSessionStore extends session.Store {
  constructor(db) {
    super()
    this.db = db
    this.getStatement = db.prepare('SELECT data, expires FROM sessions WHERE sid = ?')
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

  get(sid, callback) {
    try {
      let row = this.getStatement.get(sid)
      // On a Turso replica a sign-in handled by another instance may not have arrived yet: pull once and look again.
      // Throttled, so made-up session cookies cannot force a blocking sync on every request.
      if (!row && this.db.isReplica && Date.now() - (this.lastMissSync || 0) > 500) {
        this.lastMissSync = Date.now()
        try {
          if (typeof this.db.syncIfStale === 'function') this.db.syncIfStale(250)
          else this.db.sync()
          row = this.getStatement.get(sid)
        } catch {
          // Leave it as a miss; the client signs in again.
        }
      }
      if (!row || row.expires <= Date.now()) {
        if (row) {
          try { this.deleteStatement.run(sid) } catch { /* ignore cleanup errors */ }
        }
        callback(null, null)
        return
      }
      try {
        callback(null, JSON.parse(row.data))
      } catch {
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
      runWithBusyRetry(() => this.setStatement.run(sid, JSON.stringify(sessionData), cookieExpiry))
      if (callback) callback(null)
    } catch (error) {
      if (callback) callback(error)
    }
  }

  touch(sid, sessionData, callback) {
    try {
      const cookieExpiry = resolveCookieExpiry(sessionData)
      runWithBusyRetry(() => this.expireStatement.run(cookieExpiry, sid))
      if (callback) callback(null)
    } catch (error) {
      if (callback) callback(error)
    }
  }

  destroy(sid, callback) {
    try {
      runWithBusyRetry(() => this.deleteStatement.run(sid))
      if (callback) callback(null)
    } catch (error) {
      if (callback) callback(error)
    }
  }
}
