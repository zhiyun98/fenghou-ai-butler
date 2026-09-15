'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')

/**
 * 用假的 `wx` 把 miniapp/api.js 的流式订阅状态机跑起来。
 *
 * 本机没有小程序运行时，真机行为无法验证；但「收到什么事件、什么时候算完、什么时候该回落轮询」
 * 全是纯逻辑，可以在这里覆盖。剩下真正需要真机确认的只有一件事：
 * 微信是否真的按 `enableChunked` 分块回调 —— 而那正是 supported 判断与回落兜底所兜住的。
 *
 * 小程序文件是 CommonJS，但仓库根 package.json 是 "type": "module"，
 * 直接 require 会被当成 ESM，所以统一用 vm 按 CJS 语义加载。
 */

const MINIAPP_DIR = path.join(__dirname, '..', 'miniapp')

function loadInSandbox(filename, sandbox) {
  const scope = Object.assign({ module: { exports: {} } }, sandbox)
  scope.exports = scope.module.exports
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), scope, { filename })
  return scope.module.exports
}

/** 造一份带假 wx 的小程序运行环境，返回 api 与本轮捕获到的请求记录。 */
function createRuntime() {
  const sse = loadInSandbox(path.join(MINIAPP_DIR, 'sse.js'), {})

  const requests = []
  const wx = {
    request(options) {
      const listeners = []
      const record = {
        options: options,
        aborted: false,
        emit(chunk) { listeners.forEach((handler) => handler({ data: chunk })) },
        abort() { record.aborted = true },
        onChunkReceived(handler) { listeners.push(handler) },
      }
      requests.push(record)
      return record
    },
  }

  const api = loadInSandbox(path.join(MINIAPP_DIR, 'api.js'), {
    wx: wx,
    require: (spec) => {
      if (spec === './sse' || spec === './sse.js') return sse
      throw new Error('测试里未预料的 require：' + spec)
    },
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    console: console,
  })

  return { api, requests, lastRequest: () => requests[requests.length - 1] }
}

/** 按给定字节区间切出 ArrayBuffer（模拟网络分片）。 */
function slice(utf8Buffer, from, to) {
  const part = utf8Buffer.subarray(from, to)
  return part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength)
}

const TERMINAL_TASK = '{"task":{"id":"t1","status":"SUCCEEDED","result":{"text":"已完成"}},"events":[{"id":"e0","summary":"已排队"}]}'

test('快照即终态时兑现结果，并关掉请求', async () => {
  const runtime = createRuntime()
  const updates = []
  const handle = runtime.api.watchTask('http://127.0.0.1:8791', 'token', 't1', (task, events) => updates.push({ task, events }))
  assert.equal(handle.supported, true)
  handle.done.catch(() => {})

  runtime.lastRequest().emit(slice(Buffer.from('event:snapshot\ndata:' + TERMINAL_TASK + '\n\n', 'utf8'), 0, Infinity))
  const task = await handle.done

  assert.equal(task.status, 'SUCCEEDED')
  assert.equal(updates.length, 1)
  assert.equal(updates[0].events.length, 1)
  assert.equal(updates[0].events[0].summary, '已排队')
  assert.equal(runtime.lastRequest().aborted, true)
})

test('请求头带事件流标记与鉴权，走的是任务流端点', async () => {
  const runtime = createRuntime()
  const handle = runtime.api.watchTask('http://127.0.0.1:8791/', 'tok-1', 'task x', () => {})
  handle.done.catch(() => {})
  const options = runtime.lastRequest().options

  assert.equal(options.url, 'http://127.0.0.1:8791/api/v1/tasks/task%20x/stream')
  assert.equal(options.enableChunked, true)
  assert.equal(options.header.accept, 'text/event-stream')
  assert.equal(options.header.Authorization, 'Bearer tok-1')
  handle.close()
})

test('状态推进与执行事件都会刷新，且事件是累积的', async () => {
  const runtime = createRuntime()
  const updates = []
  const handle = runtime.api.watchTask('http://127.0.0.1:8791', 'token', 't1', (task, events) => updates.push({ status: task.status, count: events.length }))
  handle.done.catch(() => {})

  const request = runtime.lastRequest()
  request.emit(slice(Buffer.from('event:snapshot\ndata:{"task":{"status":"QUEUED"},"events":[]}\n\n', 'utf8'), 0, Infinity))
  request.emit(slice(Buffer.from('event:event\ndata:{"id":"e1","summary":"正在读取资料"}\n\n', 'utf8'), 0, Infinity))
  request.emit(slice(Buffer.from('event:status\ndata:{"status":"RUNNING"}\n\n', 'utf8'), 0, Infinity))

  assert.equal(updates.length, 3)
  assert.equal(updates[0].status, 'QUEUED')
  assert.equal(updates[1].count, 1, '执行事件应被累积进事件列表')
  assert.equal(updates[2].status, 'RUNNING')
  assert.equal(updates[2].count, 1, '状态变更不改动事件列表')
  handle.close()
})

