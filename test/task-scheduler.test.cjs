'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { computeNextRun, validateTask, LocalTaskStore } = require('../app/task-scheduler.cjs')

const DAY = 24 * 60 * 60 * 1000

test('computeNextRun: 每天定时，今天未过则取今天', () => {
  // 用本地时区构造一个「今天 09:00」且参考时间早于它的时刻
  const base = new Date()
  base.setHours(0, 0, 0, 0)
  const from = base.getTime() + 8 * 60 * 60 * 1000 // 今天 08:00
  const next = computeNextRun({ kind: 'daily', time: '09:00' }, from)
  assert.equal(next, base.getTime() + 9 * 60 * 60 * 1000) // 今天 09:00
})

test('computeNextRun: 每天定时，今天已过则取明天', () => {
  const base = new Date()
  base.setHours(0, 0, 0, 0)
  const from = base.getTime() + 10 * 60 * 60 * 1000 // 今天 10:00
  const next = computeNextRun({ kind: 'daily', time: '09:00' }, from)
  assert.equal(next, base.getTime() + DAY + 9 * 60 * 60 * 1000) // 明天 09:00
})

test('computeNextRun: 指定星期几，跳过不命中的天', () => {
  // 找一个最近的「下周一」作为预期
  const base = new Date()
  base.setHours(0, 0, 0, 0)
  const from = base.getTime() + 12 * 60 * 60 * 1000
  const next = computeNextRun({ kind: 'daily', time: '08:30', weekdays: [1] }, from) // 周一
  const d = new Date(next)
  assert.equal(d.getDay(), 1)
  assert.equal(d.getHours(), 8)
  assert.equal(d.getMinutes(), 30)
  assert.ok(next >= from)
})

test('computeNextRun: 间隔任务按分钟累加', () => {
  const from = Date.now()
  const next = computeNextRun({ kind: 'interval', minutes: 30 }, from)
  assert.equal(next - from, 30 * 60 * 1000)
})

test('validateTask: 拒绝空名称与空指令', () => {
  assert.throws(() => validateTask({ name: '', prompt: '做点事' }), /名称/)
  assert.throws(() => validateTask({ name: '任务', time: '09:00', prompt: '  ' }), /指令/)
})

test('validateTask: 拒绝非法时间', () => {
  assert.throws(() => validateTask({ name: 't', kind: 'daily', time: '25:00', prompt: 'x' }), /时间/)
  assert.throws(() => validateTask({ name: 't', kind: 'daily', time: '9:5', prompt: 'x' }), /HH:MM/)
})

test('validateTask: 拒绝非法间隔', () => {
  assert.throws(() => validateTask({ name: 't', kind: 'interval', minutes: 0, prompt: 'x' }), /间隔/)
})

test('LocalTaskStore: 增改删与下次运行时间', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenghou-tasks-'))
  const store = new LocalTaskStore({ getPath: () => path.join(dir, 'tasks.json'), log: () => {} })
  store.load()

  const created = store.create({ name: '晨报', kind: 'daily', time: '08:00', prompt: '写晨报' })
  assert.ok(created.id && created.nextRunAt > Date.now())

  const listed = store.list()
  assert.equal(listed.length, 1)

  const updated = store.update(created.id, { name: '晚报到', time: '20:00' })
  assert.equal(updated.name, '晚报到')
  assert.equal(updated.time, '20:00')

  // 持久化后重新加载仍可读
  const store2 = new LocalTaskStore({ getPath: () => path.join(dir, 'tasks.json'), log: () => {} })
  store2.load()
  assert.equal(store2.get(created.id).name, '晚报到')

  store2.remove(created.id)
  assert.equal(store2.list().length, 0)
})

test('LocalTaskStore: 记录写入轮转上限', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenghou-tasks-'))
  const store = new LocalTaskStore({ getPath: () => path.join(dir, 'tasks.json'), log: () => {} })
  store.load()
  const t = store.create({ name: 't', kind: 'interval', minutes: 60, prompt: 'x' })
  for (let i = 0; i < 40; i++) store.record(t.id, { ok: true, summary: 'r' + i, durationMs: 1 })
  assert.ok(store.get(t.id).records.length <= 30)
  assert.equal(store.get(t.id).lastRunAt != null, true)
})
