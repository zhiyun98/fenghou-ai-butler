'use strict'

const test = require('node:test')
const assert = require('node:assert')
const {
  KINDS,
  MAX_FIELD_CHARS,
  clipText,
  normalizeEvent,
  toLine,
  parseLine,
  createAuditSink,
} = require('../app/approval-audit.cjs')
const { createApprovalGate } = require('../app/local-approval.cjs')

/** 内存版 fs：够 appendFileSync / readFileSync / existsSync / statSync / rename / unlink / mkdir 用 */
function memfs() {
  const files = new Map()
  return {
    files,
    existsSync: (p) => files.has(p),
    statSync: (p) => {
      const v = files.get(p)
      if (v === undefined) throw new Error('ENOENT ' + p)
      return { size: Buffer.byteLength(v, 'utf8') }
    },
    readFileSync: (p) => {
      const v = files.get(p)
      if (v === undefined) throw new Error('ENOENT ' + p)
      return v
    },
    appendFileSync: (p, data) => {
      files.set(p, String(files.get(p) || '') + String(data))
    },
    mkdirSync: () => {},
    renameSync: (from, to) => {
      const v = files.get(from)
      if (v === undefined) throw new Error('ENOENT ' + from)
      files.delete(from)
      files.set(to, v)
    },
    unlinkSync: (p) => {
      files.delete(p)
    },
  }
}

function sink(io, opts = {}) {
  return createAuditSink({
    getPath: () => '/u/approval-audit.jsonl',
    log: () => {},
    fs: io,
    ...opts,
  })
}

test('normalizeEvent: 只放行白名单字段，多传的一律丢弃', () => {
  const e = normalizeEvent({
    kind: 'DECIDE',
    id: 'ap-1',
    tool: 'workspace.write',
    risk: 'HIGH',
    fingerprint: 'fp-abc',
    status: 'APPROVED',
    note: 'ok',
    // 下面这些一律不该进来
    args: { path: 'C:/secret/full/content.txt' },
    password: 'hunter2',
    ts: 1700000000000,
  })
  assert.deepStrictEqual(Object.keys(e).sort(), [
    'at', 'fingerprint', 'id', 'kind', 'note', 'risk', 'status', 'tool', 'ts',
  ])
  assert.strictEqual(e.args, undefined)
  assert.strictEqual(e.password, undefined)
  assert.strictEqual(e.ts, 1700000000000)
})

test('normalizeEvent: 未知的 kind 返回 null（不是抛错）', () => {
  assert.strictEqual(normalizeEvent({ kind: 'WHATEVER' }), null)
  assert.strictEqual(normalizeEvent({}), null)
  assert.strictEqual(normalizeEvent(null), null)
  assert.strictEqual(normalizeEvent('not an object'), null)
})

test('normalizeEvent: 字段超长会被截断', () => {
  const e = normalizeEvent({ kind: 'REQUEST', note: 'x'.repeat(5000) })
  assert.ok(e.note.length <= MAX_FIELD_CHARS + 1)
})

test('normalizeEvent: 换行会被压平，不破坏 JSONL 行结构', () => {
  const e = normalizeEvent({ kind: 'DECIDE', note: '第一行\r\n第二行\t第三行' })
  assert.ok(!/[\r\n\t]/.test(e.note))
  // 整条事件序列化后必须只有一行
  assert.strictEqual(toLine(e).split('\n').length, 1)
})

test('toLine / parseLine 往返一致', () => {
  const e = normalizeEvent({
    kind: 'CONSUME', tool: 'workspace.write', fingerprint: 'fp-1', status: 'CONSUMED', ts: 1,
  })
  assert.deepStrictEqual(parseLine(toLine(e)), e)
})

test('parseLine: 脏行返回 null，不抛', () => {
  assert.strictEqual(parseLine(''), null)
  assert.strictEqual(parseLine('   '), null)
  assert.strictEqual(parseLine('not json'), null)
  assert.strictEqual(parseLine('{"kind":"NOPE"}'), null)
  assert.strictEqual(parseLine('123'), null)
  assert.strictEqual(parseLine(null), null)
})

test('append: 写入一行 JSONL', () => {
  const io = memfs()
  const s = sink(io)
  assert.strictEqual(s.append({ kind: 'REQUEST', tool: 't', fingerprint: 'f', status: 'PENDING' }), true)
  const raw = io.files.get('/u/approval-audit.jsonl')
  assert.strictEqual(raw.split('\n').filter(Boolean).length, 1)
  assert.strictEqual(parseLine(raw).kind, 'REQUEST')
})

test('append: 非法事件返回 false 且不写文件', () => {
  const io = memfs()
  const s = sink(io)
  assert.strictEqual(s.append({ kind: 'BOGUS' }), false)
  assert.strictEqual(io.files.has('/u/approval-audit.jsonl'), false)
})

