'use strict'

const test = require('node:test')
const assert = require('node:assert')
const M = require('../app/local-mode.cjs')

const LOCAL = { localOnly: true }
const PLATFORM = { localOnly: false }

/* ============================================================
 * 模式判定
 * ============================================================ */

test('localOnly === false 才算平台模式', () => {
  assert.equal(M.modeOf(PLATFORM), M.MODE_PLATFORM)
  assert.equal(M.modeOf(LOCAL), M.MODE_LOCAL)
})

test('查不到 / 脏数据一律按本地（降级态）处理 —— 不是保守，是「别把功能锁死」', () => {
  // 降级态只会让界面把边界说得更清楚；反过来把用户挡在主界面外才是事故。
  for (const bad of [null, undefined, 0, '', 'x', {}, [], { localOnly: null }, { localOnly: 'false' }, { localOnly: 0 }]) {
    assert.equal(M.modeOf(bad), M.MODE_LOCAL, '输入 ' + JSON.stringify(bad) + ' 应判为本地模式')
  }
})

test('isLocal 与 modeOf 一致', () => {
  assert.equal(M.isLocal(LOCAL), true)
  assert.equal(M.isLocal(PLATFORM), false)
  assert.equal(M.isLocal(null), true)
})

/* ============================================================
 * 能力等级
 * ============================================================ */

test('平台专属能力（智能体 / 平台工作区）在本地模式下不可用', () => {
  assert.equal(M.levelOf(LOCAL, 'agents'), M.UNAVAILABLE)
  assert.equal(M.levelOf(LOCAL, 'workspaceBoard'), M.UNAVAILABLE)
  assert.equal(M.levelOf(PLATFORM, 'agents'), M.AVAILABLE)
  assert.equal(M.levelOf(PLATFORM, 'workspaceBoard'), M.AVAILABLE)
})

test('定时任务在本地模式下是**降级**，不是「可用」也不是「不可用」', () => {
  // 「降级」二字是有内容的：应用没运行就不执行。标成可用 = 骗人。
  assert.equal(M.levelOf(LOCAL, 'scheduler'), M.DEGRADED)
  assert.equal(M.levelOf(PLATFORM, 'scheduler'), M.AVAILABLE)
})

test('审批与审计在本地模式下是**降级**（仅本机留痕）', () => {
  assert.equal(M.levelOf(LOCAL, 'auditTrail'), M.DEGRADED)
  assert.equal(M.levelOf(PLATFORM, 'auditTrail'), M.AVAILABLE)
})

test('本机能力在两种模式下都可用 —— 会话/资料/工具/收件箱/编排不依赖服务端', () => {
  for (const id of ['chat', 'knowledge', 'tools', 'inbox', 'teams', 'roleTools', 'skills', 'profile']) {
    assert.equal(M.levelOf(LOCAL, id), M.AVAILABLE, id + ' 本地应可用')
    assert.equal(M.levelOf(PLATFORM, id), M.AVAILABLE, id + ' 平台应可用')
  }
})

test('未知能力查不到就放行（available），但如实标 unknown', () => {
  assert.equal(M.levelOf(LOCAL, 'nope'), M.AVAILABLE)
  const c = M.capabilityOf(LOCAL, 'nope')
  assert.equal(c.level, M.AVAILABLE)
  assert.equal(c.unknown, true)
})

test('已知能力的 unknown 必须是 false', () => {
  assert.equal(M.capabilityOf(LOCAL, 'agents').unknown, false)
})

test('未知视图同样放行', () => {
  assert.equal(M.levelOfView(LOCAL, 'some-new-view'), M.AVAILABLE)
  assert.equal(M.levelOfView(LOCAL, 'agents'), M.UNAVAILABLE)
  assert.equal(M.levelOfView(PLATFORM, 'agents'), M.AVAILABLE)
  assert.equal(M.levelOfView(LOCAL, 'tasks'), M.DEGRADED)
})

test('capabilityOf 带上等级中文名，界面不用自己翻译', () => {
  assert.equal(M.capabilityOf(LOCAL, 'agents').levelLabel, '不可用')
  assert.equal(M.capabilityOf(LOCAL, 'scheduler').levelLabel, '降级')
  assert.equal(M.capabilityOf(LOCAL, 'chat').levelLabel, '可用')
})

/* ============================================================
 * 🔴 收口断言：方向不能反
 * ============================================================ */

test('🔴 不存在「本地可用、服务端反而不可用」的能力 —— 那等于宣布本机是权威', () => {
  // ADR-0001 第 11 行：服务端是权威源。出现这种组合说明方向反了。
  for (const item of M.CAPABILITIES) {
    const worse = item.local === M.AVAILABLE && item.platform !== M.AVAILABLE
    assert.equal(worse, false, item.id + ' 本地可用但服务端不可用，方向反了')
  }
})

