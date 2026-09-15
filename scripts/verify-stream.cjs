'use strict'

/* ============================================================
 * M-Stream 端到端验证
 *
 * 打真实 HTTP 接口、用真实的 app/sse-client.cjs，而不是 mock。
 * 验证三件事：
 *   1. 创建任务后，设备流能在毫秒级把 task.available 推过来（即时派发的全部意义所在）
 *   2. 任务流能收到 快照 → DISPATCHED → RUNNING → 执行事件 → SUCCEEDED（含结果）
 *   3. 服务端在 health 里如实声明推送能力（客户端据此决定订阅还是轮询）
 *
 * 用法（先起一个服务端；本地可用 H2 内存库，不必装 Postgres/Redis）：
 *   FENGHOU_E2E_BASE=http://127.0.0.1:18080 node scripts/verify-stream.cjs
 *
 * 注意：若本机设了 HTTP_PROXY，请把 127.0.0.1 加进 NO_PROXY，
 * 否则请求会被代理拦掉（表现为 502 或 fetch failed）。
 * ============================================================ */

const assert = require('node:assert/strict')
const { readTuning } = require('../app/platform-connection.cjs')
const { SseClient } = require('../app/sse-client.cjs')

const BASE = process.env.FENGHOU_E2E_BASE || 'http://127.0.0.1:8080'
const results = []

function record(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log((ok ? '  ok  ' : ' FAIL ') + name + (detail ? '  — ' + detail : ''))
}

async function api(path, { method = 'GET', token, body, idempotencyKey } = {}) {
  const headers = { accept: 'application/json' }
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (token) headers.authorization = 'Bearer ' + token
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
  const response = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let parsed = null
  try { parsed = JSON.parse(text) } catch { parsed = null }
  return { status: response.status, body: parsed, raw: text }
}

async function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return false
}

/** 用真实客户端订阅一条流，把所有到达的事件按顺序收集起来。 */
function subscribe(path, token) {
  const bag = []
  const client = new SseClient({
    url: BASE + path,
    headers: { authorization: 'Bearer ' + token },
    tuning: readTuning({}),
  })
  client.onEvent = (event) => bag.push({ name: event.event, data: event.data, at: Date.now() })
  client.start()
  return { client, bag, has: (predicate) => bag.some(predicate) }
}

