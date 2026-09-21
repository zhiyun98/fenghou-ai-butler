/**
 * deferred-approval.test.cjs —— 延期审批队列
 *
 * 这里测的不是「能不能批」，而是**三条性质有没有真的保住**：
 *   1. 指纹绑定参数（改一个字符就批不上）
 *   2. 一次性（消费过就不能再用）
 *   3. 会过期（超时显式落 EXPIRED，不是假装还有效）
 * 再加一条：老板要求的是「批量处置」，所以批量决定与单个 consume 都要对。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  DeferredApprovalStore,
  fingerprintOf,
  PENDING,
  APPROVED,
  REJECTED,
  EXPIRED,
  CONSUMED,
} = require('../app/deferred-approval.cjs')

function tmpStore(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-da-'))
  const file = path.join(dir, 'deferred.json')
  const store = new DeferredApprovalStore({ getPath: () => file, ...opts })
  store.load()
  return { store, file, dir }
}

test('指纹：对象键顺序不同算同一个指纹', () => {
  const a = fingerprintOf('write_file', { path: 'a.txt', content: 'x' })
  const b = fingerprintOf('write_file', { content: 'x', path: 'a.txt' })
  assert.equal(a, b)
})

test('指纹：参数哪怕差一个字符也是两个指纹', () => {
  const a = fingerprintOf('write_file', { path: 'a.txt' })
  const b = fingerprintOf('write_file', { path: 'b.txt' })
  assert.notEqual(a, b)
})

test('登记后处于待批，带 jobId 便于归类', () => {
  const { store } = tmpStore()
  const item = store.enqueue({ jobId: 'j1', tool: 'write_file', args: { path: 'a.txt' }, round: 2 })
  assert.equal(item.status, PENDING)
  assert.equal(item.jobId, 'j1')
  assert.equal(item.round, 2)
  assert.equal(store.pendingCount(), 1)
  assert.ok(item.argsPreview.includes('a.txt'))
})

test('同一指纹重复登记只留一条（不把收件箱刷重复）', () => {
  const { store } = tmpStore()
  const first = store.enqueue({ jobId: 'j1', tool: 'write_file', args: { path: 'a.txt' } })
  const second = store.enqueue({ jobId: 'j1', tool: 'write_file', args: { path: 'a.txt' } })
  assert.equal(second.id, first.id)
  assert.equal(second.duplicated, true)
  assert.equal(store.items.length, 1)
})

test('待批超过上限时拒绝登记（跑飞的作业不能刷爆队列）', () => {
  const { store } = tmpStore({ maxPending: 2 })
  store.enqueue({ jobId: 'j1', tool: 't', args: { n: 1 } })
  store.enqueue({ jobId: 'j1', tool: 't', args: { n: 2 } })
  assert.throws(
    () => store.enqueue({ jobId: 'j1', tool: 't', args: { n: 3 } }),
    (e) => e.code === 'DEFERRED_LIMIT',
  )
})

test('批准后才放行，且只能消费一次（一次性）', () => {
  const { store } = tmpStore()
  const item = store.enqueue({ jobId: 'j1', tool: 'write_file', args: { path: 'a.txt' } })
  // 没批准就去消费，必须挡住
  assert.throws(() => store.consume(item.id, { tool: 'write_file', fingerprint: item.fingerprint }), (e) => e.code === 'DEFERRED_NOT_APPROVED')
  assert.equal(store.decide([item.id], 'APPROVE'), 1)
  const consumed = store.consume(item.id, { tool: 'write_file', fingerprint: item.fingerprint })
  assert.equal(consumed.status, CONSUMED)
  assert.throws(() => store.consume(item.id, { tool: 'write_file', fingerprint: item.fingerprint }), (e) => e.code === 'DEFERRED_ALREADY_CONSUMED')
})

test('🔴 批准之后改动参数：消费时指纹对不上，必须拦下', () => {
  const { store } = tmpStore()
  const item = store.enqueue({ jobId: 'j1', tool: 'write_file', args: { path: 'safe.txt' } })
  store.decide([item.id], 'APPROVE')
  // 模型拿着旧批准去写另一个文件
  const evil = fingerprintOf('write_file', { path: 'C:/Windows/evil.txt' })
  assert.throws(
    () => store.consume(item.id, { tool: 'write_file', fingerprint: evil }),
    (e) => e.code === 'DEFERRED_FINGERPRINT_MISMATCH',
  )
})

test('🔴 批准之后换工具：工具名对不上，必须拦下', () => {
  const { store } = tmpStore()
  const item = store.enqueue({ jobId: 'j1', tool: 'read_file', args: { path: 'a.txt' } })
  store.decide([item.id], 'APPROVE')
  assert.throws(
    () => store.consume(item.id, { tool: 'delete_file', fingerprint: item.fingerprint }),
    (e) => e.code === 'DEFERRED_TOOL_MISMATCH',
  )
})

test('驳回后不能放行，也不能「先拒后批」把结果翻回来', () => {
  const { store } = tmpStore()
  const item = store.enqueue({ jobId: 'j1', tool: 'write_file', args: { path: 'a.txt' } })
  store.decide([item.id], 'REJECT', '这个文件不该动')
  assert.throws(() => store.consume(item.id, { fingerprint: item.fingerprint }), (e) => e.code === 'DEFERRED_REJECTED')
  // 已决的条目再批一次应无效
  assert.equal(store.decide([item.id], 'APPROVE'), 0)
  assert.equal(store.get(item.id).status, REJECTED)
  assert.equal(store.get(item.id).note, '这个文件不该动')
})

test('批量决定：一次勾多条，只影响勾中的', () => {
  const { store } = tmpStore()
  const a = store.enqueue({ jobId: 'j1', tool: 'r', args: { n: 1 } })
  const b = store.enqueue({ jobId: 'j2', tool: 'r', args: { n: 2 } })
  const c = store.enqueue({ jobId: 'j3', tool: 'r', args: { n: 3 } })
  assert.equal(store.decide([a.id, b.id], 'APPROVE'), 2)
  assert.equal(store.get(a.id).status, APPROVED)
  assert.equal(store.get(b.id).status, APPROVED)
  assert.equal(store.get(c.id).status, PENDING)
  // 重复决定不应重复计数
  assert.equal(store.decide([a.id], 'APPROVE'), 0)
})

test('会过期：TTL 之后自动落为 EXPIRED，不能再批也不能放行', () => {
  const { store } = tmpStore({ ttlMs: 60_000 })
  const at = Date.now()
  const item = store.enqueue({ jobId: 'j1', tool: 'write_file', args: { path: 'a.txt' } }, at)
  const later = at + 61_000
  store.sweep(later)
  assert.equal(store.get(item.id).status, EXPIRED)
  assert.equal(store.decide([item.id], 'APPROVE', '', later), 0)
  assert.throws(() => store.consume(item.id, { fingerprint: item.fingerprint, at: later }), (e) => e.code === 'DEFERRED_EXPIRED')
})

test('已批准但在批准有效期外才执行：同样作废（TTL 对批准后依然生效）', () => {
  const { store } = tmpStore({ ttlMs: 60_000 })
  const at = Date.now()
  const item = store.enqueue({ jobId: 'j1', tool: 'write_file', args: { path: 'a.txt' } }, at)
  store.decide([item.id], 'APPROVE', '', at)
  const later = at + 61_000
  assert.throws(() => store.consume(item.id, { fingerprint: item.fingerprint, at: later }), (e) => e.code === 'DEFERRED_EXPIRED')
  assert.equal(store.get(item.id).status, EXPIRED)
})

test('作业中止：把它名下还在等待的请求全部作废', () => {
  const { store } = tmpStore()
  store.enqueue({ jobId: 'j1', tool: 'a', args: { n: 1 } })
  store.enqueue({ jobId: 'j1', tool: 'b', args: { n: 2 } })
  store.enqueue({ jobId: 'j2', tool: 'c', args: { n: 3 } })
  assert.equal(store.cancelPendingForJob('j1'), 2)
  assert.equal(store.get(store.forJob('j2')[0].id).status, PENDING)
  assert.equal(store.pendingCount(), 1)
})

test('落盘：换个实例 load 回来状态与指纹都还在', () => {
  const { store, file } = tmpStore()
  const item = store.enqueue({ jobId: 'j1', tool: 'write_file', args: { path: 'a.txt' } })
  store.decide([item.id], 'APPROVE')

  const reloaded = new DeferredApprovalStore({ getPath: () => file })
  reloaded.load()
  assert.equal(reloaded.items.length, 1)
  assert.equal(reloaded.get(item.id).status, APPROVED)
  const ok = reloaded.consume(item.id, { tool: 'write_file', fingerprint: item.fingerprint })
  assert.equal(ok.status, CONSUMED)
})

test('决定只能是 APPROVE / REJECT', () => {
  const { store } = tmpStore()
  const item = store.enqueue({ jobId: 'j1', tool: 'x', args: {} })
  assert.throws(() => store.decide([item.id], 'MAYBE'), (e) => e.code === 'DEFERRED_DECISION_INVALID')
})

test('切换用户后清空内存态，不会串号到上一个用户', () => {
  const { store } = tmpStore()
  store.enqueue({ jobId: 'j1', tool: 'x', args: {} })
  store.clear()
  assert.equal(store.items.length, 0)
  assert.equal(store._loaded, false)
})
