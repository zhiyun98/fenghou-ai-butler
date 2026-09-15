'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const {
  DEFAULTS,
  ENV_MAP,
  ENV_FLAGS,
  readTuning,
  readFlag,
  backoffDelay,
  createConnectionState,
} = require('../app/platform-connection.cjs')

/* ---------------- 参数读取 ---------------- */

test('没有任何环境变量时，返回默认值', () => {
  const tuning = readTuning({})
  assert.equal(tuning.heartbeatIntervalMs, DEFAULTS.heartbeatIntervalMs)
  assert.equal(tuning.executorIntervalMs, DEFAULTS.executorIntervalMs)
  assert.equal(tuning.requestTimeoutMs, DEFAULTS.requestTimeoutMs)
  assert.deepEqual(tuning.heartbeatBackoffMs, DEFAULTS.heartbeatBackoffMs)
})

test('环境变量能覆盖对应参数', () => {
  const tuning = readTuning({
    FENGHOU_PLATFORM_HEARTBEAT_MS: '45000',
    FENGHOU_PLATFORM_EXECUTOR_MS: '2000',
    FENGHOU_PLATFORM_REQUEST_TIMEOUT_MS: '9000',
  })
  assert.equal(tuning.heartbeatIntervalMs, 45000)
  assert.equal(tuning.executorIntervalMs, 2000)
  assert.equal(tuning.requestTimeoutMs, 9000)
})

test('非法环境变量被忽略并回落到默认值，而不是抛错', () => {
  for (const bad of ['', '0', '-1', 'abc', 'NaN', undefined, null]) {
    const tuning = readTuning({ FENGHOU_PLATFORM_HEARTBEAT_MS: bad })
    assert.equal(tuning.heartbeatIntervalMs, DEFAULTS.heartbeatIntervalMs, `bad=${String(bad)}`)
  }
})

test('未映射的环境变量不产生副作用', () => {
  const tuning = readTuning({ FENGHOU_SOMETHING_ELSE: '123' })
  assert.deepEqual(Object.keys(tuning).sort(), Object.keys(DEFAULTS).sort())
  // 映射表只能指向 DEFAULTS 里已有的字段：写错字段名不会报错、只会静默失效，
  // 所以这里逐项校验，而不是数一遍映射表有几条。
  for (const field of [...Object.values(ENV_MAP), ...Object.values(ENV_FLAGS)]) {
    assert.ok(field in DEFAULTS, `映射字段 ${field} 不在 DEFAULTS 中`)
  }
})

test('返回值是深拷贝，改动不会污染 DEFAULTS', () => {
  const tuning = readTuning({})
  tuning.heartbeatBackoffMs.push(999999)
  tuning.streamBackoffMs.push(999999)
  tuning.heartbeatIntervalMs = 1
  assert.notEqual(DEFAULTS.heartbeatBackoffMs.length, tuning.heartbeatBackoffMs.length)
  assert.notEqual(DEFAULTS.streamBackoffMs.length, tuning.streamBackoffMs.length)
  assert.equal(DEFAULTS.heartbeatIntervalMs, 60_000)
})

/* ---------------- 流式推送参数（M-Stream） ---------------- */

test('默认开启流式推送，且兜底轮询远长于纯轮询间隔', () => {
  const tuning = readTuning({})
  assert.equal(tuning.streamEnabled, true)
  // 流负责即时唤醒，兜底轮询只兜住漏推的事件，所以应当明显长于执行器轮询间隔
  assert.ok(tuning.streamIdlePollMs > tuning.executorIntervalMs)
})

test('布尔环境变量按常见写法解析，空值回落默认', () => {
  assert.equal(readFlag(undefined), null)
  assert.equal(readFlag(''), null)
  assert.equal(readFlag('1'), true)
  assert.equal(readFlag('true'), true)
  for (const off of ['0', 'false', 'OFF', 'No', 'disabled']) {
    assert.equal(readFlag(off), false, `off=${off}`)
  }
})

test('可用环境变量整体关掉流式推送以退回轮询', () => {
  assert.equal(readTuning({ FENGHOU_PLATFORM_STREAM: '0' }).streamEnabled, false)
  assert.equal(readTuning({ FENGHOU_PLATFORM_STREAM: 'off' }).streamEnabled, false)
  assert.equal(readTuning({ FENGHOU_PLATFORM_STREAM: '1' }).streamEnabled, true)
})

test('流式推送的数值参数可覆盖，非法值回落', () => {
  const tuning = readTuning({
    FENGHOU_PLATFORM_STREAM_IDLE_POLL_MS: '120000',
    FENGHOU_PLATFORM_STREAM_IDLE_TIMEOUT_MS: '45000',
  })
  assert.equal(tuning.streamIdlePollMs, 120000)
  assert.equal(tuning.streamIdleTimeoutMs, 45000)
  const fallback = readTuning({ FENGHOU_PLATFORM_STREAM_IDLE_POLL_MS: 'abc' })
  assert.equal(fallback.streamIdlePollMs, DEFAULTS.streamIdlePollMs)
})

