import Database from 'libsql'
import { applySchema } from './db/schema.js'
import { runMigrations } from './db/migrations.js'
import { seedDefaultData } from './db/seed.js'

function isBusyError(error) {
  return error?.code === 'SQLITE_BUSY' || /database is locked|SQLITE_BUSY/i.test(error?.message || '')
}

function pauseSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    // SharedArrayBuffer may be restricted in some environments; fall back to immediate retry.
  }
}

export function runWithBusyRetry(db, fn) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return fn()
    } catch (error) {
      if (attempt < 6 && isBusyError(error) && !db?.inTransaction) {
        // Jittered backoff up to ~700ms so 50+ simultaneous exam writes serialize cleanly without stampeding.
        const delayMs = 25 * (attempt + 1) + Math.floor(Math.random() * 25)
        pauseSync(delayMs)
        continue
      }
      throw error
    }
  }
}

function safeRollback(db, sql = 'ROLLBACK') {
  try {
    if (sql !== 'ROLLBACK' || db.inTransaction) db.exec(sql)
  } catch {
    // SQLite may have already aborted the transaction on an error (e.g. SQLITE_BUSY / constraint).
  }
}

/**
 * Work around libsql treating a single `null` argument as a named-parameter object
 * (`typeof null === 'object'`), which otherwise throws `TypeError: failed to downcast any to object`,
 * and automatically retry transient SQLITE_BUSY contention outside transactions.
 */
function wrapNullSafeStatements(db) {
  const originalPrepare = db.prepare.bind(db)
  const normalizeArgs = (args) => (args.length === 1 && args[0] === null ? [[null]] : args)
  db.prepare = (sql) => {
    const stmt = originalPrepare(sql)
    for (const method of ['get', 'run', 'all']) {
      const original = stmt[method].bind(stmt)
      stmt[method] = (...args) => runWithBusyRetry(db, () => original(...normalizeArgs(args)))
    }
    const originalIterate = stmt.iterate.bind(stmt)
    stmt.iterate = (...args) => originalIterate(...normalizeArgs(args))
    return stmt
  }
  return db
}

/**
 * better-sqlite3 lets transactions nest (inner ones become savepoints); libsql does not.
 * Recreate that behaviour so existing nested `db.transaction()` calls keep working.
 */
function enableNestedTransactions(db) {
  let depth = 0
  let savepoint = 0
  const runOnce = (fn, mode, args) => {
    if (depth > 0) {
      const name = `sp_${++savepoint}`
      db.exec(`SAVEPOINT ${name}`)
      depth += 1
      try {
        const result = fn(...args)
        db.exec(`RELEASE ${name}`)
        return result
      } catch (error) {
        safeRollback(db, `ROLLBACK TO ${name}`)
        safeRollback(db, `RELEASE ${name}`)
        throw error
      } finally {
        depth -= 1
      }
    }
    db.exec(`BEGIN ${mode}`)
    depth = 1
    try {
      const result = fn(...args)
      db.exec('COMMIT')
      return result
    } catch (error) {
      safeRollback(db, 'ROLLBACK')
      throw error
    } finally {
      depth = 0
    }
  }
  const wrap = (fn, mode) => (...args) => {
    if (depth > 0) return runOnce(fn, mode, args)
    return runWithBusyRetry(db, () => runOnce(fn, mode, args))
  }
  db.transaction = (fn) => Object.assign(wrap(fn, ''), {
    deferred: wrap(fn, 'DEFERRED'),
    immediate: wrap(fn, 'IMMEDIATE'),
    exclusive: wrap(fn, 'EXCLUSIVE'),
  })
  return db
}

/**
 * Open and initialize the database with schema, migrations, and default seed data.
 * With `syncUrl` (a Turso database URL) the file is a local replica: reads are local, writes go to Turso,
 * and `db.sync()` pulls changes made by other server instances (used on Vercel).
 */
export function createDatabase(filename, { seed = true, syncUrl, authToken } = {}) {
  const db = enableNestedTransactions(
    wrapNullSafeStatements(syncUrl ? new Database(filename, { syncUrl, authToken }) : new Database(filename)),
  )
  db.isReplica = Boolean(syncUrl)
  db.syncIfStale = (() => {
    let lastAttempt = Date.now()
    let syncError = null
    return (minIntervalMs = 250) => {
      if (!db.isReplica || db.inTransaction) return false
      const now = Date.now()
      if (now - lastAttempt < minIntervalMs) {
        if (syncError) throw syncError
        return false
      }
      try {
        db.sync()
        syncError = null
        return true
      } catch (error) {
        syncError = error
        throw error
      } finally {
        lastAttempt = Date.now()
      }
    }
  })()
  try {
    if (syncUrl) db.sync()
    db.pragma('foreign_keys = ON')
    try {
      db.pragma('busy_timeout = 5000')
    } catch {
      // Remote connections may ignore busy_timeout pragma.
    }
    if (!syncUrl && filename !== ':memory:') {
      db.pragma('journal_mode = WAL')
    }

    applySchema(db)
    runMigrations(db)
    if (seed) seedDefaultData(db)
    if (syncUrl) db.sync()
  } catch (error) {
    try { db.close() } catch { /* preserve initialization error */ }
    throw error
  }

  return db
}

export * from './db/mappers.js'
export { ensureWorkspaceBootstrap } from './db/bootstrap.js'
