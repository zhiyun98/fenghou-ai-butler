/* ============================================================
 * 团队同步（服务端 → 本机缓存）· 单测
 *
 * 重点钉住：
 *   1. 内置智能体用**短 key** 当 id（不是 UUID）—— 否则界面认不出成员名；
 *   2. 自建智能体用 UUID（它没有 key）；
 *   3. 🔴 离线**一律不能改**（这是「本机只读缓存」这条决策的全部实现）；
 *   4. 排序按 updatedAt 倒序、坏条目丢掉不带走整份列表；
 *   5. 绝不抛错（界面要拿它渲染）。
 * ============================================================ */

const test = require('node:test')
const assert = require('node:assert/strict')

const S = require('../app/team-sync.cjs')

const remoteTeam = (over = {}) => ({
  id: '11111111-1111-1111-1111-111111111111',
  name: '合同会诊',
  description: '法务 + 财务',
  strategy: 'chair',
  tokenBudget: 60000,
  status: 'ACTIVE',
  members: [
    { agentId: 'aaaaaaaa-0000-0000-0000-000000000001', agentName: '通用助理', builtinKey: 'general', position: 0 },
    { agentId: 'aaaaaaaa-0000-0000-0000-000000000002', agentName: '资料助手', builtinKey: 'docs', position: 1 },
  ],
  createdAt: '2026-09-30T01:00:00Z',
  updatedAt: '2026-09-30T02:00:00Z',
  ...over,
})

test('内置成员用短 key 当 id —— 界面靠它认出成员名', () => {
  const team = S.toLocalTeam(remoteTeam())
  assert.equal(team.members[0].id, 'general')
  assert.equal(team.members[0].name, '通用助理')
  assert.equal(team.members[1].id, 'docs')
})

test('自建成员没有 builtinKey ⇒ 用 UUID，不编造 key', () => {
  const team = S.toLocalTeam(remoteTeam({
    members: [{ agentId: 'bbbbbbbb-0000-0000-0000-000000000009', agentName: '我的法务', builtinKey: null, position: 0 }],
  }))
  assert.equal(team.members[0].id, 'bbbbbbbb-0000-0000-0000-000000000009')
  assert.equal(team.members[0].name, '我的法务')
})

test('🔴 非内置的 builtinKey 值不被当真（只有 5 个受控 key）', () => {
  assert.equal(S.isBuiltinKey('general'), true)
  assert.equal(S.isBuiltinKey('cron'), false)
  assert.equal(S.isBuiltinKey('乱写的'), false)
  // 服务端理论上不会返回这种东西；真返回了，必须回落成 UUID 而不是直接拿来当 id
  const team = S.toLocalTeam(remoteTeam({
    members: [{ agentId: 'cccccccc-0000-0000-0000-00000000000a', agentName: '怪东西', builtinKey: '乱写的', position: 0 }],
  }))
  assert.equal(team.members[0].id, 'cccccccc-0000-0000-0000-00000000000a')
})

test('成员去重是防缓存被手改坏的兜底', () => {
  const team = S.toLocalTeam(remoteTeam({
    members: [
      { agentId: 'a1', agentName: '通用助理', builtinKey: 'general', position: 0 },
      { agentId: 'a2', agentName: '通用助理', builtinKey: 'general', position: 1 },
    ],
  }))
  assert.equal(team.members.length, 1)
})

test('坏条目丢掉，不带走其它团队', () => {
  const teams = S.toLocalTeams([remoteTeam(), null, { name: '没有 id' }, remoteTeam({ id: 'team-2', name: '第二支' })])
  assert.equal(teams.length, 2)
  assert.deepEqual(teams.map((t) => t.name).sort(), ['合同会诊', '第二支'])
})

test('成员为空的团队不进列表（0 成员的团队在界面上是个空壳）', () => {
  assert.equal(S.toLocalTeams([remoteTeam({ members: [] })]).length, 0)
})

test('列表按 updatedAt 倒序', () => {
  const teams = S.toLocalTeams([
    remoteTeam({ id: 'old', name: '旧的', updatedAt: '2026-09-01T00:00:00Z' }),
    remoteTeam({ id: 'new', name: '新的', updatedAt: '2026-09-30T00:00:00Z' }),
    remoteTeam({ id: 'mid', name: '中间', updatedAt: '2026-09-15T00:00:00Z' }),
  ])
  assert.deepEqual(teams.map((t) => t.name), ['新的', '中间', '旧的'])
})

