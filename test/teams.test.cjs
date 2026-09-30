/**
 * teams.test.cjs —— 联合会话（多智能体并行）与成本护栏
 *
 * 这个文件守护的核心是**两件容易被做没的事**：
 *
 *   1. 🔴 **成本必须有闸，而且闸要在跑之前。**
 *      N 个成员并行 ≈ N 倍 token，这是乘数级的。如果只有「跑完统计」
 *      而没有「跑前预估 + 硬上限」，用户就会在一次点击里烧掉预期外的量，
 *      而且是**不可逆**的（token 花出去收不回来）。
 *      所以这里必须反证：超预算时**真的会抛 TEAM_BUDGET_EXCEEDED**，
 *      以及跑到一半触顶时**真的会跳过后续成员**并如实报数。
 *
 *   2. 🔴 **成员之间必须真隔离。**
 *      所谓「多方独立意见」，前提是甲看不到乙的输出。
 *      如果每个成员共用同一个 messages 数组，后面的人会读到前面的结论，
 *      那份「独立视角」就是假的 —— 而界面上根本看不出来。
 *      所以这里反证：同一问题调两次 buildMemberMessages 拿到的是**不同数组**。
 *
 * 另外守住：审批信号必须**原样外抛**（TOOL_SUSPENDED 被吞掉 = 审批门失效）、
 * 成员数边界（1 个 / 9 个都要拒）、团队配置的预算收敛与成员去重。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const {
  runTeam, estimateCost, buildMemberMessages, roughTokens,
  MIN_MEMBERS, MAX_MEMBERS, DEFAULT_TOKEN_BUDGET,
} = require('../app/agent-runtime/orchestrator.cjs')
const {
  TeamStore, normalizeTeam, MIN_BUDGET, MAX_BUDGET,
  DEFAULT_BUDGET, MAX_TEAMS,
} = require('../app/teams.cjs')

/* ------------------------------------------------------------------ *
 * 测试用小工具
 * ------------------------------------------------------------------ */

/** 造一个「立刻返回固定文本」的成员执行器，顺便记录它拿到的上下文 */
function makeRunner(overrides = {}) {
  const seen = []
  const runMember = async ({ member, messages }) => {
    seen.push({ agentId: member.id, messages })
    if (overrides[member.id]) return overrides[member.id]({ member, messages })
    return { text: `${member.name} 的结论` }
  }
  runMember.seen = seen
  return runMember
}

/**
 * 临时目录里的 TeamStore —— 不碰用户真实数据。
 *
 * ⚠️ 默认把状态置为**已同步**：本轮起 `save`/`remove` 有离线守卫，
 *    而「能编辑团队」在真实流程里**只可能发生在已同步之后**
 *    （离线时界面是置灰的）。所以默认已同步才是这些用例的真实前提。
 *    离线守卫本身在下面 `离线` 那一组里单独验。
 */
