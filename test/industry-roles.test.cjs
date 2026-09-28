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
const {
  IndustryRoleStore, INDUSTRY_ROLES, DEFAULT_ROLE_ID,
  toolsFor, validateRoleTools, setToolCatalogProvider,
} = require('../app/industry-roles.cjs')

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

/* ============================================================
 * 角色 → 默认工具集（能力分包 · 第 ② 步）
 *
 * 这一段守护的是「角色能带来工具建议，但绝不带来权限」。
 * 每一条都对应一个真实会犯的错，不是凑数。
 * ============================================================ */

/** 与工具注册表对齐的假清单（真实注册表只有 5 个工具，见 app/main.cjs） */
const FAKE_CATALOG = [
  { name: 'workspace.list', risk: 'READ' },
  { name: 'workspace.read', risk: 'READ' },
  { name: 'workspace.search', risk: 'READ' },
  { name: 'knowledge.search', risk: 'READ' },
  { name: 'workspace.write', risk: 'HIGH' },
]

test('每个角色都带默认工具集，且都真实存在于工具注册表', () => {
  const known = new Set(FAKE_CATALOG.map((t) => t.name))
  for (const item of INDUSTRY_ROLES) {
    assert.ok(Array.isArray(item.tools), `${item.id} 应有 tools 字段`)
    assert.ok(item.tools.length > 0, `${item.id} 的默认工具集不能为空`)
    for (const name of item.tools) {
      // 写错名字会变成「界面说配了 4 个、实际一个都不生效」，比没配更糟
      assert.ok(known.has(name), `${item.id} 引用了不存在的工具：${name}`)
    }
  }
})

test('🔴 任何角色的默认工具集都不含高风险工具', () => {
  const riskOf = new Map(FAKE_CATALOG.map((t) => [t.name, t.risk]))
  for (const item of INDUSTRY_ROLES) {
    for (const name of item.tools) {
      // 否则「选个角色」就等于「自动获得写入能力」，审批门整个被绕过
      assert.equal(riskOf.get(name), 'READ', `${item.id} 的默认集混入了高风险工具 ${name}`)
    }
  }
})

test('validateRoleTools 能抓出写错的工具名与高风险工具（校验本身有效）', () => {
  // 喂一份残缺的假清单，确认校验真的会报错 —— 否则它只是个摆设
  setToolCatalogProvider(() => FAKE_CATALOG)
  try {
    const good = validateRoleTools()
    assert.equal(good.ok, true, '真实目录应当是干净的：' + good.errors.join('；'))

    // 让注册表「不认识」绝大多数被引用的工具
    setToolCatalogProvider(() => [{ name: 'workspace.list', risk: 'READ' }])
    const bad = validateRoleTools()
    assert.equal(bad.ok, false, '引用了注册表里不存在的工具时必须报错')
    assert.match(bad.errors.join('；'), /不存在的工具/)
  } finally {
    setToolCatalogProvider(null)
  }
})

test('validateRoleTools 抓得住「高风险工具混进默认集」', () => {
  // 临时改造目录里的一项，模拟「有人给角色加了 workspace.write」
  const victim = INDUSTRY_ROLES.find((r) => r.id === 'finance')
  const backup = victim.tools
  victim.tools = ['workspace.list', 'workspace.write']
  setToolCatalogProvider(() => FAKE_CATALOG)
  try {
    const result = validateRoleTools()
    assert.equal(result.ok, false, '高风险工具进默认集必须被拦住')
    assert.match(result.errors.join('；'), /高风险工具/)
  } finally {
    victim.tools = backup
    setToolCatalogProvider(null)
  }
})

test('未注入工具清单时跳过校验，不连累模块可用', () => {
  // 校验依赖缺失不该让模块加载失败 —— 那是把「提醒」变成「应用起不来」
  setToolCatalogProvider(null)
  assert.equal(validateRoleTools().ok, true)
  assert.equal(toolsFor('dev').fallback, false, '跳过校验后功能仍应正常')
})

test('toolsFor 永远返回可用数组：未知角色回退默认，不返回 undefined', () => {
  // 与 current() / profileFor() 同一条兜底原则 —— 界面直接依赖它
  for (const bad of ['不存在的角色', '', null, undefined, 123]) {
    const r = toolsFor(bad)
    assert.ok(Array.isArray(r.tools), `toolsFor(${String(bad)}) 必须返回数组`)
    assert.ok(r.tools.length > 0, `toolsFor(${String(bad)}) 不能返回空集`)
    assert.equal(r.roleId, DEFAULT_ROLE_ID, '未知角色应回退到默认角色的集')
    assert.equal(r.fallback, true)
  }
  const hit = toolsFor('student')
  assert.equal(hit.fallback, false)
  assert.equal(hit.roleId, 'student')
})

test('🔴 切角色重算白名单：完全覆盖，绝不继承旧角色的授权', () => {
  const { store } = build()
  // 场景：用户在 boss 角色下手动开了写入权限
  store.select('boss')
  const withWrite = { enabled: true, allowed: ['workspace.list', 'workspace.write'] }

  // 切到 student（其默认集不含 workspace.write）
  store.select('student')
  const next = store.recomputeToolGrants(withWrite)

  assert.ok(!next.allowed.includes('workspace.write'), '🔴 旧角色的写入授权被带过来了')
  assert.deepEqual(
    next.allowed.slice().sort(),
    toolsFor('student').tools.slice().sort(),
    'allowed 必须严格等于新角色的默认集',
  )
})

test('切角色时 enabled 是用户的全局开关，不被角色覆盖', () => {
  const { store } = build()
  store.select('finance')

  // 用户把工具总开关关掉了 —— 切角色不该把它打开
  const off = store.recomputeToolGrants({ enabled: false, allowed: [] })
  assert.equal(off.enabled, false, 'enabled 属于用户全局意愿，不能被角色打开')

  const on = store.recomputeToolGrants({ enabled: true, allowed: [] })
  assert.equal(on.enabled, true)

  // 缺省（老设置文件里没这个字段）按开处理，与 DEFAULT_TOOL_SETTINGS 一致
  assert.equal(store.recomputeToolGrants({}).enabled, true)
})

test('recomputeToolGrants 在没选过角色时用默认角色的集', () => {
  const { store } = build()
  const next = store.recomputeToolGrants({ enabled: true, allowed: ['workspace.write'] })
  assert.ok(!next.allowed.includes('workspace.write'))
  assert.deepEqual(next.allowed.slice().sort(), toolsFor(DEFAULT_ROLE_ID).tools.slice().sort())
})

test('list()/current() 带出 tools，且与 toolsFor 一致（界面与后台同一个来源）', () => {
  const { store } = build()
  for (const item of store.list()) {
    assert.ok(Array.isArray(item.tools), `${item.id} 经 list() 也要带出 tools`)
    assert.deepEqual(item.tools, toolsFor(item.id).tools, '两处口径必须一致')
  }
  store.select('legal')
  assert.deepEqual(store.current().tools, toolsFor('legal').tools)
})
