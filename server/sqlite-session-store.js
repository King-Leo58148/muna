import session from 'express-session'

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
    db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now())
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
        if (row) this.deleteStatement.run(sid)
        callback(null, null)
        return
      }
      callback(null, JSON.parse(row.data))
    } catch (error) {
      callback(error)
    }
  }

  set(sid, sessionData, callback) {
    try {
      const cookieExpiry = sessionData.cookie.expires
        ? new Date(sessionData.cookie.expires).getTime()
        : Date.now() + (sessionData.cookie.maxAge || 8 * 60 * 60 * 1000)
      this.setStatement.run(sid, JSON.stringify(sessionData), cookieExpiry)
      if (callback) callback(null)
    } catch (error) {
      if (callback) callback(error)
    }
  }

  touch(sid, sessionData, callback) {
    try {
      const cookieExpiry = sessionData.cookie.expires
        ? new Date(sessionData.cookie.expires).getTime()
        : Date.now() + (sessionData.cookie.maxAge || 8 * 60 * 60 * 1000)
      this.expireStatement.run(cookieExpiry, sid)
      if (callback) callback(null)
    } catch (error) {
      if (callback) callback(error)
    }
  }

  destroy(sid, callback) {
    try {
      this.deleteStatement.run(sid)
      if (callback) callback(null)
    } catch (error) {
      if (callback) callback(error)
    }
  }
}