function tempStore({ synced = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-team-'))
  const file = path.join(dir, 'teams.json')
  const store = new TeamStore({ getPath: () => file })
  if (synced) store.applyServerTeams([])
  return store
}

const TWO = [
  { id: 'a', name: '甲', prompt: '你是甲' },
  { id: 'b', name: '乙', prompt: '你是乙' },
]

/* ================================================================== *
 * 一、成本预估
 * ================================================================== */

test('estimateCost：成员越多预估越高，且是乘数级的', () => {
  const two = estimateCost({ members: TWO, input: '看看这个合同', budget: DEFAULT_TOKEN_BUDGET })
  const four = estimateCost({
    members: [...TWO, { id: 'c', prompt: '' }, { id: 'd', prompt: '' }],
    input: '看看这个合同',
    budget: DEFAULT_TOKEN_BUDGET,
  })
  assert.equal(two.members, 2)
  assert.equal(four.members, 4)
  // 成员数翻倍，成本必须显著上升（不是常数、也不是只加一点点）
  assert.ok(four.estimated > two.estimated * 1.5, `4 成员应显著高于 2 成员：${four.estimated} vs ${two.estimated}`)
})

test('estimateCost：breakdown 每个成员一条，且合计等于成员部分（不含汇总）', () => {
  const r = estimateCost({ members: TWO, input: '问题', budget: 100000 })
  assert.equal(r.breakdown.length, 2)
  const sum = r.breakdown.reduce((acc, item) => acc + item.total, 0)
  // strategy=chair 时 estimated = 成员合计（汇总要再读一遍所有产出）+ 汇总输出上限
  assert.ok(r.estimated > sum, `chair 策略下 estimated(${r.estimated}) 应大于成员合计(${sum})，因为汇总也是要花钱的`)
  const plain = estimateCost({ members: TWO, input: '问题', budget: 100000, strategy: 'none' })
  const plainSum = plain.breakdown.reduce((acc, item) => acc + item.total, 0)
  assert.equal(plain.estimated, plainSum, 'none 策略下 estimated 就等于成员合计（不多花汇总那一次）')
})

test('estimateCost：超过预算时 overBudget 为真', () => {
  const low = estimateCost({ members: TWO, input: '问题', budget: 500 })
  assert.equal(low.overBudget, true)
  const high = estimateCost({ members: TWO, input: '问题', budget: 200000 })
  assert.equal(high.overBudget, false)
})

test('roughTokens：中文按字、英文按 4:1 —— 中文不该被低估', () => {
  const zh = roughTokens('风险点')
  const en = roughTokens('abcd')
  assert.ok(zh >= 3, `3 个汉字至少 3 token，实得 ${zh}`)
  assert.ok(en <= 2, `4 个英文字母约 1 token，实得 ${en}`)
})

/* ================================================================== *
 * 二、🔴 反证：成本硬上限真的会拦
 * ================================================================== */

test('🔴 反证：预估超预算时，runTeam 必须抛出 TEAM_BUDGET_EXCEEDED 且**一个成员都不启动**', async () => {
  const runner = makeRunner()
  let threw = null
  try {
    await runTeam({
      members: TWO,
      input: '一个相当长的问题描述，用于把预估推高'.repeat(20),
      budget: 200, // 远低于预估
      strategy: 'none',
      runMember: runner,
    })
  } catch (e) {
    threw = e
  }
  assert.ok(threw, '超预算必须抛错 —— 否则这道闸形同虚设')
  assert.equal(threw.code, 'TEAM_BUDGET_EXCEEDED')
  assert.ok(threw.estimate, '要把预估一起抛出来，界面才能告诉用户超了多少')
  assert.equal(runner.seen.length, 0, '被拦下时不该有任何成员被启动 —— 花出去就收不回来了')
})

test('🔴 反证：跑到一半触顶时，后续成员被跳过并如实报数（不是静默少跑）', async () => {
  // 预算只够 1 个成员：2 个成员时应有 1 个跑、1 个被跳过
  const members = [
    { id: 'a', name: '甲', prompt: '' },
    { id: 'b', name: '乙', prompt: '' },
    { id: 'c', name: '丙', prompt: '' },
  ]
  const single = estimateCost({ members: [members[0]], input: '问题', budget: 999999, strategy: 'none' })
  // 预算刚好够 1 个多一点，但不够 2 个
  const tight = Math.floor(single.estimated * 1.6)

  const runner = makeRunner()
  const report = await runTeam({
    members,
    input: '问题',
    budget: tight,
    strategy: 'none',
    runMember: runner,
    skipEstimate: true, // 刻意跳过跑前预估，专门测「跑中触顶」这条路径
  })

  assert.ok(report.skipped > 0, `应至少跳过 1 个成员，实得 skipped=${report.skipped}`)
  assert.equal(report.stopReason, 'TOKEN_BUDGET_REACHED')
  const skipped = report.results.filter((r) => r.skipped)
  assert.equal(skipped.length, report.skipped, '被跳过的成员必须在 results 里出现，且标了 skipped')
  // 关键：跳过的成员要有**可读的原因**，不能只是一片空白
  for (const item of skipped) {
    assert.ok(item.error, '跳过的成员必须带原因')
  }
})

test('预估超预算错误里带着 estimate，界面才能显示「超了多少」', async () => {
  let threw = null
  try {
    await runTeam({
      members: TWO,
      input: 'x'.repeat(2000),
      budget: 100,
      strategy: 'none',
      runMember: makeRunner(),
    })
  } catch (e) {
    threw = e
  }
  assert.equal(threw.code, 'TEAM_BUDGET_EXCEEDED')
  assert.ok(threw.estimate.estimated > threw.estimate.budget)
})

/* ================================================================== *
 * 三、🔴 反证：上下文隔离
 * ================================================================== */

test('🔴 反证：buildMemberMessages 每次返回**新数组**（上下文不能串）', () => {
  const member = { id: 'a', name: '甲', prompt: '你是甲' }
  const m1 = buildMemberMessages({ member, input: '同一问题', context: null })
  const m2 = buildMemberMessages({ member, input: '同一问题', context: null })
  assert.notEqual(m1, m2, '两次必须是不同数组 —— 共用数组会让后一个成员读到前一个的输出')
  // 改一个不许影响另一个
  m1.push({ role: 'assistant', content: '甲的结论' })
  assert.equal(m2.length, m2.length)
  assert.ok(!m2.some((x) => x.content === '甲的结论'), '甲的结论不该出现在乙的上下文里')
})

test('🔴 反证：真跑一次，成员之间拿到的 messages 是不同对象、且不含他人输出', async () => {
  const runner = makeRunner()
  await runTeam({ members: TWO, input: '看这个合同', budget: DEFAULT_TOKEN_BUDGET, strategy: 'none', runMember: runner })
  assert.equal(runner.seen.length, 2)
  const [first, second] = runner.seen
  assert.notEqual(first.messages, second.messages, '两个成员的上下文必须是不同数组')
  // 甲的输出文本绝不能出现在乙的上下文里
  assert.ok(
    !second.messages.some((m) => String(m.content || '').includes('甲的结论')),
    '隔离失效：乙的上下文里出现了甲的结论',
  )
})

test('每个成员的 prompt 只进自己的上下文（人格不串）', async () => {
  const runner = makeRunner()
  await runTeam({ members: TWO, input: '问题', budget: DEFAULT_TOKEN_BUDGET, strategy: 'none', runMember: runner })
  const secondCtx = runner.seen[1].messages.map((m) => String(m.content || '')).join('\n')
  assert.ok(secondCtx.includes('你是乙'), '乙的上下文应含自己的 prompt')
  assert.ok(!secondCtx.includes('你是甲'), '乙的上下文不该含甲的人格')
})

/* ================================================================== *
 * 四、🔴 审批门：TOOL_SUSPENDED 必须原样外抛
 * ================================================================== */

test('🔴 TOOL_SUSPENDED 必须原样外抛（被吞掉 = 审批门失效）', async () => {
  const pending = new Error('需要批准')
  pending.code = 'TOOL_SUSPENDED'
  const runner = makeRunner({
    b: () => {
      throw pending
    },
  })
  let threw = null
  try {
    await runTeam({
      members: TWO,
      input: '问题',
      budget: DEFAULT_TOKEN_BUDGET,
      strategy: 'none',
      runMember: runner,
    })
  } catch (e) {
    threw = e
  }
  assert.ok(threw, '审批挂起信号必须往外抛，不能当普通失败吞掉')
  assert.equal(threw.code, 'TOOL_SUSPENDED')
})

test('🔴 TOOL_SUSPENDED 在 chair（带汇总）策略下同样外抛', async () => {
  const pending = new Error('需要批准')
  pending.code = 'TOOL_SUSPENDED'
  const runner = makeRunner({
    a: () => {
      throw pending
    },
  })
  let threw = null
  try {
    await runTeam({
      members: TWO,
      input: '问题',
      budget: DEFAULT_TOKEN_BUDGET,
      strategy: 'chair',
      runMember: runner,
      summarize: async () => ({ text: '汇总' }),
    })
  } catch (e) {
    threw = e
  }
  assert.equal(threw && threw.code, 'TOOL_SUSPENDED', '带汇总时同样不能被吞')
})

test('取消信号（TEAM_ABORTED）也必须原样外抛', async () => {
  const aborted = new Error('已取消')
  aborted.code = 'TEAM_ABORTED'
  const runner = makeRunner({
    a: () => {
      throw aborted
    },
  })
  let threw = null
  try {
    await runTeam({
      members: TWO,
      input: '问题',
      budget: DEFAULT_TOKEN_BUDGET,
      strategy: 'none',
      runMember: runner,
    })
  } catch (e) {
    threw = e
  }
  assert.equal(threw && threw.code, 'TEAM_ABORTED')
})

/* ================================================================== *
 * 五、成员数边界
 * ================================================================== */

test(`成员只有 1 个必须拒（MIN_MEMBERS=${MIN_MEMBERS}）`, async () => {
  await assert.rejects(
    () => runTeam({ members: [TWO[0]], input: '问题', budget: DEFAULT_TOKEN_BUDGET, strategy: 'none', runMember: makeRunner() }),
  )
})

test(`成员 9 个必须拒（MAX_MEMBERS=${MAX_MEMBERS}）`, async () => {
  const many = Array.from({ length: MAX_MEMBERS + 1 }, (_, i) => ({ id: 'm' + i, name: '成员' + i, prompt: '' }))
  await assert.rejects(
    () => runTeam({ members: many, input: '问题', budget: 999999, strategy: 'none', runMember: makeRunner() }),
  )
})

test('恰好 MAX_MEMBERS 个成员是允许的（边界不能偏）', async () => {
  const many = Array.from({ length: MAX_MEMBERS }, (_, i) => ({ id: 'm' + i, name: '成员' + i, prompt: '' }))
  const report = await runTeam({ members: many, input: '问题', budget: 999999, strategy: 'none', runMember: makeRunner() })
  assert.equal(report.results.length, MAX_MEMBERS)
})

test('成员 id 重复必须拒（同一个人不能算两次成本）', async () => {
  await assert.rejects(
    () => runTeam({
      members: [{ id: 'a', name: '甲', prompt: '' }, { id: 'a', name: '甲再来一次', prompt: '' }],
      input: '问题',
      budget: 999999,
      strategy: 'none',
      runMember: makeRunner(),
    }),
  )
})

/* ================================================================== *
 * 六、部分失败不拖垮整体
 * ================================================================== */

test('一个成员失败，其余成员的结论仍然返回（不能全盘皆输）', async () => {
  const runner = makeRunner({
    b: () => {
      throw new Error('乙这边网络断了')
    },
  })
  const report = await runTeam({
    members: TWO,
    input: '问题',
    budget: DEFAULT_TOKEN_BUDGET,
    strategy: 'none',
    runMember: runner,
  })
  assert.equal(report.succeeded, 1)
  assert.equal(report.failed, 1)
  const okOne = report.results.find((r) => r.ok)
  assert.ok(okOne && okOne.text, '成功的成员必须带回正文')
  const badOne = report.results.find((r) => !r.ok)
  assert.ok(badOne && badOne.error, '失败的成员必须带回原因')
})

test('成员越界返回（返回 null）不算崩，按失败如实记', async () => {
  const runner = makeRunner({ b: () => null })
  const report = await runTeam({
    members: TWO,
    input: '问题',
    budget: DEFAULT_TOKEN_BUDGET,
    strategy: 'none',
    runMember: runner,
  })
  assert.equal(report.results.length, 2)
  assert.equal(report.failed, 1)
})

/* ================================================================== *
 * 七、汇总（chair）
 * ================================================================== */

test('strategy=chair 时汇总文本进 summary；summary 失败不影响成员结论', async () => {
  const runner = makeRunner()
  const report = await runTeam({
    members: TWO,
    input: '问题',
    budget: DEFAULT_TOKEN_BUDGET,
    strategy: 'chair',
    runMember: runner,
    summarize: async () => {
      throw new Error('汇总超时')
    },
  })
  assert.equal(report.succeeded, 2, '汇总失败不该把成员的成功一起抹掉')
  assert.ok(report.summary && report.summary.ok === false)
})

test('strategy=none 时不做汇总调用', async () => {
  let called = 0
  const report = await runTeam({
    members: TWO,
    input: '问题',
    budget: DEFAULT_TOKEN_BUDGET,
    strategy: 'none',
    runMember: makeRunner(),
    summarize: async () => {
      called += 1
      return { text: '不该被调用' }
    },
  })
  assert.equal(called, 0, 'none 策略下不能多花一次调用')
  assert.equal(report.summary, null)
})

test('chair 策略要求必须提供 summarize（缺了要在开跑前就报出来）', async () => {
  await assert.rejects(
    () => runTeam({ members: TWO, input: '问题', budget: DEFAULT_TOKEN_BUDGET, strategy: 'chair', runMember: makeRunner() }),
  )
})

/* ================================================================== *
 * 八、团队配置存储（TeamStore）
 * ================================================================== */

test('团队必须有至少 2 个成员，1 个的配置存不进去', () => {
  assert.equal(normalizeTeam({ name: '单干', members: [{ id: 'a', name: '甲' }] }), null)
})

test('保存团队后能读回来，且字段完整', () => {
  const store = tempStore()
  const r = store.save({ name: '合同会诊', members: TWO, tokenBudget: 30000, strategy: 'chair' })
  assert.equal(r.ok, true)
  const list = store.list()
  assert.equal(list.length, 1)
  assert.equal(list[0].name, '合同会诊')
  assert.equal(list[0].members.length, 2)
  assert.equal(list[0].tokenBudget, 30000)
})

test('🔴 预算被强制收敛到合法区间（没有「不设上限」这个状态）', () => {
  const store = tempStore()
  const tooLow = store.save({ name: 'A', members: TWO, tokenBudget: 1 })
  assert.equal(tooLow.team.tokenBudget, MIN_BUDGET)
  const tooHigh = store.save({ name: 'B', members: TWO, tokenBudget: 99999999 })
  assert.equal(tooHigh.team.tokenBudget, MAX_BUDGET)
  const missing = store.save({ name: 'C', members: TWO })
  assert.equal(missing.team.tokenBudget, DEFAULT_BUDGET)
})

test('成员重复会被去重（同一人算一次成本）', () => {
  const store = tempStore()
  const r = store.save({ name: '重复', members: [{ id: 'a', name: '甲' }, { id: 'a', name: '甲' }] })
  // 去重后只剩 1 个 < MIN_MEMBERS ⇒ 存不进去
  assert.equal(r.ok, false)
})

test('删掉团队后列表里不再出现', () => {
  const store = tempStore()
  const saved = store.save({ name: '会诊', members: TWO })
  assert.equal(store.list().length, 1)
  store.remove(saved.team.id)
  assert.equal(store.list().length, 0)
})

test('团队数有上限，不能无限堆', () => {
  const store = tempStore()
  for (let i = 0; i < MAX_TEAMS + 3; i += 1) {
    store.save({ name: '团队' + i, members: TWO })
  }
  assert.ok(store.list().length <= MAX_TEAMS, `团队数不该超过 ${MAX_TEAMS}`)
})

test('clear() 清空内存（切账户时用）', () => {
  const store = tempStore()
  store.save({ name: '会诊', members: TWO })
  store.clear()
  assert.equal(store.list().length, 0)
})

test('resolveMembers：可用的留下、缺失的**如实报出**（不能悄悄少跑）', () => {
  const store = tempStore()
  const saved = store.save({ name: '三人组', members: [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }, { id: 'c', name: '丙' }] })
  const resolved = store.resolveMembers(saved.team.id, [
    { id: 'a', name: '甲', prompt: '你是甲' },
    { id: 'c', name: '丙', prompt: '你是丙' },
  ])
  assert.equal(resolved.ok, true)
  assert.equal(resolved.members.length, 2)
  assert.deepEqual(resolved.missing, ['b'], '缺的成员必须被点名报出来')
})

