/**
 * industry-roles.test.cjs —— 行业角色 → 机器人助手（后台逻辑）
 *
 * 这个文件守护的是「注册后选角色」这条链路不会骗人：
 *   1. 没选过要如实说没选过，并且**照样返回一个能用的助手**（不能 undefined）；
 *   2. 选了要能落盘，重开还在；
 *   3. 选了不存在的角色要明确拒绝，且**不能把已选好的冲掉**；
 *   4. 目录以后下线某个角色时，老用户**不能崩**，要回退到默认；
 *   5. 文件损坏当作「还没选」，让界面重新引导。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { IndustryRoleStore, INDUSTRY_ROLES, DEFAULT_ROLE_ID } = require('../app/industry-roles.cjs')

function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-ir-'))
  return { dir, file: path.join(dir, 'industry-role.json') }
}

function build() {
  const p = tmp()
  const store = new IndustryRoleStore({ getPath: () => p.file })
  store.load()
  return { store, file: p.file }
}

test('目录给出可选行业角色，每项都带助手与形象标识', () => {
  const { store } = build()
  const list = store.list()
  assert.ok(list.length >= 3, '至少要有几个行业可挑')
  // 用户点名要的三种形象
  const ids = list.map((r) => r.id)
  for (const id of ['student', 'boss', 'finance']) {
    assert.ok(ids.includes(id), `目录里应包含 ${id} 形象`)
  }
  for (const item of list) {
    assert.ok(item.industry && item.role, '每项都要有行业与角色名')
    assert.ok(item.assistant, '每项都要带助手配置')
    assert.ok(item.assistant.figure, '形象标识必须给（界面将来按它画）')
    assert.ok(item.assistant.name && item.assistant.prompt, '助手要有名字与人格说明')
  }
})

test('没选过：如实说没选，但仍返回一个可用的默认助手', () => {
  const { store } = build()
  assert.equal(store.hasSelection(), false)
  const cur = store.current()
  assert.equal(cur.id, DEFAULT_ROLE_ID, '没选过应回退到默认角色')
  assert.equal(cur.fallback, true, '要告诉界面这是兜底结果，好再引导一次选择')
  assert.ok(cur.assistant.name, '兜底助手也必须可用，界面不用处理 undefined')
})

test('选择后落盘，重新加载还在（持久化）', () => {
  const { store, file } = build()
  const picked = store.select('student')
  assert.equal(picked.ok, true)
  assert.equal(picked.role.id, 'student')
  assert.equal(store.hasSelection(), true)
  assert.equal(store.current().assistant.figure, 'student')

  // 换一个实例读同一份文件 = 模拟重开应用
  const again = new IndustryRoleStore({ getPath: () => file })
  again.load()
  assert.equal(again.hasSelection(), true)
  assert.equal(again.current().id, 'student')
  assert.equal(again.current().fallback, false)
})

test('选一个不存在的角色：明确拒绝，且不动已经选好的', () => {
  const { store } = build()
  store.select('finance')
  const bad = store.select('不存在的行业')
  assert.equal(bad.ok, false)
  assert.match(bad.message, /没有这个行业角色/)
  // 关键：不能被冲掉
  assert.equal(store.hasSelection(), true)
  assert.equal(store.current().id, 'finance')
})

test('目录里已下线该角色：回退默认，不崩', () => {
  const { store, file } = build()
  // 直接造一份"老用户选过、但那个角色后来被下线"的落盘数据
  fs.writeFileSync(file, JSON.stringify({ version: 1, roleId: '已下线的老角色', selectedAt: Date.now() }))
  const again = new IndustryRoleStore({ getPath: () => file })
  again.load()
  assert.equal(again.hasSelection(), false, '失效的选择当没选过')
  const cur = again.current()
  assert.equal(cur.id, DEFAULT_ROLE_ID, '回退到默认角色')
  assert.ok(cur.assistant.name, '仍然返回可用助手')
})

test('落盘文件损坏：当作还没选，不抛异常', () => {
  const { store, file } = build()
  fs.writeFileSync(file, '{ 这不是合法 JSON')
  let again
  assert.doesNotThrow(() => {
    again = new IndustryRoleStore({ getPath: () => file })
    again.load()
  })
  assert.equal(again.hasSelection(), false)
  assert.equal(again.current().id, DEFAULT_ROLE_ID)
})

test('换行业：重新选择会覆盖，而不是并存', () => {
  const { store } = build()
  store.select('boss')
  store.select('dev')
  assert.equal(store.current().id, 'dev')
  assert.equal(store.current().assistant.figure, 'dev')
})

test('clear 只清内存；要记下来得再 persist（与项目其他 store 一致）', () => {
  const { store, file } = build()
  store.select('legal')
  store.clear()
  assert.equal(store.hasSelection(), false, '内存里已清掉')
  // 只 clear 不写盘：磁盘上仍是旧的，重开还是原来那个角色
  const reread = new IndustryRoleStore({ getPath: () => file })
  reread.load()
  assert.equal(reread.current().id, 'legal', '没 persist 就不该改动磁盘')

  // clear + persist = 真正「清掉并记住已清」
  store.clear()
  store.persist()
  const again = new IndustryRoleStore({ getPath: () => file })
  again.load()
  assert.equal(again.hasSelection(), false)
  assert.equal(again.current().fallback, true)
})

test('默认角色必须真实存在于目录里', () => {
  // 兜底常量如果写错，上面所有回退逻辑都会变成返回 undefined
  const ids = INDUSTRY_ROLES.map((r) => r.id)
  assert.ok(ids.includes(DEFAULT_ROLE_ID), 'DEFAULT_ROLE_ID 必须是目录里真实存在的 id')
})
