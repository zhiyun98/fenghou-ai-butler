/**
 * model-catalog.test.cjs —— 模型目录（按用途分组 + 标能力 + 给推荐）
 *
 * 守护的核心：**认不出来的模型不许丢。**
 * 用户的网关可能是自建的、名字五花八门，甚至每次版本都变。
 * 「列表里没有我的模型」= 功能不可用；「档位标错了」= 只是不好看。
 * 前者严重得多，所以宁可全归「其它」档，也不能过滤掉。
 *
 * 拆成几件必须成立的事：
 *   1. 🔴 `groupModels` 的输出里必须包含输入的**每一个**模型。
 *   2. 🔴 具体规则不能被通用规则吞掉（`gpt-4o-mini` 不能落进 `gpt-4o` 的档）。
 *   3. 🔴 `describe` 对任何输入都返回完整档案，**不返回 null**。
 *   4. 🔴 `recommendModel` 永远返回字符串 model（空列表时是空串，不是 undefined）。
 *   5. `other` 档永远排在最后 —— 用户自己的模型不该挡在熟悉的前面。
 *   6. 能力标记只描述不判断 —— 不允许出现能当开关用的字段。
 */
const test = require('node:test')
const assert = require('node:assert/strict')

const {
  describe,
  groupModels,
  recommendModel,
  capabilityBadges,
  tierMeta,
  summary,
  TIERS,
  FALLBACK_TIER,
  TASK_HINTS,
} = require('../app/model-catalog.cjs')

const REAL = [
  'gpt-4o-mini',
  'gpt-4o',
  'gpt-4.1',
  'claude-3-5-sonnet',
  'claude-3-5-haiku',
  'deepseek-chat',
  'deepseek-reasoner',
  'qwen-max',
  'qwen-turbo',
  'gemini-1.5-pro',
  'glm-4-flash',
]

/* ============================================================
 * 一、不许丢模型（红线）
 * ============================================================ */

test('🔴 分组后每一个输入模型都还在（含完全认不出来的）', () => {
  const input = [...REAL, '我的自建模型-x1', '公司内网-llm-v3', 'foo-bar-baz']
  const out = groupModels(input)
  const flat = out.groups.reduce((acc, g) => acc.concat(g.models), [])
  for (const name of input) {
    assert.ok(flat.includes(name), '模型 ' + name + ' 丢了')
  }
  assert.equal(flat.length, new Set(input).size)
})

test('🔴 全是陌生模型时，一个都不许丢', () => {
  const input = ['aaa', 'bbb', 'ccc']
  const out = groupModels(input)
  const flat = out.groups.reduce((acc, g) => acc.concat(g.models), [])
  assert.deepEqual(flat.sort(), input.sort())
  assert.equal(out.known, 0)
  assert.deepEqual(out.unknown.sort(), input.sort())
})

test('当前选中的模型一定出现在结果里（哪怕列表里没有）', () => {
  const out = groupModels(['gpt-4o'], '本地-未收录模型')
  const flat = out.groups.reduce((acc, g) => acc.concat(g.models), [])
  assert.ok(flat.includes('本地-未收录模型'), '当前模型不在列表里，select 会显示空白')
})

test('当前选中的模型排在最前', () => {
  const out = groupModels(['a-model', 'b-model'], 'b-model')
  assert.equal(out.groups[0].models[0], 'b-model')
})

test('空输入 / 非数组输入不抛错', () => {
  for (const raw of [undefined, null, [], 'x', 42, {}]) {
    const out = groupModels(raw)
    assert.ok(Array.isArray(out.groups))
    assert.equal(out.total, 0)
  }
})

test('输入里的空白项与重复项被清掉', () => {
  const out = groupModels(['gpt-4o', 'gpt-4o', '', '   ', null, undefined])
  const flat = out.groups.reduce((acc, g) => acc.concat(g.models), [])
  assert.deepEqual(flat, ['gpt-4o'])
})

/* ============================================================
 * 二、分档正确（具体规则优先）
 * ============================================================ */