test('resolveMembers：可用成员不足 2 个时拒绝运行', () => {
  const store = tempStore()
  const saved = store.save({ name: '三人组', members: [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }] })
  const resolved = store.resolveMembers(saved.team.id, [{ id: 'a', name: '甲', prompt: '' }])
  assert.equal(resolved.ok, false)
  assert.ok(resolved.message)
})

test('resolveMembers：团队不存在时给可读错误，不抛', () => {
  const store = tempStore()
  const resolved = store.resolveMembers('不存在的 id', [])
  assert.equal(resolved.ok, false)
  assert.ok(resolved.message)
})

/* ================================================================== *
 * 九、兜底：空输入与脏数据不能崩
 * ================================================================== */

test('空问题不会让编排崩（要么拒绝、要么返回空结果，不能抛未定义错误）', async () => {
  const report = await runTeam({
    members: TWO,
    input: '',
    budget: DEFAULT_TOKEN_BUDGET,
    strategy: 'none',
    runMember: makeRunner(),
  })
  assert.ok(report && Array.isArray(report.results))
})

test('成员对象脏数据（缺 id/prompt）不会让 buildMemberMessages 抛', () => {
  assert.doesNotThrow(() => buildMemberMessages({ member: {}, input: '问题', context: null }))
  assert.doesNotThrow(() => buildMemberMessages({ member: null, input: '', context: null }))
})

