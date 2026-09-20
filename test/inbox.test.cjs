'use strict'

/**
 * 收件箱单测。
 *
 * 重点钉住一条红线：处置（采纳 / 驳回）**只改状态，不产生任何副作用**。
 * 产物文本、来源、时间都必须原样保留 —— 一旦将来有人在这里「顺手执行点什么」，
 * 下面第 2 条断言会立刻失败。
 */

const test = require('node:test')
const assert = require('node:assert')
const os = require('node:os')
const fs = require('node:fs')
const path = require('node:path')
const { InboxStore, PENDING, ACCEPTED, REJECTED } = require('../app/inbox.cjs')

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenghou-inbox-'))
  return new InboxStore({ getPath: () => path.join(dir, 'inbox.json'), log: () => {} })
}

test('投递后进入待处置，计数正确', () => {
  const s = makeStore()
  s.load()
  const item = s.add({ source: '内容运营', title: '日报', text: '今天写了三篇稿子' })
  assert.equal(item.status, PENDING)
  assert.equal(s.pendingCount(), 1)
  assert.equal(s.list()[0].title, '日报')
  assert.equal(s.list()[0].source, '内容运营')
})

test('批量采纳：只改状态，产物原样保留（零副作用）', () => {
  const s = makeStore()
  s.load()
  const a = s.add({ title: 'A', text: '产物 A' })
  const b = s.add({ title: 'B', text: '产物 B' })
  const c = s.add({ title: 'C', text: '产物 C' })

  const n = s.decide([a.id, b.id], ACCEPTED)
  assert.equal(n, 2)
  assert.equal(s.pendingCount(), 1)

  // 关键：被采纳项的产物一字未动，只是状态变了
  const after = s.list()
  assert.equal(after.find((i) => i.id === a.id).text, '产物 A')
  assert.equal(after.find((i) => i.id === a.id).status, ACCEPTED)
  assert.ok(after.find((i) => i.id === a.id).decidedAt)
  // 未被选中的不受影响
  assert.equal(after.find((i) => i.id === c.id).status, PENDING)
})

test('批量驳回同样只改状态', () => {
  const s = makeStore()
  s.load()
  const a = s.add({ title: 'A', text: 'x' })
  assert.equal(s.decide([a.id], REJECTED), 1)
  assert.equal(s.get(a.id).status, REJECTED)
  assert.equal(s.pendingCount(), 0)
})

test('重复处置同一状态不重复计数', () => {
  const s = makeStore()
  s.load()
  const a = s.add({ title: 'A', text: 'x' })
  assert.equal(s.decide([a.id], ACCEPTED), 1)
  assert.equal(s.decide([a.id], ACCEPTED), 0)
})

test('空 id 列表与不存在的 id 都返回 0', () => {
  const s = makeStore()
  s.load()
  s.add({ title: 'A', text: 'x' })
  assert.equal(s.decide([], ACCEPTED), 0)
  assert.equal(s.decide(['不存在的id'], ACCEPTED), 0)
  assert.equal(s.remove([]), 0)
})

test('删除按 id 生效', () => {
  const s = makeStore()
  s.load()
  const a = s.add({ title: 'A', text: 'x' })
  const b = s.add({ title: 'B', text: 'y' })
  assert.equal(s.remove([a.id]), 1)
  assert.equal(s.list().length, 1)
  assert.equal(s.get(b.id).title, 'B')
})

test('超出上限只保留最新的 200 条', () => {
  const s = makeStore()
  s.load()
  for (let i = 0; i < 205; i++) s.add({ title: '第' + i + '条', text: 'x' })
  assert.equal(s.list().length, 200)
  // 最新投递的排最前，说明裁掉的是最旧的
  assert.equal(s.list()[0].title, '第204条')
})

test('落盘后能重新读出（按账户文件隔离）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenghou-inbox-'))
  const file = path.join(dir, 'inbox.json')
  const a = new InboxStore({ getPath: () => file, log: () => {} })
  a.load()
  a.add({ title: '持久化', text: '内容' })

  const b = new InboxStore({ getPath: () => file, log: () => {} })
  b.load()
  assert.equal(b.list().length, 1)
  assert.equal(b.list()[0].title, '持久化')
})

test('clear 清空内存态（切换账户用）', () => {
  const s = makeStore()
  s.load()
  s.add({ title: 'A', text: 'x' })
  assert.equal(s.list().length, 1)
  s.clear()
  assert.equal(s.list().length, 0)
  assert.equal(s.pendingCount(), 0)
})

test('脏数据不崩：null、非法状态都能归一化', () => {
  const s = makeStore()
  s.load()
  const item = s._normalize(null)
  assert.equal(item.status, PENDING)
  assert.equal(item.title, '未命名')
  const weird = s._normalize({ status: '乱写', title: '正常', ok: false })
  assert.equal(weird.status, PENDING)
  assert.equal(weird.ok, false)
})

test('失败产物也能投递（ok=false）', () => {
  const s = makeStore()
  s.load()
  const item = s.add({ source: '财务助理', title: '日报失败', text: 'API 超时', ok: false })
  assert.equal(item.ok, false)
  assert.equal(s.get(item.id).ok, false)
})