test('🔴 gpt-4o-mini 不能落进 gpt-4o 的档（具体规则必须排在通用之前）', () => {
  assert.notEqual(describe('gpt-4o-mini').tier, describe('gpt-4o').tier)
  assert.equal(describe('gpt-4o-mini').tier, 'fast')
  assert.equal(describe('gpt-4o').tier, 'balanced')
})

test('已知模型落在合理档位', () => {
  assert.equal(describe('claude-3-5-sonnet').tier, 'strong')
  assert.equal(describe('deepseek-reasoner').tier, 'strong')
  assert.equal(describe('deepseek-chat').tier, 'balanced')
  assert.equal(describe('qwen-turbo').tier, 'fast')
})

test('🔴 未知模型落进 other 档，而不是被猜成别的档', () => {
  for (const name of ['我的自建模型-x1', 'foo', 'llm-2026', '']) {
    assert.equal(describe(name).tier, FALLBACK_TIER, name + ' 没落进 other')
    assert.equal(describe(name).known, false)
  }
})

test('大小写不影响识别', () => {
  assert.equal(describe('GPT-4O-MINI').tier, 'fast')
  assert.equal(describe('Claude-3-5-Sonnet').tier, 'strong')
})

test('other 档排在最后', () => {
  const out = groupModels(['未知模型-x', 'gpt-4o', 'qwen-turbo'])
  assert.equal(out.groups[out.groups.length - 1].key, FALLBACK_TIER)
})

test('已知档位顺序固定为 fast → balanced → strong → long', () => {
  const out = groupModels(['moonshot-v1', 'qwen-max', 'gpt-4o', 'gpt-4o-mini'])
  const keys = out.groups.map((g) => g.key)
  const knownKeys = keys.filter((k) => k !== FALLBACK_TIER)
  const expected = TIERS.filter((t) => knownKeys.includes(t))
  assert.deepEqual(knownKeys, expected)
})

/* ============================================================
 * 三、永不返回空（兜底原则）
 * ============================================================ */

test('🔴 describe 对任何输入都返回完整档案，绝不返回 null/undefined', () => {
  for (const raw of [undefined, null, '', '   ', 123, {}, []]) {
    const info = describe(raw)
    assert.ok(info && typeof info === 'object', '输入 ' + String(raw) + ' 没返回对象')
    for (const key of ['name', 'tier', 'tierLabel', 'vision', 'tools', 'contextK', 'note', 'known']) {
      assert.ok(key in info, '缺字段 ' + key)
    }
    assert.equal(typeof info.vision, 'boolean')
    assert.equal(typeof info.tools, 'boolean')
    assert.equal(typeof info.contextK, 'number')
  }
})

test('🔴 recommendModel 永远返回字符串 model', () => {
  const cases = [
    [[], 'chat'],
    [null, 'chat'],
    [undefined, undefined],
    [['我的模型-x'], 'chat'],
    [['gpt-4o-mini'], 'team'],
    [REAL, '不存在的任务'],
  ]
  for (const [models, task] of cases) {
    const r = recommendModel(models, task)
    assert.equal(typeof r.model, 'string', 'model 不是字符串')
    assert.equal(typeof r.reason, 'string')
    assert.equal(typeof r.tier, 'string')
    assert.equal(typeof r.fallback, 'boolean')
  }
})

test('空列表推荐空串，且标记 fallback', () => {
  const r = recommendModel([], 'chat')
  assert.equal(r.model, '')
  assert.equal(r.fallback, true)
})

test('按任务推对应的档', () => {
  assert.equal(recommendModel(REAL, 'quick').model, 'gpt-4o-mini')
  assert.equal(recommendModel(REAL, 'team').tier, 'strong')
  // 长文任务要真有一个 long 档的模型才推得出来 —— REAL 里没有，所以显式加一个
  const withLong = [...REAL, 'moonshot-v1-128k']
  assert.equal(recommendModel(withLong, 'longRead').model, 'moonshot-v1-128k')
  assert.equal(recommendModel(withLong, 'longRead').fallback, false)
  // 反证：REAL 里确实没有 long 档的，所以这时候是 fallback —— 两条路都验到
  assert.equal(recommendModel(REAL, 'longRead').fallback, true)
})