/* ---------------- 阶梯退避 ---------------- */

test('退避按阶梯取值，超出后用末项封顶', () => {
  const ladder = [1000, 2000, 4000]
  assert.equal(backoffDelay(1, ladder), 1000)
  assert.equal(backoffDelay(2, ladder), 2000)
  assert.equal(backoffDelay(3, ladder), 4000)
  assert.equal(backoffDelay(4, ladder), 4000, '第 4 次仍用末项')
  assert.equal(backoffDelay(99, ladder), 4000, '远超过长度也用末项')
})

test('退避入参异常时取第一项而不是崩掉', () => {
  const ladder = [1000, 2000]
  assert.equal(backoffDelay(0, ladder), 1000)
  assert.equal(backoffDelay(-5, ladder), 1000)
  assert.equal(backoffDelay(1.9, ladder), 1000)
})

test('空阶梯返回 0，调用方据此退化为立即重试', () => {
  assert.equal(backoffDelay(3, []), 0)
  assert.equal(backoffDelay(3, null), 0)
})

/* ---------------- 连接状态机 ---------------- */

test('初始状态乐观：视为可达、无失败', () => {
  const state = createConnectionState()
  const snap = state.snapshot(1000)
  assert.equal(snap.reachable, true)
  assert.equal(snap.failureCount, 0)
  assert.equal(snap.nextRetryInMs, 0)
  assert.equal(snap.lastError, '')
})

test('失败会累加计数并给出下次重试倒计时', () => {
  const state = createConnectionState()
  const at = 1_000_000
  state.markFailure(new Error('连接平台超时'), 5000, at)
  const snap = state.snapshot(at)
  assert.equal(snap.reachable, false)
  assert.equal(snap.failureCount, 1)
  assert.equal(snap.lastError, '连接平台超时')
  assert.equal(snap.nextRetryInMs, 5000)

  // 时间走掉 2 秒后，剩余倒计时应缩短
  assert.equal(state.snapshot(at + 2000).nextRetryInMs, 3000)
  // 到点后归零，不再出现负数
  assert.equal(state.snapshot(at + 9000).nextRetryInMs, 0)
})

test('连续失败持续累加，直到成功才复位', () => {
  const state = createConnectionState()
  state.markFailure(new Error('a'), 1000, 1000)
  state.markFailure(new Error('b'), 1000, 2000)
  assert.equal(state.snapshot(2000).failureCount, 2)

  const wasFailing = state.markOk(3000)
  assert.equal(wasFailing, true, '成功时告知调用方「刚恢复」')
  const snap = state.snapshot(3000)
  assert.equal(snap.reachable, true)
  assert.equal(snap.failureCount, 0)
  assert.equal(snap.lastOkAt, 3000)
})

test('「刚恢复」标记只上报一次', () => {
  const state = createConnectionState()
  state.markFailure(new Error('断网'), 1000, 1000)
  state.markOk(2000)
  assert.equal(state.takeRecovered(), true, '第一次取到')
  assert.equal(state.takeRecovered(), false, '取走后不再重复上报')
})

test('从未失败过时成功不产生「恢复」标记', () => {
  const state = createConnectionState()
  assert.equal(state.markOk(1000), false)
  assert.equal(state.takeRecovered(), false)
})

test('失败原因缺失时给出可读的兜底文案', () => {
  const state = createConnectionState()
  state.markFailure(undefined, 100, 1000)
  assert.equal(state.snapshot(1000).lastError, '未知错误')
})

test('setRetryDelay 只改倒计时，不把失败计数算两遍', () => {
  const state = createConnectionState()
  state.markFailure(new Error('断网'), 0, 1000)
  assert.equal(state.snapshot(1000).failureCount, 1)

  state.setRetryDelay(20000, 1000)
  const snap = state.snapshot(1000)
  assert.equal(snap.failureCount, 1, '失败计数不应被重复累加')
  assert.equal(snap.nextRetryInMs, 20000)
  assert.equal(state.snapshot(21000).nextRetryInMs, 0, '到点后倒计时归零')
})

test('已恢复时迟到的 setRetryDelay 不会把状态改回「重试中」', () => {
  const state = createConnectionState()
  state.markFailure(new Error('断网'), 0, 1000)
  state.markOk(2000)
  state.setRetryDelay(30000, 2000)
  const snap = state.snapshot(2000)
  assert.equal(snap.reachable, true)
  assert.equal(snap.nextRetryInMs, 0)
})
