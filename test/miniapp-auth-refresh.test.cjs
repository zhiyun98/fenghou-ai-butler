'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')

function runtime(handler, initial = {}) {
  const storage = { ...initial }
  const requests = []
  const wx = {
    getStorageSync: (key) => storage[key] || '',
    setStorageSync: (key, value) => { storage[key] = value },
    request(options) {
      requests.push(options)
      const task = { abort() {}, onChunkReceived() {} }
      Promise.resolve().then(() => handler(options, requests.length)).then(
        (response) => options.success(response),
        (error) => options.fail(error),
      )
      return task
    },
  }
  const sse = { createUtf8Decoder() {}, createSseParser() {} }
  const scope = { module: { exports: {} }, wx, require: () => sse, setTimeout, clearTimeout, console }
  scope.exports = scope.module.exports
  const filename = path.join(__dirname, '..', 'miniapp', 'api.js')
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), scope, { filename })
  return { api: scope.module.exports, storage, requests }
}

test('平台请求 401 后刷新令牌并重试原请求', async () => {
  const env = runtime((options) => {
    if (options.url.endsWith('/api/v1/auth/refresh')) return { statusCode: 200, data: { code: 'OK', data: { accessToken: 'new-access', refreshToken: 'new-refresh' } } }
    if (options.header.Authorization === 'Bearer old-access') return { statusCode: 401, data: { code: 'UNAUTHORIZED' } }
    return { statusCode: 200, data: { code: 'OK', data: [{ id: 'd1' }] } }
  }, { fenghou_access_token: 'old-access', fenghou_refresh_token: 'old-refresh' })

  const result = await env.api.listDevices('https://api.example.com', 'old-access')
  assert.equal(result.code, 'OK')
  assert.equal(env.storage.fenghou_access_token, 'new-access')
  assert.equal(env.storage.fenghou_refresh_token, 'new-refresh')
  assert.equal(env.requests.length, 3)
})

test('并发 401 共用一次刷新请求', async () => {
  let refreshCount = 0
  const env = runtime((options) => {
    if (options.url.endsWith('/api/v1/auth/refresh')) { refreshCount += 1; return { statusCode: 200, data: { code: 'OK', data: { accessToken: 'new-access', refreshToken: 'new-refresh' } } } }
    if (options.header.Authorization === 'Bearer old-access') return { statusCode: 401, data: {} }
    return { statusCode: 200, data: { code: 'OK', data: [] } }
  }, { fenghou_access_token: 'old-access', fenghou_refresh_token: 'old-refresh' })

  await Promise.all([
    env.api.listDevices('https://api.example.com', 'old-access'),
    env.api.listAgents('https://api.example.com', 'old-access'),
  ])
  assert.equal(refreshCount, 1)
})

test('缺少刷新令牌时返回重新登录提示', async () => {
  const env = runtime(() => ({ statusCode: 401, data: {} }), { fenghou_access_token: 'expired' })
  await assert.rejects(
    env.api.listDevices('https://api.example.com', 'expired'),
    /登录已过期，请重新登录/,
  )
})

