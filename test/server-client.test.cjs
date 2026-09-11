'use strict'

const assert = require('node:assert/strict')
const http = require('node:http')
const { after, before, test } = require('node:test')
const { FenghouServerClient, normalizeBaseUrl } = require('../app/server-client.cjs')

let server
let baseUrl
let lastRequest

before(async () => {
  server = http.createServer((request, response) => {
    response.setHeader('content-type', 'application/json')
    if (request.url === '/api/v1/platform/health') {
      response.end(JSON.stringify({ code: 'OK', data: { status: 'UP' } }))
      return
    }
    if (request.url === '/api/v1/devices/device-1/tasks/claim' && request.method === 'POST') {
      lastRequest = { url: request.url, authorization: request.headers.authorization }
      response.end(JSON.stringify({ code: 'OK', data: { claimed: false } }))
      return
    }
    if (request.url === '/api/v1/tasks/task-1/lease/renew' && request.method === 'POST') {
      lastRequest = { url: request.url, lease: request.headers['x-task-lease'] }
      response.end(JSON.stringify({ code: 'OK', data: { status: 'RUNNING' } }))
      return
    }
    if (request.url === '/api/v1/tasks/task-1/events' && request.method === 'POST') {
      lastRequest = { url: request.url, lease: request.headers['x-task-lease'] }
      response.end(JSON.stringify({ code: 'OK', data: { id: 'event-1' } }))
      return
    }
    if (request.url === '/api/v1/tasks/task-1/retry' && request.method === 'POST') {
      lastRequest = { url: request.url, authorization: request.headers.authorization }
      response.end(JSON.stringify({ code: 'OK', data: { status: 'QUEUED' } }))
      return
    }
    if (request.url === '/api/v1/tasks/task-1/cancel' && request.method === 'POST') {
      lastRequest = { url: request.url, authorization: request.headers.authorization }
      response.end(JSON.stringify({ code: 'OK', data: { status: 'CANCELLED' } }))
      return
    }
    if (request.url === '/api/v1/tasks/task-1/events?limit=25' && request.method === 'GET') {
      lastRequest = { url: request.url, authorization: request.headers.authorization }
      response.end(JSON.stringify({ code: 'OK', data: [{ id: 'event-1', eventType: 'MODEL_STARTED' }] }))
      return
    }
    response.statusCode = 404
    response.end(JSON.stringify({ message: 'not found' }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  baseUrl = `http://127.0.0.1:${address.port}`
})

after(async () => {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
})

test('normalizes an HTTP platform address', () => {
  assert.equal(normalizeBaseUrl(`${baseUrl}///`), baseUrl)
})

test('rejects unsupported or credential-bearing addresses', () => {
  assert.throws(() => normalizeBaseUrl('file:///tmp/server'), /HTTP\/HTTPS/)
  assert.throws(() => normalizeBaseUrl('https://user:secret@example.com'), /账号密码/)
})

test('reads the platform health contract', async () => {
  const result = await new FenghouServerClient({ baseUrl }).health()
  assert.equal(result.code, 'OK')
  assert.equal(result.data.status, 'UP')
})

test('claims a task using the authenticated device route', async () => {
  const client = new FenghouServerClient({ baseUrl })
  client.setAccessToken('access-token')
  const result = await client.claimTask('device-1')
  assert.equal(result.data.claimed, false)
  assert.deepEqual(lastRequest, {
    url: '/api/v1/devices/device-1/tasks/claim',
    authorization: 'Bearer access-token',
  })
})

test('renews a running task lease with the lease token', async () => {
  const client = new FenghouServerClient({ baseUrl })
  client.setAccessToken('access-token')
  const result = await client.renewTaskLease('task-1', 'lease-token')
  assert.equal(result.data.status, 'RUNNING')
  assert.deepEqual(lastRequest, {
    url: '/api/v1/tasks/task-1/lease/renew',
    lease: 'lease-token',
  })
})

test('reports and reads task execution events', async () => {
  const client = new FenghouServerClient({ baseUrl })
  client.setAccessToken('access-token')
  const reported = await client.reportTaskEvent('task-1', 'lease-token', 'MODEL_STARTED', '开始', null)
  assert.equal(reported.data.id, 'event-1')
  assert.deepEqual(lastRequest, { url: '/api/v1/tasks/task-1/events', lease: 'lease-token' })
  const events = await client.taskEvents('task-1', 25)
  assert.equal(events.data[0].eventType, 'MODEL_STARTED')
  assert.deepEqual(lastRequest, {
    url: '/api/v1/tasks/task-1/events?limit=25',
    authorization: 'Bearer access-token',
  })
})

test('requeues a failed task for retry', async () => {
  const client = new FenghouServerClient({ baseUrl })
  client.setAccessToken('access-token')
  const result = await client.retryTask('task-1')
  assert.equal(result.data.status, 'QUEUED')
  assert.deepEqual(lastRequest, { url: '/api/v1/tasks/task-1/retry', authorization: 'Bearer access-token' })
})

test('cancels a running task through the platform client', async () => {
  const client = new FenghouServerClient({ baseUrl })
  client.setAccessToken('access-token')
  const result = await client.cancelTask('task-1')
  assert.equal(result.data.status, 'CANCELLED')
  assert.deepEqual(lastRequest, { url: '/api/v1/tasks/task-1/cancel', authorization: 'Bearer access-token' })
})
