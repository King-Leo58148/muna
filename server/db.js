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

function safeRollback(db, sql = 'ROLLBACK') {
  try {
    if (sql !== 'ROLLBACK' || db.inTransaction) db.exec(sql)
  } catch {
    // SQLite may have already aborted the transaction on an error (e.g. SQLITE_BUSY / constraint).
  }
}

/**
 * Work around libsql treating a single `null` argument as a named-parameter object
 * (`typeof null === 'object'`), which otherwise throws `TypeError: failed to downcast any to object`.
 */
function wrapNullSafeStatements(db) {
  const originalPrepare = db.prepare.bind(db)
  const normalizeArgs = (args) => (args.length === 1 && args[0] === null ? [[null]] : args)
  db.prepare = (sql) => {
    const stmt = originalPrepare(sql)
    for (const method of ['get', 'run', 'all', 'iterate']) {
      const original = stmt[method].bind(stmt)
      stmt[method] = (...args) => original(...normalizeArgs(args))
    }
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
    for (let attempt = 0; ; attempt += 1) {
      try {
        return runOnce(fn, mode, args)
      } catch (error) {
        if (attempt < 2 && isBusyError(error) && !db.inTransaction) {
          pauseSync(20 * (attempt + 1))
          continue
        }
        throw error
      }
    }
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
    let lastAttempt = 0
    return (minIntervalMs = 250) => {
      if (!db.isReplica || db.inTransaction) return false
      const now = Date.now()
      if (now - lastAttempt < minIntervalMs) return false
      try {
        db.sync()
        lastAttempt = Date.now()
        return true
      } catch {
        return false
      }
    }
  })()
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

  return db
}

export * from './db/mappers.js'
export { ensureWorkspaceBootstrap } from './db/bootstrap.js'
