'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { DEFAULTS, ENV_MAP, readConfig, createApprovalGate, previewArgs } = require('../app/local-approval.cjs')

const T0 = 1_700_000_000_000

function gate(options = {}) {
  return createApprovalGate({ ttlMs: 1000, maxPending: 3, ...options })
}

/* ---------------- 配置 ---------------- */

test('没有环境变量时返回默认值', () => {
  const config = readConfig({})
  assert.equal(config.ttlMs, DEFAULTS.ttlMs)
  assert.equal(config.maxPending, DEFAULTS.maxPending)
})

test('环境变量可覆盖，非法值回落默认', () => {
  assert.equal(readConfig({ FENGHOU_APPROVAL_TTL_MS: '60000' }).ttlMs, 60000)
  assert.equal(readConfig({ FENGHOU_APPROVAL_MAX_PENDING: '2' }).maxPending, 2)
  for (const bad of ['', '0', '-5', 'abc']) {
    assert.equal(readConfig({ FENGHOU_APPROVAL_TTL_MS: bad }).ttlMs, DEFAULTS.ttlMs, `bad=${bad}`)
  }
})

test('映射表只能指向 DEFAULTS 里已有的字段', () => {
  for (const field of Object.values(ENV_MAP)) {
    assert.ok(field in DEFAULTS, `映射字段 ${field} 不在 DEFAULTS 中`)
  }
})

/* ---------------- 基本流转 ---------------- */

test('登记后处于待批状态', () => {
  const approvals = gate()
  const record = approvals.request({ tool: 'workspace.write', args: { path: 'a.md' }, risk: 'HIGH', fingerprint: 'fp1', at: T0 })
  assert.equal(record.status, 'PENDING')
  assert.equal(record.tool, 'workspace.write')
  assert.equal(record.expiresAt, T0 + 1000)
  assert.equal(approvals.size, 1)
  assert.equal(approvals.list('PENDING', T0).length, 1)
})

test('批准后消费一次成功，第二次被拒', () => {
  const approvals = gate()
  const { id } = approvals.request({ tool: 'workspace.write', fingerprint: 'fp1', risk: 'HIGH', at: T0 })
  approvals.decide(id, 'APPROVE', '看起来没问题', T0 + 10)

  const consumed = approvals.consume(id, { tool: 'workspace.write', fingerprint: 'fp1', at: T0 + 20 })
  assert.equal(consumed.status, 'CONSUMED')
  assert.equal(consumed.note, '看起来没问题')

  assert.throws(
    () => approvals.consume(id, { tool: 'workspace.write', fingerprint: 'fp1', at: T0 + 30 }),
    (error) => error.code === 'APPROVAL_ALREADY_CONSUMED',
  )
})

test('拒绝后不能消费', () => {
  const approvals = gate()
  const { id } = approvals.request({ tool: 'workspace.write', fingerprint: 'fp1', risk: 'HIGH', at: T0 })
  approvals.decide(id, 'REJECT', '这次不写', T0 + 10)
  assert.throws(
    () => approvals.consume(id, { tool: 'workspace.write', fingerprint: 'fp1', at: T0 + 20 }),
    (error) => error.code === 'APPROVAL_REJECTED',
  )
})

test('未批准就消费会被拒', () => {
  const approvals = gate()
  const { id } = approvals.request({ tool: 'workspace.write', fingerprint: 'fp1', risk: 'HIGH', at: T0 })
  assert.throws(
    () => approvals.consume(id, { tool: 'workspace.write', fingerprint: 'fp1', at: T0 + 1 }),
    (error) => error.code === 'APPROVAL_NOT_APPROVED',
  )
})

/* ---------------- 三条不可退让的约束 ---------------- */

test('指纹不符时拒绝消费 —— 批准的是「这些参数」，不是「这个工具」', () => {
  // 这是最关键的一条：否则模型只要在批准后换掉参数，就能借旧批准做另一件事。
  const approvals = gate()
  const { id } = approvals.request({ tool: 'workspace.write', fingerprint: 'fp-a', risk: 'HIGH', at: T0 })
  approvals.decide(id, 'APPROVE', '', T0 + 10)
  assert.throws(
    () => approvals.consume(id, { tool: 'workspace.write', fingerprint: 'fp-b', at: T0 + 20 }),
    (error) => error.code === 'APPROVAL_FINGERPRINT_MISMATCH',
  )
})

test('工具名不符时拒绝消费', () => {
  const approvals = gate()
  const { id } = approvals.request({ tool: 'workspace.write', fingerprint: 'fp', risk: 'HIGH', at: T0 })
  approvals.decide(id, 'APPROVE', '', T0 + 10)
  assert.throws(
    () => approvals.consume(id, { tool: 'workspace.delete', fingerprint: 'fp', at: T0 + 20 }),
    (error) => error.code === 'APPROVAL_TOOL_MISMATCH',
  )
})

test('过了有效期就作废，即使已经批准', () => {
  const approvals = gate()
  const { id } = approvals.request({ tool: 'workspace.write', fingerprint: 'fp', risk: 'HIGH', at: T0 })
  approvals.decide(id, 'APPROVE', '', T0 + 10)
  assert.throws(
    () => approvals.consume(id, { tool: 'workspace.write', fingerprint: 'fp', at: T0 + 1001 }),
    (error) => error.code === 'APPROVAL_EXPIRED',
  )
})