/* ================================================================== *
 * 十、🔴 本机只读缓存：离线一律不能改
 *
 * 本轮（2026-09-30）把团队**定义**的权威上收到服务端，本机降为缓存。
 * 这里守的就是那条决策：**没有冲突就没有冲突解决** ——
 * 离线时禁止改团队，因此本机永远不会有「服务端不知道的团队」。
 * 这一组的每一条都是「别为了让界面好用而放开」的实例。
 * ================================================================== */

test('🔴 未同步时 save 被拒绝，且给出原因', () => {
  const store = tempStore({ synced: false })
  assert.equal(store.syncStatus, 'unavailable')
  const result = store.save({ name: '离线建的队', members: [{ id: 'a' }, { id: 'b' }] })
  assert.equal(result.ok, false)
  assert.ok(result.message, '拒绝必须说明原因，不能只是静默失败')
  assert.equal(store.list().length, 0, '被拒绝的保存不能留下任何痕迹')
})

test('🔴 未同步时 remove 也被拒绝（不能靠「先离线删掉」绕过）', () => {
  const store = tempStore()
  const saved = store.save({ name: '要删的队', members: [{ id: 'a' }, { id: 'b' }] })
  assert.equal(saved.ok, true)

  store.syncStatus = 'cached' // 掉线
  const removed = store.remove(saved.team.id)
  assert.equal(removed.ok, false)
  assert.ok(removed.message)
  assert.equal(store.list().length, 1, '掉线时删不掉，团队必须还在')
})

