'use strict'

/* ============================================================
 * 预设团队模板
 *
 * 为什么要有它：联合会话现在的难点不是「能不能跑」，而是
 * **面对一个空白页不知道该选哪几个人**。新用户看到 5 个成员复选框，
 * 大概率随便勾两个，跑出来的东西自然没有价值 ——
 * 然后他会得出「多智能体没什么用」的结论，而问题其实出在**组合**上。
 *
 * 模板把「哪种问题该配哪几个人」这件事**沉淀下来**：
 * 合同要看风险 → 资料 + 审校；会议要出纪要 → 纪要 + 写作；
 * 方案要挑毛病 → 通用 + 审校。点一下就是一套合理的阵容。
 *
 * 🔴 三条同「技能包」一样必须守的规矩：
 *
 *   1. **只声明，不自动创建。** 模板是**建议**，用户点「采用」才会
 *      变成他自己的团队并落盘。绝不出现「打开界面就自动存了 4 个团队」——
 *      那是在替用户做决定，而且会污染他的团队列表。
 *
 *   2. **成员必须真实存在。** 每个 `members[].id` 都必须能在
 *      内置智能体清单（`src/App.tsx` 的 `AGENTS`）里找到，否则
 *      「拿来就用」点下去就报缺人 —— 那比没有模板更糟。
 *      这里用一个可注入的成员池做**加载期校验**，只告警不抛错
 *      （校验本身出错不该把应用锁死）。
 *
 *   3. **模板里的文字是给人看的，不含可执行指令。** 与行业信息包同理：
 *      `when`（什么时候用）与 `desc`（为什么配这几个人）都是说明性文字，
 *      不写祈使句。写了就等于把 prompt 注入伪装成产品文案。
 *
 * 不依赖任何 Electron API，可被 Node 测试直接 require。
 * ============================================================ */

/** 让模板的预算也落在团队模块允许的区间内（4k–400k）。 */
const MIN_BUDGET = 4000
const MAX_BUDGET = 400000

/** 单个模板最多几个成员 —— 与联合会话上限一致。 */
const MAX_MEMBERS = 8

/**
 * 预设模板清单。
 *
 * 每个模板三个部分：
 *   - `when`  什么时候该用它（给人读的一句话，不是给模型的指令）
 *   - `desc`  为什么是这几个人的组合
 *   - `members` 成员 id + 显示名（**必须与内置智能体清单对齐**）
 *
 * 预算刻意给得比默认低一点（3–6 万）：模板是「常见情况的起点」，
 * 让人有余量自己往上调，而不是一上来就顶着上限跑。
 */
const PRESET_TEAMS = [
  {
    id: 'preset-contract-risk',
    name: '合同风险会诊',
    when: '要签的合同 / 协议 / 条款，想知道哪里有坑',
    desc: '资料助手先查库里有没有同类的历史合同与条款，审校助手再逐条挑表述与逻辑上的问题。两个视角一个管「有没有先例」、一个管「这条写得对不对」。',
    members: [
      { id: 'docs', name: '资料助手' },
      { id: 'review', name: '审校助手' },
    ],
    tokenBudget: 60000,
    strategy: 'chair',
  },
  {
    id: 'preset-doc-review',
    name: '文稿双人复核',
    when: '一份要发出去的文稿，想先被人从两个角度挑一遍',
    desc: '审校助手管语言与逻辑（错别字、病句、术语不一致、论据缺失），写作助手管「读起来是不是清楚、结构站不站得住」。一个抠细节，一个看整体。',
    members: [
      { id: 'review', name: '审校助手' },
      { id: 'writer', name: '写作助手' },
    ],
    tokenBudget: 40000,
    strategy: 'chair',
  },
  {
    id: 'preset-meeting-digest',
    name: '会议记录整理',
    when: '有一堆零散发言或速记，要整理成能发出去的纪要',
    desc: '纪要助手负责从原始记录里抽出结论、待办与待议问题；写作助手负责把结果整理成可以直接发出去的版式。分工是「先抽准，再写好」。',
    members: [
      { id: 'minutes', name: '纪要助手' },
      { id: 'writer', name: '写作助手' },
    ],
    tokenBudget: 40000,
    strategy: 'chair',
  },
  {
    id: 'preset-decision-panel',
    name: '决策三人评议',
    when: '一个不太好下判断的决定，想听几种不同立场',
    desc: '通用助理从常识与整体收益上看，资料助手从已有资料与先例上看，审校助手专门找漏洞与反例。三个成员分别站在「该做」「有没有依据」「别踩坑」的位置上。',
    members: [
      { id: 'general', name: '通用助理' },
      { id: 'docs', name: '资料助手' },
      { id: 'review', name: '审校助手' },
    ],
    tokenBudget: 90000,
    strategy: 'chair',
  },
]

