import { Buffer } from 'node:buffer'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRecordingStoreFromEnv, createS3RecordingStore } from '../lib/recordingStore.js'
import { bootstrapAdmin, createTestContext, signInMentee } from './helpers.js'

/** A tiny in-memory S3 bucket that speaks the handful of calls the store uses (pages lists 2 keys at a time). */
function fakeS3() {
  const objects = new Map()
  const requests = []
  async function fetchImpl(request) {
    requests.push(request)
    assert.match(request.headers.get('authorization') || '', /^AWS4-HMAC-SHA256 Credential=key-id\//, 'every call is signed')
    const url = new URL(request.url)
    const [, bucket, ...rest] = url.pathname.split('/')
    assert.equal(bucket, 'muna-recordings')
    const key = rest.map(decodeURIComponent).join('/')
    if (!key) {
      const prefix = url.searchParams.get('prefix') || ''
      const keys = [...objects.keys()].filter((name) => name.startsWith(prefix)).sort()
      const from = Number(url.searchParams.get('continuation-token') || 0)
      const page = keys.slice(from, from + 2)
      const truncated = from + 2 < keys.length
      const contents = page.map((name) => `<Contents><Key>${name}</Key><Size>${objects.get(name).length}</Size></Contents>`).join('')
      return new Response(`<ListBucketResult>${contents}<IsTruncated>${truncated}</IsTruncated>${truncated ? `<NextContinuationToken>${from + 2}</NextContinuationToken>` : ''}</ListBucketResult>`)
    }
    if (request.method === 'PUT') {
      objects.set(key, Buffer.from(await request.arrayBuffer()))
      return new Response('', { status: 200 })
    }
    const body = objects.get(key)
    if (!body) return new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 })
    return request.method === 'HEAD'
      ? new Response(null, { headers: { 'content-length': String(body.length) } })
      : new Response(body)
  }
  return { objects, requests, fetchImpl }
}

const s3Config = (fetchImpl) => ({
  endpoint: 'https://account.r2.cloudflarestorage.com/',
  bucket: 'muna-recordings',
  accessKeyId: 'key-id',
  secretAccessKey: 'secret',
  fetchImpl,
})

test('the S3 recording store saves, lists across pages, and reads chunks', async () => {
  const s3 = fakeS3()
  const store = createS3RecordingStore(s3Config(s3.fetchImpl))
  assert.equal(await store.put('AT-ABCD', 1, Buffer.from('BBBB')), 0)
  assert.equal(await store.put('AT-ABCD', 0, Buffer.from('AAA')), 0)
  assert.equal(await store.put('AT-ABCD', 10000, Buffer.from('C')), 0)
  assert.equal(await store.put('AT-ABCD', 1, Buffer.from('BBBB')), 4, 'a retried chunk reports the size it replaced')
  assert.ok(s3.objects.has('recordings/AT-ABCD/000001.webm'))
  assert.deepEqual(await store.list('AT-ABCD'), [{ seq: 0, size: 3 }, { seq: 1, size: 4 }, { seq: 10000, size: 1 }])
  assert.equal((await store.read('AT-ABCD', 0)).toString(), 'AAA')
  await assert.rejects(store.read('AT-ABCD', 5), /NoSuchKey/)
})

test('recording storage is chosen from the environment and a half setup is refused', () => {
  assert.equal(createRecordingStoreFromEnv({}), null, 'no storage when nothing is configured')
  assert.equal(createRecordingStoreFromEnv({
    RECORDINGS_S3_ENDPOINT: 'https://x.r2.cloudflarestorage.com',
    RECORDINGS_S3_BUCKET: 'b',
    RECORDINGS_S3_ACCESS_KEY_ID: 'k',
    RECORDINGS_S3_SECRET_ACCESS_KEY: 's',
  }).kind, 's3')
  assert.throws(() => createRecordingStoreFromEnv({ RECORDINGS_S3_BUCKET: 'b' }), /also set RECORDINGS_S3_ENDPOINT/)
})

async function startRecordedExam(ctx, recordCamera = true) {
  const client = ctx.agent()
  const csrf = (await bootstrapAdmin(client)).body.csrfToken
  const question = (await client.post('/api/questions').set('X-CSRF-Token', csrf).send({ prompt: 'Capital of Ghana?', options: ['Accra', 'Kumasi'], correctAnswer: 'Accra' })).body.question
  const mentee = (await client.post('/api/mentees').set('X-CSRF-Token', csrf).send({ name: 'Esi Mensah', email: 'esi@example.test' })).body.mentee
  const created = await client.post('/api/assessments').set('X-CSRF-Token', csrf)
    .send({ title: 'Recorded Exam', questionIds: [question.id], menteeIds: [mentee.id], maxAttempts: 1, recordCamera })
  return { client, csrf, mentee, created }
}

