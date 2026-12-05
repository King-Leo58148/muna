import assert from 'node:assert/strict'
import test from 'node:test'
import apiRequest from '../../src/dashboard/services/adminApi.js'
import { createTestContext } from './helpers.js'

test('database access denial returns a retryable 503 without exposing the provider error', async (t) => {
  const { db, agent } = createTestContext()
  t.after(() => db.close())
  const prepare = db.prepare
  db.prepare = (sql) => {
    if (sql === 'SELECT 1') throw new Error('Operation was blocked: provider details')
    return prepare(sql)
  }

  const response = await agent().get('/api/health').expect(503)
  assert.equal(response.headers['retry-after'], '30')
  assert.equal(response.headers['cache-control'], 'no-store')
  assert.match(response.body.error, /temporarily unavailable/i)
  assert.doesNotMatch(response.body.error, /provider details/)
})

test('the API client honors outage backoff and avoids repeating writes after gateway errors', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(
    { error: 'Database temporarily unavailable.' },
    { status: 503, headers: { 'Retry-After': '30' } },
  ))
  await assert.rejects(apiRequest('/auth/status'), { status: 503, message: 'Database temporarily unavailable.' })
  assert.equal(fetch.mock.callCount(), 1)

  fetch.mock.mockImplementation(async () => new Response('Gateway timeout', { status: 502 }))
  await assert.rejects(apiRequest('/questions', { method: 'POST', body: {} }), { status: 502 })
  assert.equal(fetch.mock.callCount(), 2)
})