/**
 * 可注入的成员池提供者。
 *
 * ⚠️ 内置智能体的定义在 `src/App.tsx`（渲染层），主进程**不认识**它们。
 * 所以在主进程里硬编一份名单会出现「两份名单各自演化」——
 * 所以这里改成由外部注入：主进程传给渲染层的 `AGENTS` 由界面提供，
 * 校验时机与真实运行时机用的就是同一份数据。
 */
let memberPoolProvider = null

function setMemberPoolProvider(fn) {
  memberPoolProvider = typeof fn === 'function' ? fn : null
}

function currentPool() {
  if (!memberPoolProvider) return []
  try {
    const pool = memberPoolProvider()
    return Array.isArray(pool) ? pool : []
  } catch {
    // 取名单失败不代表模板不可用 —— 退化成「不校验」，由运行期再兜底
    return []
  }
}

/** 把预算收敛进合法区间（与 teams.cjs 同一套边界，避免两处各写一个数）。 */
function clampBudget(value, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(MAX_BUDGET, Math.max(MIN_BUDGET, Math.round(n)))
}

/** 对外暴露一个模板（深拷贝，调用方改不动源数据）。 */
function publicPreset(preset) {
  return {
    id: String(preset.id || ''),
    name: String(preset.name || ''),
    when: String(preset.when || ''),
    desc: String(preset.desc || ''),
    members: (Array.isArray(preset.members) ? preset.members : []).map((m) => ({
      id: String((m && m.id) || ''),
      name: String((m && m.name) || ''),
    })),
    tokenBudget: clampBudget(preset.tokenBudget, 60000),
    strategy: preset.strategy === 'none' ? 'none' : 'chair',
  }
}

/** 全部模板（永远返回数组，界面可直接遍历）。 */
function listPresets() {
  return PRESET_TEAMS.map(publicPreset)
}

/** 取一个模板，找不到返回 null。 */
function findPreset(id) {
  const key = String(id == null ? '' : id).trim()
  if (!key) return null
  const hit = PRESET_TEAMS.find((p) => p.id === key)
  return hit ? publicPreset(hit) : null
}

/**
 * 把模板转成一个**待保存的团队定义**（还带 `desc` 由 `when + desc` 合成）。
 *
 * ⚠️ 注意这里返回的 `id` 是**空字符串** —— 刻意如此。
 * 模板自己有一个 `preset-*` 的 id，但「采用模板」产生的是**用户自己的团队**，
 * 必须由 `TeamStore.save()` 生成新 id。若把 `preset-*` 原样带进去，
 * 用户改一次模板就会覆盖掉模板本体（而模板是常量、不该有「被改过」的状态）。
 */
function presetToTeam(id) {
  const preset = findPreset(id)
  if (!preset) return null
  const desc = [preset.when ? '适用：' + preset.when : '', preset.desc].filter(Boolean).join(' ')
  return {
    id: '',
    name: preset.name,
    desc,
    members: preset.members.map((m) => ({ id: m.id, name: m.name })),
    tokenBudget: preset.tokenBudget,
    strategy: preset.strategy,
  }
}

