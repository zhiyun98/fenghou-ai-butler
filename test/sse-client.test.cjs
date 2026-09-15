'use strict'

const assert = require('node:assert/strict')
const http = require('node:http')
const { test } = require('node:test')
const { SseClient, createSseParser } = require('../app/sse-client.cjs')

/* ---------------- 解析器：纯函数，覆盖真实分片边界 ---------------- */

test('解析单条事件，取出事件名与数据', () => {
  const parser = createSseParser()
  const events = parser.push('event:snapshot\ndata:{"status":"QUEUED"}\n\n')
  assert.equal(events.length, 1)
  assert.equal(events[0].event, 'snapshot')
  assert.equal(events[0].data, '{"status":"QUEUED"}')
})

test('多行 data 按换行拼接，符合 SSE 规范', () => {
  const parser = createSseParser()
  const events = parser.push('data:第一行\ndata:第二行\n\n')
  assert.equal(events[0].data, '第一行\n第二行')
})

test('未收完的块留在缓冲区，不会提前成事件', () => {
  const parser = createSseParser()
  assert.deepEqual(parser.push('event:status\ndata:{"a"'), [])
  const events = parser.push(':1}\n\n')
  assert.equal(events.length, 1)
  assert.equal(events[0].data, '{"a":1}')
})

test('注释行与空字段不成事件（代理保活常用注释）', () => {
  const parser = createSseParser()
  assert.deepEqual(parser.push(':keep-alive\n\n'), [])
  assert.deepEqual(parser.push('\n\n'), [])
})

test('\\r 与 \\n 落在不同分片时不会被误判成事件边界', () => {
  const parser = createSseParser()
  // 真实网络里 \r\n\r\n 完全可能被切成 "\r\n\r" + "\n"：若预先把 \r\n 归一化，这里会切出一个残缺事件。
  assert.deepEqual(parser.push('data:甲\r\n\r'), [])
  const events = parser.push('\n')
  assert.equal(events.length, 1)
  assert.equal(events[0].data, '甲')
})

test('CRLF 分隔符同样解析得出来', () => {
  const parser = createSseParser()
  const events = parser.push('event:ping\r\ndata:{"intervalMs":20000}\r\n\r\n')
  assert.equal(events[0].event, 'ping')
  assert.equal(events[0].data, '{"intervalMs":20000}')
})

test('一次分片可含多条事件，按顺序全部返回', () => {
  const parser = createSseParser()
  const events = parser.push('event:a\ndata:1\n\nevent:b\ndata:2\n\n')
  assert.deepEqual(events.map((item) => item.event), ['a', 'b'])
})

test('字段值只去掉一个前导空格，保留其余内容', () => {
  const parser = createSseParser()
  const events = parser.push('data:  两个空格\n\n')
  assert.equal(events[0].data, ' 两个空格')
})

/* ---------------- 客户端：对着真实 http 服务端跑 ---------------- */

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const close = (server) => new Promise((resolve) => server.close(() => resolve()))
const baseOf = (server) => `http://127.0.0.1:${server.address().port}`

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return false
}

test('从真实端点接收事件，并带上约定的请求头', async () => {
  let received = null
  const server = http.createServer((request, response) => {
    received = { accept: request.headers.accept, authorization: request.headers.authorization }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write('event:snapshot\ndata:{"task":{"status":"QUEUED"}}\n\n')
    setTimeout(() => response.write('event:status\ndata:{"status":"RUNNING"}\n\n'), 30)
  })
  await listen(server)
  const events = []
  const client = new SseClient({
    url: `${baseOf(server)}/api/v1/devices/d1/stream`,
    headers: { authorization: 'Bearer access-token' },
    tuning: { streamBackoffMs: [20], streamIdleTimeoutMs: 2000 },
    onEvent: (event) => events.push(event),
  })
  try {
    client.start()
    assert.ok(await waitFor(() => events.length >= 2), '应在超时前收到两条事件')
    assert.deepEqual(events.map((item) => item.event), ['snapshot', 'status'])
    assert.equal(events[1].data, '{"status":"RUNNING"}')
    assert.deepEqual(received, { accept: 'text/event-stream', authorization: 'Bearer access-token' })
  } finally {
    client.stop()
    await close(server)
  }
})