test('预算越界被收敛，非法回落默认值', () => {
  assert.equal(S.toLocalTeam(remoteTeam({ tokenBudget: 1 })).tokenBudget, S.MIN_BUDGET)
  assert.equal(S.toLocalTeam(remoteTeam({ tokenBudget: 99999999 })).tokenBudget, S.MAX_BUDGET)
  assert.equal(S.toLocalTeam(remoteTeam({ tokenBudget: null })).tokenBudget, S.DEFAULT_BUDGET)
  assert.equal(S.toLocalTeam(remoteTeam({ tokenBudget: 'x' })).tokenBudget, S.DEFAULT_BUDGET)
})

test('🔴 预算缺失走默认值，不被当成 0 收敛成最小值', () => {
  // Number(null) === 0，而 0 是有限数 —— 若不显式挡掉，会被 Math.max(MIN,0) 抬成 4000。
  // 后果：字段缺失时用户拿到一个「最低预算」的团队，一跑就因预算耗尽而停，
  // 而他从未设过这个数字、界面也没提示过。实测踩过一次，别再踩回去。
  for (const missing of [null, undefined, '']) {
    assert.equal(S.toLocalTeam(remoteTeam({ tokenBudget: missing })).tokenBudget, S.DEFAULT_BUDGET,
      '缺省预算 ' + JSON.stringify(missing) + ' 必须回落默认值，而不是压到下限')
  }
  // 对照：真正给了 0 的，仍然按下限收敛（那是「用户明确给了个太小的数」）
  assert.equal(S.toLocalTeam(remoteTeam({ tokenBudget: 0 })).tokenBudget, S.MIN_BUDGET)
})

test('策略只认 none，其余回落 chair', () => {
  assert.equal(S.toLocalTeam(remoteTeam({ strategy: 'none' })).strategy, 'none')
  assert.equal(S.toLocalTeam(remoteTeam({ strategy: '乱写的' })).strategy, 'chair')
  assert.equal(S.toLocalTeam(remoteTeam({ strategy: null })).strategy, 'chair')
})

test('时间为空不假装知道：解析不出来用 0', () => {
  const team = S.toLocalTeam(remoteTeam({ updatedAt: null, createdAt: '不是时间' }))
  assert.equal(team.updatedAt, 0)
  assert.equal(team.createdAt, 0)
})

/* ------------------------------------------------------------
 * 🔴 离线只读 —— 这一节是本模块存在的理由，别为了让界面"好用"而放开
 * ------------------------------------------------------------ */

test('🔴 只有 synced 才能改团队', () => {
  assert.equal(S.canEdit({ synced: S.SYNCED }).ok, true)
  assert.equal(S.canEdit({ synced: S.CACHED }).ok, false)
  assert.equal(S.canEdit({ synced: S.UNAVAILABLE }).ok, false)
})

test('🔴 不能改时**必须**给出原因，不能只是禁用', () => {
  // 按钮置灰但不解释，用户会反复点、以为界面卡了 —— 这三条 message 都不许为空
  for (const status of [S.CACHED, S.UNAVAILABLE]) {
    const result = S.canEdit({ synced: status })
    assert.equal(typeof result.message, 'string')
    assert.ok(result.message.length > 0, status + ' 必须说明为什么不能改')
  }
})

test('未知状态按最保守处理：不能改', () => {
  assert.equal(S.canEdit({ synced: '什么鬼' }).ok, false)
  assert.equal(S.canEdit({}).ok, false)
  assert.equal(S.canEdit(null).ok, false)
})

test('describeSync 三档标签与可编辑性对得上', () => {
  const synced = S.describeSync({ status: S.SYNCED, teams: [S.toLocalTeam(remoteTeam())] })
  assert.equal(synced.canEdit, true)
  assert.equal(synced.editHint, '')
  assert.equal(synced.teams.length, 1)

  const cached = S.describeSync({ status: S.CACHED, teams: [], cachedAt: 123 })
  assert.equal(cached.canEdit, false)
  assert.equal(cached.cachedAt, 123)
  assert.ok(cached.editHint.includes('离线'))

  const down = S.describeSync({ status: S.UNAVAILABLE, error: '连接平台超时' })
  assert.equal(down.canEdit, false)
  assert.equal(down.error, '连接平台超时')
})

test('describeSync 收到垃圾输入不抛错，回落为不可用', () => {
  for (const bad of [null, undefined, 'x', 42, {}]) {
    const result = S.describeSync(bad)
    assert.equal(result.status, S.UNAVAILABLE)
    assert.equal(result.canEdit, false)
    assert.deepEqual(result.teams, [])
  }
})

test('全部导出函数对脏输入都不抛错（界面要拿它渲染）', () => {
  for (const bad of [null, undefined, 'x', 42, [], { members: 'not-array' }]) {
    assert.doesNotThrow(() => S.toLocalTeam(bad))
    assert.doesNotThrow(() => S.toLocalTeams(bad))
    assert.doesNotThrow(() => S.toLocalMember(bad))
    assert.doesNotThrow(() => S.isBuiltinKey(bad))
  }
})