/**
 * 校验模板清单的一致性。
 *
 * 只做**结构**上的检查（字段齐全、id 唯一、成员够 2 个、预算合法）：
 * 这类问题一定是数据写错了，必须在加载期就报出来。
 *
 * ⚠️ 「成员是否真实存在」单独放在 `validatePresetMembers` 里 ——
 * 它依赖运行期才有的成员池，放在这里会让校验结果取决于调用时机。
 *
 * @returns {Array<string>} 问题清单，空数组 = 通过
 */
function validatePresets() {
  const problems = []
  const ids = new Set()
  const names = new Set()

  for (const raw of PRESET_TEAMS) {
    const preset = publicPreset(raw)
    if (!preset.id) {
      problems.push('存在没有 id 的模板')
      continue
    }
    if (ids.has(preset.id)) problems.push('模板 id 重复：' + preset.id)
    ids.add(preset.id)

    if (!preset.name) problems.push('模板 ' + preset.id + ' 缺名称')
    if (names.has(preset.name)) problems.push('模板名重复：' + preset.name)
    names.add(preset.name)

    if (!preset.when) problems.push('模板 ' + preset.id + ' 没有写「什么时候用」（when）')
    if (!preset.desc) problems.push('模板 ' + preset.id + ' 没有写「为什么是这几个人」（desc）')

    if (preset.members.length < 2) {
      problems.push('模板 ' + preset.id + ' 的成员少于 2 个，不构成联合会话')
    }
    if (preset.members.length > MAX_MEMBERS) {
      problems.push('模板 ' + preset.id + ' 的成员超过 ' + MAX_MEMBERS + ' 个')
    }

    const memberIds = new Set()
    for (const m of preset.members) {
      if (!m.id) {
        problems.push('模板 ' + preset.id + ' 里有成员缺 id')
        continue
      }
      if (memberIds.has(m.id)) {
        problems.push('模板 ' + preset.id + ' 里成员重复：' + m.id)
      }
      memberIds.add(m.id)
    }

    if (preset.tokenBudget < MIN_BUDGET || preset.tokenBudget > MAX_BUDGET) {
      problems.push('模板 ' + preset.id + ' 的预算越界：' + preset.tokenBudget)
    }
    if (preset.strategy !== 'chair' && preset.strategy !== 'none') {
      problems.push('模板 ' + preset.id + ' 的汇总方式非法：' + preset.strategy)
    }
  }

  if (PRESET_TEAMS.length === 0) problems.push('没有任何预设模板')
  return problems
}

/**
 * 校验「模板成员是否真实可用」。
 *
 * @param {Array} pool 可用成员池（结构 [{id, ready}]）。不传则用注入的 provider。
 * @returns {Array<string>} 问题清单，空数组 = 通过
 *
 * ⚠️ 池为空时返回空数组（不校验）—— 拿不到名单不等于模板有问题，
 *    这时报错会变成假警报。
 */
function validatePresetMembers(pool) {
  const list = Array.isArray(pool) ? pool : currentPool()
  if (list.length === 0) return []
  const usable = new Set(
    list
      .filter((a) => a && a.id && a.ready !== false)
      .map((a) => String(a.id)),
  )
  if (usable.size === 0) return []

  const problems = []
  for (const preset of listPresets()) {
    for (const m of preset.members) {
      if (!usable.has(m.id)) {
        problems.push('🔴 模板「' + preset.name + '」引用了不可用的智能体：' + m.id)
      }
    }
  }
  return problems
}

/** 概览：给冒烟/界面用的一行摘要。 */
function summary() {
  const presets = listPresets()
  return {
    ok: true,
    count: presets.length,
    names: presets.map((p) => p.name),
    /** 模板覆盖到的不同智能体数量 —— 太少说明模板没把名单用起来 */
    coveredAgents: new Set(presets.flatMap((p) => p.members.map((m) => m.id))).size,
  }
}

module.exports = {
  PRESET_TEAMS,
  listPresets,
  findPreset,
  presetToTeam,
  validatePresets,
  validatePresetMembers,
  setMemberPoolProvider,
  summary,
  MIN_BUDGET,
  MAX_BUDGET,
  MAX_MEMBERS,
}