async function main() {
  const suffix = Date.now().toString(36)

  const health = await api('/api/v1/platform/health')
  const stream = health.body && health.body.data && health.body.data.stream
  record('服务端在 health 里声明推送能力', Boolean(stream && stream.enabled === true), JSON.stringify(stream))

  const registered = await api('/api/v1/auth/register', {
    method: 'POST',
    body: { username: 'e2e-' + suffix, password: 'correct-horse-42', displayName: 'E2E', tenantName: 'E2E 空间' },
  })
  assert.equal(registered.status, 200, '注册失败：' + registered.raw.slice(0, 200))
  const token = registered.body.data.accessToken

  const device = await api('/api/v1/devices', { method: 'POST', token, body: { name: 'E2E 节点' } })
  const deviceId = device.body.data.id

  const agentCreated = await api('/api/v1/agents', {
    method: 'POST',
    token,
    body: {
      name: 'E2E 助手', description: '流式验证', systemPrompt: '安全执行',
      modelConfig: { model: 'test' }, toolGrants: ['workspace.read'], knowledgeBindings: [],
    },
  })
  const agentId = agentCreated.body.data.agent.id
  await api('/api/v1/agents/' + agentId + '/publish', { method: 'POST', token })

  /* ---- 1) 设备流：任务创建后应立刻收到唤醒 ---- */

  const deviceFeed = subscribe('/api/v1/devices/' + encodeURIComponent(deviceId) + '/stream', token)
  record('设备流建立并收到初始快照',
    await waitFor(() => deviceFeed.has((e) => e.name === 'snapshot'), 5000),
    '实际收到：' + deviceFeed.bag.map((e) => e.name).join(','))

  const createdAt = Date.now()
  const created = await api('/api/v1/tasks', {
    method: 'POST', token, idempotencyKey: 'e2e-' + suffix,
    body: { agentId, deviceId, input: { text: '端到端验证' } },
  })
  const taskId = created.body.data.id
  const gotAvailable = await waitFor(() => deviceFeed.has((e) => e.name === 'task.available'), 5000)
  const availableMs = Date.now() - createdAt
  record('创建任务后设备流收到 task.available', gotAvailable, '耗时 ' + availableMs + ' ms')
  record('唤醒延迟远小于轮询周期（< 1000ms）', availableMs < 1000, availableMs + ' ms')

  const wakeUp = deviceFeed.bag.find((e) => e.name === 'task.available')
  const wakePayload = wakeUp ? JSON.parse(wakeUp.data) : {}
  record('唤醒载荷带 taskId 与指派设备，便于本机判断是否该起身',
    wakePayload.taskId === taskId && wakePayload.deviceId === deviceId, JSON.stringify(wakePayload))

  /* ---- 2) 任务流：状态与执行事件应逐个推过来 ---- */

  const taskFeed = subscribe('/api/v1/tasks/' + encodeURIComponent(taskId) + '/stream', token)
  const gotSnapshot = await waitFor(() => taskFeed.has((e) => e.name === 'snapshot'), 5000)
  const snapshot = gotSnapshot ? JSON.parse(taskFeed.bag.find((e) => e.name === 'snapshot').data) : {}
  record('任务流快照带当前状态，订阅方无需再补一次查询',
    Boolean(snapshot.task) && snapshot.task.status === 'QUEUED',
    snapshot.task ? 'status=' + snapshot.task.status : '无快照')

  const claimed = await api('/api/v1/devices/' + deviceId + '/tasks/claim', { method: 'POST', token })
  assert.equal(claimed.body.data.claimed, true, '认领失败')
  const lease = claimed.body.data.leaseToken

  const started = await fetch(BASE + '/api/v1/tasks/' + taskId + '/start', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'X-Task-Lease': lease },
  })
  assert.equal(started.status, 200, '开始任务失败：' + (await started.text()).slice(0, 200))

  record('认领后任务流收到 DISPATCHED',
    await waitFor(() => taskFeed.has((e) => e.name === 'status' && /DISPATCHED/.test(e.data))))
  record('开始时任务流收到 RUNNING',
    await waitFor(() => taskFeed.has((e) => e.name === 'status' && /RUNNING/.test(e.data))))

  const reported = await fetch(BASE + '/api/v1/tasks/' + taskId + '/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, 'X-Task-Lease': lease },
    body: JSON.stringify({ eventType: 'TOOL_REQUESTED', summary: '正在读取资料', details: { tool: 'workspace.read' } }),
  })
  assert.equal(reported.status, 200, '事件上报失败')
  record('执行事件实时到达任务流',
    await waitFor(() => taskFeed.has((e) => e.name === 'event' && /正在读取资料/.test(e.data))))

  const completed = await fetch(BASE + '/api/v1/tasks/' + taskId + '/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, 'X-Task-Lease': lease },
    body: JSON.stringify({ result: { text: '端到端结果已送达' } }),
  })
  assert.equal(completed.status, 200, '完成上报失败')
  record('完成事件自带结果，订阅方可直接渲染最终答复',
    await waitFor(() => taskFeed.has((e) => e.name === 'status' && /SUCCEEDED/.test(e.data) && /端到端结果已送达/.test(e.data))))

  deviceFeed.client.stop()
  taskFeed.client.stop()

  const failed = results.filter((item) => !item.ok)
  console.log('\n合计 ' + results.length + ' 项，失败 ' + failed.length + ' 项。')
  if (failed.length) {
    console.log('失败项：' + failed.map((item) => item.name).join(' | '))
    process.exit(1)
  }
}

main().catch((error) => {
  console.error('端到端验证异常：', (error && error.stack) || error)
  process.exit(2)
})