test('端点返回非 200 时回调状态码，并按退避阶梯重连', async () => {
  let requests = 0
  const server = http.createServer((request, response) => {
    requests += 1
    response.writeHead(503, { 'content-type': 'application/json' })
    response.end('{"code":"STREAM_DISABLED"}')
  })
  await listen(server)
  const rejected = []
  const client = new SseClient({
    url: `${baseOf(server)}/stream`,
    // 阶梯给两项，验证失败计数会沿阶梯前进而不是一直用同一档
    tuning: { streamBackoffMs: [20, 40], streamIdleTimeoutMs: 2000 },
    onRejected: (status) => rejected.push(status),
  })
  try {
    client.start()
    assert.ok(await waitFor(() => rejected.length >= 1), '应报告被拒绝')
    assert.equal(rejected[0], 503)
    assert.ok(await waitFor(() => requests >= 3), '应在退避后继续重连')
    assert.ok(client.snapshot().attempt >= 2, '失败计数应随重连累加')
    assert.equal(client.snapshot().reachable, false)
  } finally {
    client.stop()
    await close(server)
  }
})

test('服务端关闭连接后自动重连并重新拉取快照', async () => {
  let connections = 0
  const server = http.createServer((request, response) => {
    connections += 1
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write(`event:snapshot\ndata:{"round":${connections}}\n\n`)
    // 只掐断第一条：之后保持连接，这样「重连成功后状态恢复」才是可确定断言的事实
    if (connections === 1) response.end()
  })
  await listen(server)
  const events = []
  const client = new SseClient({
    url: `${baseOf(server)}/stream`,
    tuning: { streamBackoffMs: [20], streamIdleTimeoutMs: 2000 },
    onEvent: (event) => events.push(event),
  })
  try {
    client.start()
    assert.ok(await waitFor(() => connections >= 2), '断开后应自动重连')
    assert.ok(await waitFor(() => events.length >= 2), '重连后应再次收到快照')
    assert.equal(events[0].data, '{"round":1}')
    // 收到过数据就把退避阶梯清零：重连不该越退越久
    assert.ok(await waitFor(() => client.snapshot().reachable), '重连成功后应恢复为可达')
    assert.equal(client.snapshot().attempt, 0, '成功接收数据后退避阶梯应清零')
  } finally {
    client.stop()
    await close(server)
  }
})

test('静默超时会主动重连，不会一直挂在死链路上', async () => {
  let connections = 0
  const server = http.createServer((request, response) => {
    connections += 1
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write(`event:snapshot\ndata:{"round":${connections}}\n\n`)
    // 此后不再写任何数据，也不关闭 —— 典型的「连接看着还在、其实已经死了」
  })
  await listen(server)
  const client = new SseClient({
    url: `${baseOf(server)}/stream`,
    tuning: { streamBackoffMs: [20], streamIdleTimeoutMs: 150 },
    onEvent: () => {},
  })
  try {
    client.start()
    assert.ok(await waitFor(() => connections >= 2), '静默超时后应重连')
  } finally {
    client.stop()
    await close(server)
  }
})

test('stop() 之后不再重连', async () => {
  let requests = 0
  const server = http.createServer((request, response) => {
    requests += 1
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end()
  })
  await listen(server)
  const client = new SseClient({
    url: `${baseOf(server)}/stream`,
    tuning: { streamBackoffMs: [20], streamIdleTimeoutMs: 2000 },
  })
  try {
    client.start()
    assert.ok(await waitFor(() => requests >= 1))
    client.stop()
    const settled = requests
    await new Promise((resolve) => setTimeout(resolve, 120))
    assert.equal(requests, settled, 'stop 之后不应再发起连接')
  } finally {
    await close(server)
  }
})