test('🔴 append 永不抛错：写盘失败只是返回 false', () => {
  const io = memfs()
  io.appendFileSync = () => { throw new Error('ENOSPC: 磁盘已满') }
  const s = sink(io)
  assert.doesNotThrow(() => {
    assert.strictEqual(s.append({ kind: 'DECIDE', status: 'APPROVED' }), false)
  })
})

test('🔴 append 永不抛错：getPath 抛异常也要吞掉', () => {
  const s = createAuditSink({
    getPath: () => { throw new Error('尚未登录') },
    log: () => {},
    fs: memfs(),
  })
  assert.strictEqual(s.path(), '')
  assert.doesNotThrow(() => s.append({ kind: 'DECIDE', status: 'APPROVED' }))
})

test('tail: 只读最近 N 条，最新在前', () => {
  const io = memfs()
  const s = sink(io)
  for (let i = 1; i <= 5; i++) {
    s.append({ kind: 'DECIDE', id: 'ap-' + i, status: 'APPROVED', ts: i })
  }
  const tail = s.tail(3)
  assert.strictEqual(tail.length, 3)
  assert.deepStrictEqual(tail.map((e) => e.id), ['ap-5', 'ap-4', 'ap-3'])
})

test('tail: 文件不存在返回空数组（「还没留痕」≠ 出错）', () => {
  const s = sink(memfs())
  assert.deepStrictEqual(s.tail(), [])
  assert.strictEqual(s.count(), 0)
})

test('tail: 脏行跳过，不影响其余', () => {
  const io = memfs()
  io.files.set('/u/approval-audit.jsonl', '{"kind":"REQUEST","id":"a"}\n坏了的一行\n{"kind":"DECIDE","id":"b"}\n')
  const s = sink(io)
  const tail = s.tail(10)
  assert.strictEqual(tail.length, 2)
  assert.strictEqual(s.count(), 2)
})

test('轮转：超过上限后旧档改名 .1，当前档重新开始', () => {
  const io = memfs()
  // 上限调小，让第二条就触发轮转
  const s = sink(io, { maxBytes: 100 })
  s.append({ kind: 'DECIDE', id: 'a', note: 'x'.repeat(120), status: 'APPROVED' })
  s.append({ kind: 'DECIDE', id: 'b', status: 'APPROVED' })
  assert.ok(io.files.has('/u/approval-audit.jsonl.1'), '应产生一份旧档')
  assert.strictEqual(parseLine(io.files.get('/u/approval-audit.jsonl.1')).id, 'a')
  assert.strictEqual(parseLine(io.files.get('/u/approval-audit.jsonl')).id, 'b')
})

test('轮转：只保留一份旧档，更老的会被丢掉', () => {
  const io = memfs()
  const s = sink(io, { maxBytes: 100 })
  s.append({ kind: 'DECIDE', id: 'a', note: 'x'.repeat(120) })
  s.append({ kind: 'DECIDE', id: 'b', note: 'x'.repeat(120) })
  s.append({ kind: 'DECIDE', id: 'c' })
  assert.strictEqual(io.files.has('/u/approval-audit.jsonl.2'), false)
  assert.strictEqual(parseLine(io.files.get('/u/approval-audit.jsonl.1')).id, 'b')
})

test('轮转失败也不影响写入（宁可文件偏大，也不能丢留痕）', () => {
  const io = memfs()
  io.renameSync = () => { throw new Error('EPERM') }
  const s = sink(io, { maxBytes: 10 })
  assert.strictEqual(s.append({ kind: 'DECIDE', id: 'a', note: 'x'.repeat(200) }), true)
  assert.strictEqual(s.append({ kind: 'DECIDE', id: 'b' }), true)
  const raw = io.files.get('/u/approval-audit.jsonl')
  assert.strictEqual(raw.split('\n').filter(Boolean).length, 2)
})

test('审批门：不传 onEvent 时行为完全不变（钩子必须可选）', () => {
  const gate = createApprovalGate({ ttlMs: 1000, maxPending: 3 })
  const r = gate.request({ tool: 't', args: {}, fingerprint: 'f' })
  assert.strictEqual(r.status, 'PENDING')
  assert.strictEqual(gate.decide(r.id, 'APPROVE').status, 'APPROVED')
  assert.strictEqual(gate.consume(r.id, { tool: 't', fingerprint: 'f' }).status, 'CONSUMED')
})

