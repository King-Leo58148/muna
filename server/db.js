import Database from 'libsql'
import { applySchema } from './db/schema.js'
import { runMigrations } from './db/migrations.js'
import { seedDefaultData } from './db/seed.js'

/**
 * better-sqlite3 lets transactions nest (inner ones become savepoints); libsql does not.
 * Recreate that behaviour so existing nested `db.transaction()` calls keep working.
 */
function enableNestedTransactions(db) {
  let depth = 0
  let savepoint = 0
  const wrap = (fn, mode) => (...args) => {
    if (depth > 0) {
      const name = `sp_${++savepoint}`
      db.exec(`SAVEPOINT ${name}`)
      depth += 1
      try {
        const result = fn(...args)
        db.exec(`RELEASE ${name}`)
        return result
      } catch (error) {
        db.exec(`ROLLBACK TO ${name}`)
        db.exec(`RELEASE ${name}`)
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
      db.exec('ROLLBACK')
      throw error
    } finally {
      depth = 0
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
  const db = enableNestedTransactions(syncUrl ? new Database(filename, { syncUrl, authToken }) : new Database(filename))
  db.isReplica = Boolean(syncUrl)
  if (syncUrl) db.sync()
  db.pragma('foreign_keys = ON')
  if (!syncUrl) {
    db.pragma('busy_timeout = 5000')
    if (filename !== ':memory:') db.pragma('journal_mode = WAL')
  }

  applySchema(db)
  runMigrations(db)
  if (seed) seedDefaultData(db)
  if (syncUrl) db.sync()

  return db
}

export * from './db/mappers.js'
export { ensureWorkspaceBootstrap } from './db/bootstrap.js'
