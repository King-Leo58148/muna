// Local persistence for exams so nothing is lost when the connection drops.
// Answers and integrity events live in localStorage (small, synchronous, survives reloads);
// recording chunks live in IndexedDB (binary, potentially large). Every access is guarded
// because storage can be unavailable (private mode, quota, blocked site data).

const DRAFT_PREFIX = 'muna-draft:'
const EVENTS_PREFIX = 'muna-events:'

function readJson(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}

function writeJson(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

function remove(key) {
  try {
    window.localStorage.removeItem(key)
  } catch {
    // Storage unavailable; nothing to clean up.
  }
}

/** Latest local copy of an attempt's answers, with the time it was written. */
export function loadLocalDraft(attemptId) {
  return attemptId ? readJson(DRAFT_PREFIX + attemptId, null) : null
}

export function saveLocalDraft(attemptId, answers, position) {
  if (!attemptId) return
  writeJson(DRAFT_PREFIX + attemptId, { answers, position, savedAt: new Date().toISOString() })
}

export function clearLocalAttempt(attemptId) {
  remove(DRAFT_PREFIX + attemptId)
  remove(EVENTS_PREFIX + attemptId)
}

/** Integrity events that could not be delivered yet, in the order they happened. */
export function queueEvent(attemptId, event) {
  const queue = readJson(EVENTS_PREFIX + attemptId, [])
  queue.push(event)
  writeJson(EVENTS_PREFIX + attemptId, queue.slice(-200))
}

export function takeQueuedEvents(attemptId) {
  const queue = readJson(EVENTS_PREFIX + attemptId, [])
  remove(EVENTS_PREFIX + attemptId)
  return queue
}

// ---- Recording chunks (IndexedDB) ----

const DB_NAME = 'muna-proctoring'
const STORE = 'chunks'

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'))
      return
    }
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'key' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function withStore(mode, action) {
  const db = await openDb()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const result = action(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(result?.result)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

export async function storeChunk(attemptId, seq, blob) {
  try {
    await withStore('readwrite', (store) => store.put({ key: `${attemptId}:${String(seq).padStart(6, '0')}`, attemptId, seq, blob }))
    return true
  } catch {
    return false
  }
}

export async function pendingChunks(attemptId) {
  try {
    const all = await withStore('readonly', (store) => store.getAll())
    return (all || []).filter((item) => item.attemptId === attemptId).sort((a, b) => a.seq - b.seq)
  } catch {
    return []
  }
}

export async function deleteChunk(attemptId, seq) {
  try {
    await withStore('readwrite', (store) => store.delete(`${attemptId}:${String(seq).padStart(6, '0')}`))
  } catch {
    // Best effort; a re-upload of the same chunk is idempotent on the server.
  }
}
