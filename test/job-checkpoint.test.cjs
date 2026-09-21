/**
 * job-checkpoint.test.cjs —— 作业断点
 *
 * 这里钉住的是「挂起之后能不能真的恢复」：
 *   - messages 原样留着（含 tool_calls / tool 角色）
 *   - 等待审批的断点不能被清理策略丢掉（丢了等于老板白批）
 *   - 落盘后换实例还能恢复
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { JobCheckpointStore, trimMessages, SUSPENDED, DONE, MAX_MESSAGES, MAX_CONTENT } = require('../app/job-checkpoint.cjs')

function tmpStore(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-cp-'))
  const file = path.join(dir, 'checkpoints.json')
  const store = new JobCheckpointStore({ getPath: () => file, ...opts })
  store.load()
  return { store, file, dir }
}

const MSG = [
  { role: 'system', content: '你是助理' },
  { role: 'user', content: '整理今天的笔记' },
  {
    role: 'assistant',
    content: null,
    tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.md"}' } }],
  },
  { role: 'tool', tool_call_id: 'call_1', content: '{"ok":true,"data":"内容"}' },
]

test('创建断点并取回，消息序列原样保留', () => {
  const { store } = tmpStore()
  const cp = store.create({ jobId: 'j1', taskId: 't1', title: '整理笔记', status: SUSPENDED, round: 1, waitingFor: ['da-1'], messages: MSG })
  assert.equal(cp.jobId, 'j1')
  const got = store.get('j1')
  assert.equal(got.messages.length, 4)
  assert.equal(got.messages[2].tool_calls[0].function.name, 'read_file')
  assert.equal(got.messages[3].tool_call_id, 'call_1')
  assert.deepEqual(got.waitingFor, ['da-1'])
})

test('patch 更新状态与轮次，updatedAt 跟着走', () => {
  const { store } = tmpStore()
  store.create({ jobId: 'j1', messages: MSG, status: SUSPENDED, createdAt: 1000, updatedAt: 1000 })
  const patched = store.patch('j1', { status: DONE, round: 3 })
  assert.equal(patched.status, DONE)
  assert.equal(patched.round, 3)
  assert.ok(patched.updatedAt > 1000)
})

test('重复 upsert 同一 jobId 不留两份', () => {
  const { store } = tmpStore()
  store.create({ jobId: 'j1', messages: MSG })
  store.upsert({ jobId: 'j1', messages: MSG, round: 2 })
  assert.equal(store.jobs.length, 1)
  assert.equal(store.get('j1').round, 2)
})

test('超长消息被截断（不要把断点文件写成几十 MB）', () => {
  const long = 'x'.repeat(MAX_CONTENT + 5000)
  const trimmed = trimMessages([{ role: 'user', content: long }])
  assert.equal(trimmed[0].content.length, MAX_CONTENT)
})

test('消息条数超限只留最近若干条', () => {
  const many = []
  for (let i = 0; i < MAX_MESSAGES + 20; i += 1) many.push({ role: 'user', content: 'm' + i })
  const trimmed = trimMessages(many)
  assert.equal(trimmed.length, MAX_MESSAGES)
  assert.equal(trimmed[trimmed.length - 1].content, 'm' + (MAX_MESSAGES + 19))
})

test('🔴 等待审批的断点不会被清理策略丢掉', () => {
  const { store } = tmpStore({ maxJobs: 2 })
  store.create({ jobId: 'waiting', messages: MSG, status: SUSPENDED, updatedAt: Date.now() - 10 })
  store.create({ jobId: 'old-done', messages: MSG, status: DONE, updatedAt: Date.now() - 9_000_000 })
  store.create({ jobId: 'another', messages: MSG, status: SUSPENDED })
  assert.ok(store.get('waiting'), '挂起中的断点必须还在')
  assert.equal(store.jobs.length <= 2, true)
})

test('remove 删除指定断点', () => {
  const { store } = tmpStore()
  store.create({ jobId: 'j1', messages: MSG })
  store.create({ jobId: 'j2', messages: MSG })
  assert.equal(store.remove('j1'), 1)
  assert.equal(store.get('j1'), null)
  assert.equal(store.remove('nope'), 0)
})

test('落盘：换个实例 load 回来还能恢复上下文', () => {
  const { store, file } = tmpStore()
  store.create({ jobId: 'j1', taskId: 't1', messages: MSG, status: SUSPENDED, round: 2 })
  const reloaded = new JobCheckpointStore({ getPath: () => file })
  reloaded.load()
  const got = reloaded.get('j1')
  assert.equal(got.round, 2)
  assert.equal(got.messages.length, 4)
  assert.equal(got.messages[2].tool_calls[0].id, 'call_1')
})

test('sweep 清理已完结且超龄的断点', () => {
  const { store } = tmpStore()
  store.create({ jobId: 'done1', messages: MSG, status: DONE, updatedAt: Date.now() - 100 })
  store.create({ jobId: 'susp1', messages: MSG, status: SUSPENDED, updatedAt: Date.now() - 100 })
  const n = store.sweep(Date.now())
  assert.equal(n, 1)
  assert.equal(store.get('done1'), null)
  assert.ok(store.get('susp1'))
})

test('list 可按状态过滤', () => {
  const { store } = tmpStore()
  store.create({ jobId: 'a', messages: MSG, status: SUSPENDED })
  store.create({ jobId: 'b', messages: MSG, status: DONE })
  assert.equal(store.list(SUSPENDED).length, 1)
  assert.equal(store.suspended().length, 1)
  assert.equal(store.list().length, 2)
})

test('切换用户后清空内存态', () => {
  const { store } = tmpStore()
  store.create({ jobId: 'a', messages: MSG })
  store.clear()
  assert.equal(store.jobs.length, 0)
  assert.equal(store._loaded, false)
})