test('mentors can play recordings kept in object storage, loaded in batches under the hosting limit', async () => {
  const s3 = fakeS3()
  const ctx = createTestContext({ recordingStore: createS3RecordingStore(s3Config(s3.fetchImpl)) })
  const { client, csrf, mentee, created } = await startRecordedExam(ctx)
  assert.equal(created.status, 201, JSON.stringify(created.body))
  await client.patch(`/api/assessments/${created.body.assessment.id}/status`).set('X-CSRF-Token', csrf).send({ status: 'Published' })
  const learner = await signInMentee(ctx.app, client, csrf, mentee)
  const started = await learner.client.post(`/api/learner/assessments/${created.body.assessment.id}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id })
  assert.equal(started.status, 201, JSON.stringify(started.body))
  const attemptId = started.body.attempt.id

  const MB = 1024 * 1024
  const pieces = [Buffer.alloc(1.5 * MB, 'a'), Buffer.alloc(1.5 * MB, 'b'), Buffer.alloc(1.5 * MB, 'c')]
  for (const [seq, piece] of pieces.entries()) {
    const upload = await learner.client.put(`/api/learner/attempts/${attemptId}/recording/${seq}?menteeId=${mentee.id}`)
      .set('X-CSRF-Token', learner.csrf).set('Content-Type', 'video/webm').send(piece)
    assert.equal(upload.status, 201)
  }
  const meta = await client.get(`/api/attempts/${attemptId}/recording/meta`)
  assert.deepEqual(meta.body, { available: true, chunks: 3, bytes: 4.5 * MB, segments: [{ segment: 0, chunks: 3 }] })

  const binary = (req) => req.buffer(true).parse((res, done) => {
    const parts = []
    res.on('data', (part) => parts.push(part))
    res.on('end', () => done(null, Buffer.concat(parts)))
  })
  const first = await binary(client.get(`/api/attempts/${attemptId}/recording?segment=0&start=0`))
  assert.equal(first.status, 200)
  assert.equal(first.body.length, 3 * MB, 'a batch stays under 4 MB')
  assert.equal(first.headers['x-recording-next'], '2')
  const second = await binary(client.get(`/api/attempts/${attemptId}/recording?segment=0&start=2`))
  assert.equal(second.body.length, 1.5 * MB)
  assert.equal(second.headers['x-recording-next'], undefined, 'the last batch has no next position')
  assert.ok(Buffer.concat([first.body, second.body]).equals(Buffer.concat(pieces)))
  assert.equal((await learner.client.get(`/api/attempts/${attemptId}/recording?start=0`)).status, 403, 'learners cannot browse recordings')

  ctx.db.close()
})

test('when recording storage is down, the upload is refused with a retryable error and nothing is counted', async () => {
  const down = async () => { throw new Error('Recording storage could not be reached.') }
  const ctx = createTestContext({ recordingStore: { kind: 's3', put: down, list: down, read: down } })
  const { client, csrf, mentee, created } = await startRecordedExam(ctx)
  await client.patch(`/api/assessments/${created.body.assessment.id}/status`).set('X-CSRF-Token', csrf).send({ status: 'Published' })
  const learner = await signInMentee(ctx.app, client, csrf, mentee)
  const attemptId = (await learner.client.post(`/api/learner/assessments/${created.body.assessment.id}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id })).body.attempt.id
  const upload = await learner.client.put(`/api/learner/attempts/${attemptId}/recording/0?menteeId=${mentee.id}`)
    .set('X-CSRF-Token', learner.csrf).set('Content-Type', 'video/webm').send(Buffer.from('AAAA'))
  assert.equal(upload.status, 503, 'the learner browser keeps the chunk and retries on 5xx')
  assert.equal(ctx.db.prepare('SELECT recording_bytes FROM assessment_attempts WHERE id = ?').get(attemptId).recording_bytes, 0)
  const meta = await client.get(`/api/attempts/${attemptId}/recording/meta`)
  assert.equal(meta.status, 503)
  assert.match(meta.body.error, /could not be reached/)
  ctx.db.close()
})

test('an assessment cannot ask for camera recording when the server has nowhere to keep it', async () => {
  const ctx = createTestContext()
  const { created } = await startRecordedExam(ctx)
  assert.equal(created.status, 400)
  assert.match(created.body.error, /Camera recording is not set up/)
  ctx.db.close()
})