test('🔴 同步失败保留缓存内容（那正是缓存存在的意义）', () => {
  const store = tempStore()
  store.save({ name: '已有的队', members: [{ id: 'a' }, { id: 'b' }] })
  store.markSyncFailed(new Error('连接平台超时'))

  assert.equal(store.syncStatus, 'cached', '有内容 ⇒ 降级为离线缓存，不是不可用')
  assert.equal(store.list().length, 1, '同步失败不该清空已有缓存')
  assert.ok(store.syncSnapshot().error.includes('连接平台超时'))
})

test('一点缓存都没有时，同步失败才是 unavailable', () => {
  const store = tempStore()
  store.markSyncFailed(new Error('连不上'))
  assert.equal(store.syncStatus, 'unavailable')
})

test('🔴 applyServerTeams 是**整体替换**，不是合并', () => {
  const store = tempStore()
  store.save({ name: '本机旧队', members: [{ id: 'a' }, { id: 'b' }] })

  // 服务端返回的列表里没有「本机旧队」——它必须消失，
  // 而不是被「合并」保留下来（那会造出服务端不知道的团队，又变两份权威）
  store.applyServerTeams([{
    id: 'srv-1', name: '服务端的队', description: '', strategy: 'chair', tokenBudget: 60000,
    members: [{ agentId: 'x', agentName: '通用助理', builtinKey: 'general', position: 0 }],
    createdAt: '2026-09-30T00:00:00Z', updatedAt: '2026-09-30T01:00:00Z',
  }])

  const teams = store.list()
  assert.equal(teams.length, 1)
  assert.equal(teams[0].name, '服务端的队')
  assert.equal(store.syncStatus, 'synced')
})