test('想要的档一个都没有时退到均衡，并标记 fallback', () => {
  const onlyFast = ['gpt-4o-mini']
  const r = recommendModel(onlyFast, 'team')
  assert.equal(r.model, 'gpt-4o-mini')
  assert.equal(r.fallback, true)
  assert.ok(r.reason.length > 0)
})

test('一个都认不出来时退到列表第一个', () => {
  const r = recommendModel(['我的-1', '我的-2'], 'chat')
  assert.equal(r.model, '我的-1')
  assert.equal(r.fallback, true)
})

/* ============================================================
 * 四、能力标记只描述，不当开关
 * ============================================================ */

test('徽标只含 vision / tools / context 三种，且都是标签', () => {
  const badges = capabilityBadges('gpt-4o')
  for (const b of badges) {
    assert.ok(['vision', 'tools', 'context'].includes(b.key))
    assert.equal(typeof b.label, 'string')
    assert.ok(b.label.length > 0)
  }
})

test('🔴 档案里不许出现能当「开关」用的字段名', () => {
  const info = describe('gpt-4o')
  const forbidden = ['enabled', 'allowed', 'grant', 'permission', 'canUse']
  for (const key of forbidden) {
    assert.ok(!(key in info), '档案里出现了像开关的字段：' + key)
  }
})

test('上下文大小按 K / M 展示', () => {
  const small = capabilityBadges('gpt-4o').find((b) => b.key === 'context')
  assert.equal(small.label, '128K')
  const big = capabilityBadges('gemini-1.5-pro').find((b) => b.key === 'context')
  assert.equal(big.label, '2M')
})

test('未知模型没有能力徽标（不猜）', () => {
  assert.deepEqual(capabilityBadges('我的自建模型-x'), [])
})

test('不支持的模型如实标 false（如 gpt-3.5 不看图）', () => {
  assert.equal(describe('gpt-3.5-turbo').vision, false)
  assert.equal(describe('gpt-4o').vision, true)
})

/* ============================================================
 * 五、元数据
 * ============================================================ */

test('tierMeta 对未知键兜底，不返回 undefined', () => {
  for (const key of ['fast', 'balanced', 'strong', 'long', FALLBACK_TIER, 'nope', '', null, undefined]) {
    const meta = tierMeta(key)
    assert.ok(meta && meta.label, '键 ' + String(key) + ' 没兜底')
  }
})

test('每个档位都有 label 与 hint', () => {
  for (const key of [...TIERS, FALLBACK_TIER]) {
    const meta = tierMeta(key)
    assert.ok(meta.label.length > 0)
    assert.ok(meta.hint.length > 0)
  }
})

test('TASK_HINTS 每个任务都指向一个合法档位', () => {
  for (const [key, hint] of Object.entries(TASK_HINTS)) {
    assert.ok(TIERS.includes(hint.tier), '任务 ' + key + ' 指向了不存在的档位 ' + hint.tier)
    assert.ok(hint.label && hint.why)
  }
})

test('summary 的档位计数加起来等于规则总数', () => {
  const s = summary()
  const total = Object.values(s.tiers).reduce((a, b) => a + b, 0)
  assert.equal(total, s.rules)
  assert.ok(s.rules > 0)
})

test('分组结果不返回空的档位组', () => {
  const out = groupModels(['gpt-4o-mini'])
  for (const g of out.groups) {
    assert.ok(g.models.length > 0, '档位 ' + g.key + ' 是空的，不该出现在结果里')
  }
})

test('total / known / unknown 三个计数自洽', () => {
  const input = [...REAL, '未知-1', '未知-2']
  const out = groupModels(input)
  assert.equal(out.total, new Set(input).size)
  assert.equal(out.known + out.unknown.length, out.total)
})