test('超时后再做决定会被拒，而不是把作废的审批复活', () => {
  const approvals = gate()
  const { id } = approvals.request({ tool: 'workspace.write', fingerprint: 'fp', risk: 'HIGH', at: T0 })
  assert.throws(
    () => approvals.decide(id, 'APPROVE', '', T0 + 1001),
    (error) => error.code === 'APPROVAL_ALREADY_DECIDED',
  )
})

/* ---------------- 边界 ---------------- */

test('不能对同一条审批做两次决定', () => {
  const approvals = gate()
  const { id } = approvals.request({ tool: 'workspace.write', fingerprint: 'fp', risk: 'HIGH', at: T0 })
  approvals.decide(id, 'APPROVE', '', T0)
  assert.throws(
    () => approvals.decide(id, 'REJECT', '', T0 + 1),
    (error) => error.code === 'APPROVAL_ALREADY_DECIDED',
  )
  // 先批后拒不能把结果翻回来
  assert.equal(approvals.list('APPROVED', T0 + 2).length, 1)
})

test('决定只能是 APPROVE 或 REJECT', () => {
  const approvals = gate()
  const { id } = approvals.request({ tool: 'workspace.write', fingerprint: 'fp', risk: 'HIGH', at: T0 })
  assert.throws(
    () => approvals.decide(id, 'MAYBE', '', T0),
    (error) => error.code === 'APPROVAL_DECISION_INVALID',
  )
})

test('未知审批 id 会报明确错误', () => {
  const approvals = gate()
  assert.throws(() => approvals.decide('nope', 'APPROVE'), (error) => error.code === 'APPROVAL_NOT_FOUND')
  assert.throws(() => approvals.consume('nope', {}), (error) => error.code === 'APPROVAL_NOT_FOUND')
})

test('待批数量达到上限后拒绝新请求', () => {
  const approvals = gate({ maxPending: 2 })
  approvals.request({ tool: 't', fingerprint: 'a', at: T0 })
  approvals.request({ tool: 't', fingerprint: 'b', at: T0 })
  assert.throws(
    () => approvals.request({ tool: 't', fingerprint: 'c', at: T0 }),
    (error) => error.code === 'APPROVAL_LIMIT',
  )
})

test('cancel 只对等待中的生效', () => {
  const approvals = gate()
  const first = approvals.request({ tool: 't', fingerprint: 'a', at: T0 })
  const second = approvals.request({ tool: 't', fingerprint: 'b', at: T0 })
  approvals.decide(second.id, 'APPROVE', '', T0)

  assert.equal(approvals.cancel(first.id, T0 + 1).status, 'EXPIRED')
  // 已批准的不会被 cancel 改回
  assert.equal(approvals.cancel(second.id, T0 + 1).status, 'APPROVED')
})

test('cancelAllPending 撤销全部等待中的审批', () => {
  const approvals = gate({ maxPending: 9 })
  approvals.request({ tool: 't', fingerprint: 'a', at: T0 })
  approvals.request({ tool: 't', fingerprint: 'b', at: T0 })
  const approved = approvals.request({ tool: 't', fingerprint: 'c', at: T0 })
  approvals.decide(approved.id, 'APPROVE', '', T0)

  assert.equal(approvals.cancelAllPending(T0 + 1), 2)
  assert.equal(approvals.list('PENDING', T0 + 2).length, 0)
  assert.equal(approvals.list('APPROVED', T0 + 2).length, 1)
})

test('prune 只清理已结束的，不动等待中的', () => {
  const approvals = gate({ maxPending: 9 })
  const ids = []
  for (let i = 0; i < 5; i += 1) ids.push(approvals.request({ tool: 't', fingerprint: String(i), at: T0 + i }).id)
  approvals.decide(ids[0], 'APPROVE', '', T0 + 10)
  approvals.decide(ids[1], 'REJECT', '', T0 + 10)

  const removed = approvals.prune(3)
  assert.ok(removed >= 1)
  // 等待中的不能被清掉 —— 清掉等于用户永远等不到那个弹窗
  assert.equal(approvals.list('PENDING', T0 + 20).length, 3)
})

test('快照带参数摘要，但不含完整参数（弹窗只需摘要）', () => {
  const approvals = gate()
  const long = 'x'.repeat(500)
  const record = approvals.request({ tool: 'workspace.write', args: { path: 'a.md', content: long }, fingerprint: 'fp', at: T0 })
  assert.ok(record.argsPreview.length < 200)
  assert.ok(record.argsPreview.includes('a.md'))
  assert.equal(record.args, undefined, '完整参数不应被存进审批记录')
})

test('previewArgs 处理不可序列化的入参', () => {
  const circular = {}
  circular.self = circular
  assert.equal(typeof previewArgs(circular), 'string')
  assert.equal(previewArgs(undefined), '')
  assert.equal(previewArgs({ a: 1 }), '{"a":1}')
})