test('applyServerTeams 后内置成员用短 id（界面才认得出成员名）', () => {
  const store = tempStore()
  store.applyServerTeams([{
    id: 'srv-1', name: '内置队', description: '', strategy: 'chair', tokenBudget: 60000,
    members: [
      { agentId: 'uuid-1', agentName: '通用助理', builtinKey: 'general', position: 0 },
      { agentId: 'uuid-2', agentName: '资料助手', builtinKey: 'docs', position: 1 },
    ],
    createdAt: '2026-09-30T00:00:00Z', updatedAt: '2026-09-30T01:00:00Z',
  }])
  const team = store.get('srv-1')
  assert.deepEqual(team.members.map((m) => m.id), ['general', 'docs'])
})

test('🔴 启动读到缓存 ⇒ 状态是 cached（不是 synced），此时不能改', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-team-persist-'))
  const file = path.join(dir, 'teams.json')

  const first = new TeamStore({ getPath: () => file })
  first.applyServerTeams([{
    id: 'srv-1', name: '持久化的队', description: '', strategy: 'chair', tokenBudget: 60000,
    members: [
      { agentId: 'x', agentName: '通用助手', builtinKey: 'general', position: 0 },
      { agentId: 'y', agentName: '资料助手', builtinKey: 'docs', position: 1 },
    ],
    createdAt: '2026-09-30T00:00:00Z', updatedAt: '2026-09-30T01:00:00Z',
  }])

  // 模拟重启：新实例读同一份文件
  const second = new TeamStore({ getPath: () => file })
  second.load()
  assert.equal(second.list().length, 1, '缓存内容要读回来')
  assert.equal(second.syncStatus, 'cached', '启动后还没和服务端核对过，不能自称已同步')
  assert.equal(second.canEdit().ok, false, '没核对过就不许改 —— 同事可能已经改过服务端')
})

