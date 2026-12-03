import { Buffer } from 'node:buffer'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { AwsClient } from 'aws4fetch'

/**
 * Where proctoring camera recordings live. Each attempt's recording is a set of numbered WebM chunks.
 * Two interchangeable stores share one interface:
 *   put(attemptId, seq, buffer) -> size of the chunk it replaced (0 if new)
 *   list(attemptId)             -> [{ seq, size }] sorted by seq
 *   read(attemptId, seq)        -> Buffer
 */

const chunkName = (seq) => `${String(seq).padStart(6, '0')}.webm`
const CHUNK_FILE = /^(\d{6})\.webm$/

/** Chunks saved as files on this server's disk (self-hosted, Docker). */
export function createDiskRecordingStore(root) {
  const directory = (attemptId) => path.join(root, attemptId)
  return {
    kind: 'disk',
    async put(attemptId, seq, buffer) {
      mkdirSync(directory(attemptId), { recursive: true })
      const file = path.join(directory(attemptId), chunkName(seq))
      const previousSize = existsSync(file) ? statSync(file).size : 0
      writeFileSync(file, buffer)
      return previousSize
    },
    async list(attemptId) {
      const dir = directory(attemptId)
      if (!existsSync(dir)) return []
      return readdirSync(dir)
        .map((name) => CHUNK_FILE.exec(name))
        .filter(Boolean)
        .map((match) => ({ seq: Number(match[1]), size: statSync(path.join(dir, match[0])).size }))
        .sort((a, b) => a.seq - b.seq)
    },
    async read(attemptId, seq) {
      return readFileSync(path.join(directory(attemptId), chunkName(seq)))
    },
  }
}

/**
 * Chunks saved in S3-compatible object storage, so recordings survive on hosts without a permanent disk (Vercel).
 * Works with Cloudflare R2 (10 GB free, no download fees), Supabase Storage, Backblaze B2, MinIO and Amazon S3.
 */
export function createS3RecordingStore({ endpoint, bucket, accessKeyId, secretAccessKey, region = 'auto', prefix = 'recordings', fetchImpl = globalThis.fetch }) {
  const client = new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region })
  const base = `${endpoint.replace(/\/+$/, '')}/${encodeURIComponent(bucket)}`
  const keyFor = (attemptId, seq) => `${prefix}/${attemptId}/${chunkName(seq)}`
  const objectUrl = (key) => `${base}/${key.split('/').map(encodeURIComponent).join('/')}`

  async function send(url, init = {}) {
    const signed = await client.sign(url, { ...init, signal: AbortSignal.timeout(15_000) })
    let response
    try {
      response = await fetchImpl(signed)
    } catch {
      throw new Error('Recording storage could not be reached.')
    }
    return response
  }

  async function expectOk(response, action) {
    if (response.ok) return response
    const detail = (await response.text().catch(() => '')).match(/<Code>([^<]+)<\/Code>/)?.[1] || `HTTP ${response.status}`
    throw new Error(`Recording storage refused to ${action} (${detail}).`)
  }

  return {
    kind: 's3',
    async put(attemptId, seq, buffer) {
      const url = objectUrl(keyFor(attemptId, seq))
      const head = await send(url, { method: 'HEAD' })
      const previousSize = head.ok ? Number(head.headers.get('content-length')) || 0 : 0
      await expectOk(await send(url, { method: 'PUT', body: buffer, headers: { 'Content-Type': 'video/webm' } }), 'save a recording chunk')
      return previousSize
    },
    async list(attemptId) {
      const chunks = []
      let token = ''
      do {
        const query = new URLSearchParams({ 'list-type': '2', prefix: `${prefix}/${attemptId}/` })
        if (token) query.set('continuation-token', token)
        const response = await expectOk(await send(`${base}?${query}`), 'list recording chunks')
        const xml = await response.text()
        for (const [, item] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const name = (item.match(/<Key>([^<]+)<\/Key>/)?.[1] || '').split('/').pop()
          const match = CHUNK_FILE.exec(name)
          if (match) chunks.push({ seq: Number(match[1]), size: Number(item.match(/<Size>(\d+)<\/Size>/)?.[1]) || 0 })
        }
        token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)?.[1] || '' : ''
      } while (token)
      return chunks.sort((a, b) => a.seq - b.seq)
    },
    async read(attemptId, seq) {
      const response = await expectOk(await send(objectUrl(keyFor(attemptId, seq))), 'load a recording chunk')
      return Buffer.from(await response.arrayBuffer())
    },
  }
}

export const S3_ENV_VARS = ['RECORDINGS_S3_ENDPOINT', 'RECORDINGS_S3_BUCKET', 'RECORDINGS_S3_ACCESS_KEY_ID', 'RECORDINGS_S3_SECRET_ACCESS_KEY']

/**
 * Object storage when RECORDINGS_S3_* is set, otherwise the disk folder `diskPath` (or null: recording off).
 * A partial S3 setup is a mistake, so it fails loudly instead of silently dropping recordings.
 */
export function createRecordingStoreFromEnv(env = process.env, { diskPath = null } = {}) {
  const present = S3_ENV_VARS.filter((name) => env[name])
  if (present.length) {
    const missing = S3_ENV_VARS.filter((name) => !env[name])
    if (missing.length) throw new Error(`Camera recording storage is half set up: also set ${missing.join(', ')}.`)
    return createS3RecordingStore({
      endpoint: env.RECORDINGS_S3_ENDPOINT,
      bucket: env.RECORDINGS_S3_BUCKET,
      accessKeyId: env.RECORDINGS_S3_ACCESS_KEY_ID,
      secretAccessKey: env.RECORDINGS_S3_SECRET_ACCESS_KEY,
      region: env.RECORDINGS_S3_REGION || 'auto',
    })
  }
  if (!diskPath) return null
  mkdirSync(diskPath, { recursive: true })
  return createDiskRecordingStore(diskPath)
}