test('🔴 服务端权威的能力，本机不能自称「完整可用」', () => {
  // 服务端说了算的事，本地最多是降级或不可用 —— 标 AVAILABLE 就是假装等价。
  for (const item of M.CAPABILITIES) {
    if (item.authority !== 'server') continue
    assert.notEqual(item.local, M.AVAILABLE, item.id + ' 是服务端权威，本地却标了可用')
  }
})

test('🔴 不可用的能力必须给出明路（说明非空）—— 沉默的「不可用」等于甩锅', () => {
  for (const item of M.CAPABILITIES) {
    if (item.local !== M.UNAVAILABLE) continue
    assert.ok(item.localNote && item.localNote.trim().length > 0, item.id + ' 本地不可用时没有说明')
    assert.ok(item.platformNote && item.platformNote.trim().length > 0, item.id + ' 缺少平台态说明')
  }
})

test('每项能力都要有名字与两种模式下的说明，且视图 id 不重复', () => {
  const seen = new Set()
  for (const item of M.CAPABILITIES) {
    assert.ok(item.name && item.name.trim(), item.id + ' 缺名字')
    assert.ok(item.localNote && item.localNote.trim(), item.id + ' 缺本地说明')
    assert.ok(item.platformNote && item.platformNote.trim(), item.id + ' 缺平台说明')
    assert.ok(item.authority === 'local' || item.authority === 'server', item.id + ' authority 非法')
    if (item.view) {
      assert.equal(seen.has(item.view), false, '视图 ' + item.view + ' 被重复登记')
      seen.add(item.view)
    }
  }
})

/* ============================================================
 * 清单
 * ============================================================ */

test('清单在本地模式下把「最受限的」排在最前 —— 用户第一眼看到的是少了什么', () => {
  const list = M.capabilityList(LOCAL)
  assert.equal(list.length, M.CAPABILITIES.length)
  const rank = { [M.UNAVAILABLE]: 0, [M.DEGRADED]: 1, [M.AVAILABLE]: 2 }
  for (let i = 1; i < list.length; i++) {
    assert.ok(rank[list[i - 1].level] <= rank[list[i].level], '第 ' + i + ' 项排序不对')
  }
  assert.equal(list[0].level, M.UNAVAILABLE)
})

test('平台模式下没有不可用项（平台态是完整态）', () => {
  const list = M.capabilityList(PLATFORM)
  assert.equal(list.some((c) => c.level === M.UNAVAILABLE), false)
})

/* ============================================================
 * 边界一句话（计划文档第 0 步的验收标准）
 * ============================================================ */

test('本地模式：一句话说清「审批记录在哪、算不算数」', () => {
  const s = M.boundarySummary(LOCAL)
  assert.equal(s.degraded, true)
  assert.ok(/仅本机留痕/.test(s.sentence), '没说清是仅本机留痕')
  assert.ok(/不是平台审计/.test(s.sentence), '没说清它不是平台审计')
  assert.ok(/不算/.test(s.counts), '没回答「算不算数」')
  assert.ok(s.where && s.where.trim().length > 0, '没回答「在哪」')
})

test('平台模式：如实说明「两边不是同一套」，不许说成本机=平台审计', () => {
  const s = M.boundarySummary(PLATFORM)
  assert.equal(s.degraded, false)
  assert.ok(/服务端/.test(s.sentence))
  assert.ok(/不等同于平台审计/.test(s.counts), '平台态也要说清本机留痕与平台审计是两回事')
})

test('describe 恒返回结构完整的对象，脏输入不抛错', () => {
  for (const bad of [null, undefined, 'x', 42, {}, { localOnly: null }]) {
    assert.doesNotThrow(() => M.describe(bad))
    const d = M.describe(bad)
    assert.ok(typeof d.mode === 'string')
    assert.ok(typeof d.modeLabel === 'string' && d.modeLabel.length > 0)
    assert.ok(typeof d.sentence === 'string' && d.sentence.length > 0)
    assert.ok(typeof d.where === 'string')
    assert.ok(typeof d.counts === 'string')
    assert.ok(Array.isArray(d.items) && d.items.length > 0)
    for (const it of d.items) {
      assert.ok(typeof it.id === 'string' && typeof it.level === 'string' && typeof it.note === 'string')
    }
  }
})

test('三个等级都有中文名，界面不会出现 undefined', () => {
  assert.equal(M.LEVEL_LABEL[M.AVAILABLE], '可用')
  assert.equal(M.LEVEL_LABEL[M.DEGRADED], '降级')
  assert.equal(M.LEVEL_LABEL[M.UNAVAILABLE], '不可用')
})

test('本地模式下确实有「少了什么」—— 否则降级态是空话', () => {
  const d = M.describe(LOCAL)
  assert.ok(d.items.some((i) => i.level === M.UNAVAILABLE), '本地模式没有任何不可用项，降级态形同虚设')
  assert.ok(d.items.some((i) => i.level === M.DEGRADED), '本地模式没有任何降级项')
})
