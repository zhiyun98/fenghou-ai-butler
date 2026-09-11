'use strict'

const assert = require('node:assert/strict')
const http = require('node:http')
const { after, before, test } = require('node:test')
const { FenghouServerClient, normalizeBaseUrl } = require('../app/server-client.cjs')

let server
let baseUrl

before(async () => {
  server = http.createServer((request, response) => {
    response.setHeader('content-type', 'application/json')
    if (request.url === '/api/v1/platform/health') {
      response.end(JSON.stringify({ code: 'OK', data: { status: 'UP' } }))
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