test('审批门：完整生命周期都会留痕（REQUEST→DECIDE→CONSUME）', () => {
  const events = []
  const gate = createApprovalGate({ ttlMs: 60000, maxPending: 3, onEvent: (e) => events.push(e) })
  const r = gate.request({ tool: 'workspace.write', args: { path: '/a' }, fingerprint: 'fp-1', reason: '写文件' })
  gate.decide(r.id, 'APPROVE', '同意')
  gate.consume(r.id, { tool: 'workspace.write', fingerprint: 'fp-1' })
  assert.deepStrictEqual(events.map((e) => e.kind), ['REQUEST', 'DECIDE', 'CONSUME'])
  assert.strictEqual(events[0].status, 'PENDING')
  assert.strictEqual(events[1].status, 'APPROVED')
  assert.strictEqual(events[2].status, 'CONSUMED')
  // 工具名与指纹都要在，否则事后无法追溯「批准的是哪一次」
  assert.strictEqual(events[0].tool, 'workspace.write')
  assert.strictEqual(events[0].fingerprint, 'fp-1')
})

test('审批门：留痕里不含完整参数（只有摘要）', () => {
  const events = []
  const gate = createApprovalGate({ ttlMs: 60000, onEvent: (e) => events.push(e) })
  gate.request({
    tool: 'workspace.write',
    args: { path: 'C:/secret.txt', content: '敏感内容'.repeat(50) },
    fingerprint: 'fp-2',
  })
  const serialized = JSON.stringify(events)
  assert.ok(!serialized.includes('敏感内容'), '留痕里不该出现参数原文')
  assert.ok(!serialized.includes('C:/secret.txt'))
})

test('审批门：拒绝也要留痕，且状态是 REJECTED', () => {
  const events = []
  const gate = createApprovalGate({ ttlMs: 60000, onEvent: (e) => events.push(e) })
  const r = gate.request({ tool: 't', fingerprint: 'f' })
  gate.decide(r.id, 'REJECT', '不允许')
  const d = events.find((e) => e.kind === 'DECIDE')
  assert.strictEqual(d.status, 'REJECTED')
  assert.strictEqual(d.note, '不允许')
})

test('审批门：过期会留痕（批准了但没在有效期内执行）', () => {
  const events = []
  const gate = createApprovalGate({ ttlMs: 1000, onEvent: (e) => events.push(e) })
  const r = gate.request({ tool: 't', fingerprint: 'f', at: 0 })
  gate.decide(r.id, 'APPROVE', '', 10)
  assert.throws(() => gate.consume(r.id, { tool: 't', fingerprint: 'f', at: 5000 }))
  const exp = events.find((e) => e.kind === 'EXPIRE')
  assert.ok(exp, '过期必须留痕 —— 否则「批准了却没执行」无从查证')
  assert.strictEqual(exp.status, 'EXPIRED')
})

test('审批门：取消会留痕', () => {
  const events = []
  const gate = createApprovalGate({ ttlMs: 60000, onEvent: (e) => events.push(e) })
  const r = gate.request({ tool: 't', fingerprint: 'f' })
  gate.cancel(r.id)
  assert.strictEqual(events.find((e) => e.kind === 'CANCEL').status, 'EXPIRED')
})

test('🔴 审批门：onEvent 抛异常不能影响审批判定', () => {
  const gate = createApprovalGate({
    ttlMs: 60000,
    onEvent: () => { throw new Error('审计写挂了') },
  })
  const r = gate.request({ tool: 't', fingerprint: 'f' })
  assert.strictEqual(r.status, 'PENDING', '留痕挂了审批照样登记')
  assert.strictEqual(gate.decide(r.id, 'APPROVE').status, 'APPROVED')
  assert.strictEqual(gate.consume(r.id, { tool: 't', fingerprint: 'f' }).status, 'CONSUMED')
})

test('端到端：审批门接真实 sink，落盘后能读回来', () => {
  const io = memfs()
  const s = sink(io)
  const gate = createApprovalGate({ ttlMs: 60000, onEvent: (e) => s.append(e) })
  const r = gate.request({ tool: 'workspace.write', args: { path: '/x' }, fingerprint: 'fp-9' })
  gate.decide(r.id, 'APPROVE', '同意')
  gate.consume(r.id, { tool: 'workspace.write', fingerprint: 'fp-9' })

  const tail = s.tail(10)
  assert.strictEqual(tail.length, 3)
  // tail 是「最新在前」
  assert.deepStrictEqual(tail.map((e) => e.kind), ['CONSUME', 'DECIDE', 'REQUEST'])
  assert.strictEqual(s.count(), 3)
  // 每一条都必须能追溯到同一次审批
  for (const e of tail) assert.strictEqual(e.fingerprint, 'fp-9')
})

test('KINDS 白名单是封闭的', () => {
  assert.deepStrictEqual([...KINDS].sort(), ['CANCEL', 'CONSUME', 'DECIDE', 'EXPIRE', 'REQUEST'])
})

test('clipText: null / undefined 变成空串而不是 "null"', () => {
  assert.strictEqual(clipText(null), '')
  assert.strictEqual(clipText(undefined), '')
  assert.strictEqual(clipText(0), '0')
})