test('心跳不触发界面刷新', async () => {
  const runtime = createRuntime()
  let updates = 0
  const handle = runtime.api.watchTask('http://127.0.0.1:8791', 'token', 't1', () => { updates += 1 })
  handle.done.catch(() => {})

  runtime.lastRequest().emit(slice(Buffer.from('event:ping\ndata:{"intervalMs":20000}\n\n', 'utf8'), 0, Infinity))
  assert.equal(updates, 0)
  handle.close()
})

test('静默超时会被拒绝，交给调用方回落轮询', async () => {
  const runtime = createRuntime()
  const handle = runtime.api.watchTask('http://127.0.0.1:8791', 'token', 't1', () => {}, { idleTimeout: 60 })
  handle.done.catch(() => {})

  // 一个字节都不给：模拟「连接看着还在、其实已经死了」
  await assert.rejects(handle.done, /静默超时/)
  assert.equal(runtime.lastRequest().aborted, true)
})

test('心跳到达会重置静默计时，长任务不会被误判为断线', async () => {
  const runtime = createRuntime()
  const handle = runtime.api.watchTask('http://127.0.0.1:8791', 'token', 't1', () => {}, { idleTimeout: 80 })
  handle.done.catch(() => {})
  const request = runtime.lastRequest()

  // 在超时前持续收到心跳，应当一直不超时
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 30))
    request.emit(slice(Buffer.from('event:ping\ndata:{"intervalMs":20}\n\n', 'utf8'), 0, Infinity))
  }
  let rejected = false
  await Promise.race([
    handle.done.then(() => {}, () => { rejected = true }),
    new Promise((resolve) => setTimeout(resolve, 30)),
  ])
  assert.equal(rejected, false, '有心跳时不该判超时')
  handle.close()
})

test('基础库不支持分块接收时如实报告并立刻收掉请求', () => {
  // 换一个不提供 onChunkReceived 的 request 返回值，模拟旧基础库
  const plainRecord = { aborted: false, abort() { plainRecord.aborted = true } }
  const sse = loadInSandbox(path.join(MINIAPP_DIR, 'sse.js'), {})
  const api = loadInSandbox(path.join(MINIAPP_DIR, 'api.js'), {
    wx: { request: () => plainRecord },
    require: (spec) => {
      if (spec === './sse' || spec === './sse.js') return sse
      throw new Error('测试里未预料的 require：' + spec)
    },
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    console: console,
  })

  const handle = api.watchTask('http://127.0.0.1:8791', 'token', 't1', () => {})
  assert.equal(handle.supported, false, '不支持时应如实报告，让调用方直接走轮询')
  assert.equal(typeof handle.done, 'undefined', '不支持时不该给出一个永远不兑现的 Promise')
  assert.equal(plainRecord.aborted, true, '应立即收掉请求，不占着连接')
  handle.close()
})

test('close() 会让等待方收到拒绝，从而触发回落或退出', async () => {
  const runtime = createRuntime()
  const handle = runtime.api.watchTask('http://127.0.0.1:8791', 'token', 't1', () => {})
  handle.done.catch(() => {})
  handle.close()
  await assert.rejects(handle.done, /已关闭/)
  // 重复 close 不应有副作用
  handle.close()
})

test('中文摘要被切在任意字节边界也不影响状态机', async () => {
  const payload =
    'event:snapshot\ndata:{"task":{"status":"QUEUED"},"events":[]}\n\n' +
    'event:event\ndata:{"id":"e1","summary":"正在读取资料","details":{"tool":"workspace.read"}}\n\n' +
    'event:status\ndata:{"status":"SUCCEEDED","result":{"text":"端到端结果已送达"}}\n\n'
  const bytes = Buffer.from(payload, 'utf8')

  for (let cut = 1; cut < bytes.length; cut += 17) {
    const runtime = createRuntime()
    const updates = []
    const handle = runtime.api.watchTask('http://127.0.0.1:8791', 'token', 't1', (task, events) => updates.push({ status: task.status, events }))
    handle.done.catch(() => {})

    const request = runtime.lastRequest()
    request.emit(slice(bytes, 0, cut))
    request.emit(slice(bytes, cut, bytes.length))

    const task = await handle.done
    assert.equal(task.status, 'SUCCEEDED', `切点 ${cut}`)
    assert.equal(task.result.text, '端到端结果已送达', `切点 ${cut} 处中文结果丢失`)
    const last = updates[updates.length - 1]
    assert.equal(last.events.length, 1, `切点 ${cut} 处事件丢失`)
    assert.equal(last.events[0].summary, '正在读取资料', `切点 ${cut} 处中文摘要丢失`)
  }
})