test('切换账户（clear）后同步状态复位，不能沿用上一账户的「已同步」', () => {
  const store = tempStore()
  assert.equal(store.canEdit().ok, true)
  store.clear()
  assert.equal(store.syncStatus, 'unavailable')
  assert.equal(store.canEdit().ok, false, '换了账户就是一次全新的同步，不能沿用旧状态')
})

test('syncSnapshot 结构恒完整，可直接给界面渲染', () => {
  const store = tempStore({ synced: false })
  const snap = store.syncSnapshot()
  for (const key of ['status', 'label', 'canEdit', 'editHint', 'cachedAt', 'error', 'teams']) {
    assert.ok(key in snap, '缺字段 ' + key + ' 会让界面取到 undefined')
  }
  assert.equal(typeof snap.canEdit, 'boolean')
  assert.ok(snap.editHint.length > 0, '不能改时必须说明原因')
})

test('🔴 服务端来的单成员团队**不被静默丢弃**（读缓存不能用保存时的约束）', () => {
  // 保存路径要求 ≥2 成员（那是草稿校验）；但缓存里放的是服务端权威数据。
  // 拿保存时的约束去过滤它，会让一条结构合法的记录凭空消失、且没有任何提示 ——
  // 用户看到团队少了几个，却无从知道为什么。这条钉住「读缓存放宽到 1」。
  const store = tempStore()
  store.applyServerTeams([{
    id: 'srv-single', name: '服务端来的单人队', description: '', strategy: 'chair', tokenBudget: 60000,
    members: [{ agentId: 'x', agentName: '通用助手', builtinKey: 'general', position: 0 }],
    createdAt: '2026-09-30T00:00:00Z', updatedAt: '2026-09-30T01:00:00Z',
  }])
  assert.equal(store.list().length, 1, '成员少的服务端团队要显示出来，不能替用户删掉')

  // 对照：**保存**路径仍然严格拒绝单成员团队（草稿校验没被放宽）
  const strict = tempStore()
  const rejected = strict.save({ name: '单人队', members: [{ id: 'a' }] })
  assert.equal(rejected.ok, false, '保存路径的 ≥2 成员校验不许因为读缓存放宽而被带走')
})
