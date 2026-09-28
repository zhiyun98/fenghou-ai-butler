'use strict'

/* ============================================================
 * 模型目录（Model Catalog）
 *
 * 场景：用户往下拉一个五十项的模型列表，全是 `gpt-4o-mini-2024-07-18`
 *       这种名字，没人知道自己该选哪个。
 *
 * 本模块做三件事：
 *   1. **分档** —— 按用途归到「快 / 均衡 / 强 / 长上下文」四档；
 *   2. **标能力** —— 这个模型看不看得懂图、支不支持工具调用、上下文多大；
 *   3. **推荐** —— 按当前在干什么（聊天 / 读长文 / 跑工具 / 联合会话）给一个首选。
 *
 * 🔴 两条纪律
 *
 *   ① **未知模型必须兜底，绝不能丢。**
 *      用户的网关可能是自建的、名字五花八门，甚至每次版本都变。
 *      认不出来的模型归到 `other` 档并原样列出 ——
 *      「列表里没有我的模型」比「档位标错了」严重得多（后者只是不好看，前者是没法用）。
 *
 *   ② **这里只描述，不判断。**
 *      不根据模型名去猜「它能不能干某件事」从而启用/禁用功能。
 *      `supportsTools` 是**给人看的提示**，不是开关 ——
 *      真正的能力边界由每次调用自己报错来决定。
 *      凭一个名字去关掉用户的功能，等于用一份会过期的名单替用户做决定。
 *
 * 不依赖任何 Electron API，可被 Node 测试直接 require。
 * ============================================================ */

/** 四个档位。顺序即界面展示顺序。 */
const TIERS = ['fast', 'balanced', 'strong', 'long']
/** 认不出来的模型落在这一档，**永远排在最后** */
const FALLBACK_TIER = 'other'

const TIER_META = {
  fast: {
    key: 'fast',
    label: '轻快',
    hint: '回答快、便宜，适合日常问答与改稿',
  },
  balanced: {
    key: 'balanced',
    label: '均衡',
    hint: '速度与质量兼顾，拿不准就选这个',
  },
  strong: {
    key: 'strong',
    label: '强力',
    hint: '推理与长文更稳，更慢也更贵',
  },
  long: {
    key: 'long',
    label: '长上下文',
    hint: '一次能吞下整本书，适合整目录通读',
  },
  [FALLBACK_TIER]: {
    key: FALLBACK_TIER,
    label: '其它',
    hint: '没能识别出用途，按原样列出',
  },
}

/**
 * 模型名 → 档案。
 *
 * `match` 是从模型名里找的子串（**小写比对**），从上往下第一条命中即生效，
 * 所以**具体的规则要写在通用的前面**（`gpt-4o-mini` 必须排在 `gpt-4o` 之前，
 * 否则 mini 会被当成 4o 的强力档）。
 *
 * 字段：
 *   tier          档位
 *   vision        能不能看图
 *   tools         支不支持工具调用（**提示，不是开关**）
 *   contextK      上下文窗口（千 token），0 表示未知
 *   note          给用户的一句人话
 */
const CATALOG = [
  /* ---------------- 轻快 ---------------- */
  { match: 'gpt-4o-mini', tier: 'fast', vision: true, tools: true, contextK: 128, note: '便宜好用，日常首选' },
  { match: 'gpt-4.1-mini', tier: 'fast', vision: true, tools: true, contextK: 128, note: '轻量版 4.1，性价比高' },
  { match: 'gpt-4.1-nano', tier: 'fast', vision: true, tools: true, contextK: 128, note: '最快最省，简单任务够用' },
  { match: 'gpt-3.5', tier: 'fast', vision: false, tools: true, contextK: 16, note: '老模型，只在别无选择时用' },
  { match: 'o4-mini', tier: 'fast', vision: true, tools: true, contextK: 200, note: '小号推理模型，算得快' },
  { match: 'claude-3-5-haiku', tier: 'fast', vision: true, tools: true, contextK: 200, note: '轻快档，响应很快' },
  { match: 'claude-3-haiku', tier: 'fast', vision: true, tools: true, contextK: 200, note: '轻快档' },
  { match: 'gemini-1.5-flash', tier: 'fast', vision: true, tools: true, contextK: 1000, note: '轻快且便宜' },
  { match: 'gemini-2.0-flash', tier: 'fast', vision: true, tools: true, contextK: 1000, note: '轻快档' },
  { match: 'qwen-turbo', tier: 'fast', vision: false, tools: true, contextK: 128, note: '通义轻量版' },
  { match: 'glm-4-flash', tier: 'fast', vision: false, tools: true, contextK: 128, note: '智谱轻量版' },
  { match: 'deepseek-chat', tier: 'balanced', vision: false, tools: true, contextK: 64, note: '中文表现稳，价格低' },

  /* ---------------- 均衡 ---------------- */
  { match: 'gpt-4o', tier: 'balanced', vision: true, tools: true, contextK: 128, note: '通用主力模型' },
  { match: 'gpt-4.1', tier: 'balanced', vision: true, tools: true, contextK: 1000, note: '长上下文 + 均衡' },
  { match: 'gpt-4-turbo', tier: 'balanced', vision: true, tools: true, contextK: 128, note: '上一代主力' },
  { match: 'gpt-4', tier: 'strong', vision: false, tools: true, contextK: 8, note: '老一代旗舰，上下文偏小' },
  { match: 'claude-3-5-sonnet', tier: 'strong', vision: true, tools: true, contextK: 200, note: '写代码与长文很稳' },
  { match: 'claude-3-7-sonnet', tier: 'strong', vision: true, tools: true, contextK: 200, note: '推理更强的一代' },
  { match: 'claude-sonnet', tier: 'strong', vision: true, tools: true, contextK: 200, note: 'Sonnet 系主力' },
  { match: 'gemini-1.5-pro', tier: 'balanced', vision: true, tools: true, contextK: 2000, note: '上下文极长' },
  { match: 'gemini-2.5-pro', tier: 'strong', vision: true, tools: true, contextK: 1000, note: '推理很强' },
  { match: 'gemini', tier: 'balanced', vision: true, tools: true, contextK: 1000, note: 'Gemini 系通用档' },
  { match: 'qwen-max', tier: 'strong', vision: false, tools: true, contextK: 32, note: '通义旗舰' },
  { match: 'qwen-plus', tier: 'balanced', vision: false, tools: true, contextK: 128, note: '通义均衡档' },
  { match: 'glm-4-plus', tier: 'balanced', vision: false, tools: true, contextK: 128, note: '智谱均衡档' },
  { match: 'moonshot', tier: 'long', vision: false, tools: true, contextK: 128, note: '长文本见长' },
  { match: 'kimi', tier: 'long', vision: false, tools: true, contextK: 128, note: '长文本见长' },

  /* ---------------- 强力 / 推理 ---------------- */
  { match: 'o1-pro', tier: 'strong', vision: true, tools: false, contextK: 200, note: '推理模型，很慢但很准' },
  { match: 'o1', tier: 'strong', vision: true, tools: true, contextK: 200, note: '推理模型，想清楚再答' },
  { match: 'o3', tier: 'strong', vision: true, tools: true, contextK: 200, note: '推理模型' },
  { match: 'o4', tier: 'strong', vision: true, tools: true, contextK: 200, note: '推理模型' },
  { match: 'claude-opus', tier: 'strong', vision: true, tools: true, contextK: 200, note: '最贵最强的一档' },
  { match: 'deepseek-reasoner', tier: 'strong', vision: false, tools: true, contextK: 64, note: '中文推理模型' },
  { match: 'deepseek-r1', tier: 'strong', vision: false, tools: true, contextK: 64, note: '中文推理模型' },
  { match: 'qwq', tier: 'strong', vision: false, tools: true, contextK: 128, note: '通义推理模型' },

  /* ---------------- 长上下文 ---------------- */
  { match: '128k', tier: 'long', vision: false, tools: true, contextK: 128, note: '标注为 128K 上下文' },
  { match: '1m', tier: 'long', vision: false, tools: true, contextK: 1000, note: '标注为 100 万上下文' },
  { match: 'long', tier: 'long', vision: false, tools: true, contextK: 0, note: '名字里带 long，按长上下文处理' },
]

/** 预设的推荐口径：不同「在干什么」推不同的档。 */
const TASK_HINTS = {
  chat: { tier: 'balanced', label: '日常对话', why: '速度和质量兼顾，绝大多数聊天用这个就够' },
  longRead: { tier: 'long', label: '通读长文', why: '一次能吞下整份资料，不用来回切' },
  tools: { tier: 'balanced', label: '用工具干活', why: '工具调用要稳，均衡档比轻快档更少出错' },
  team: { tier: 'strong', label: '联合会话', why: '多个成员并行，单个模型稳一点整体才不跑偏' },
  quick: { tier: 'fast', label: '随手问一句', why: '答得快、花得少' },
}

/**
 * 认一个模型名。
 * **永远返回档案**：认不出来就给 `other` 档的兜底档案，不返回 null。
 */
function describe(model) {
  const name = String(model == null ? '' : model).trim()
  if (!name) {
    return { name: '', tier: FALLBACK_TIER, vision: false, tools: false, contextK: 0, note: '', known: false, tierLabel: TIER_META[FALLBACK_TIER].label }
  }
  const lower = name.toLowerCase()
  for (const item of CATALOG) {
    if (lower.includes(item.match)) {
      return {
        name,
        tier: item.tier,
        vision: !!item.vision,
        tools: !!item.tools,
        contextK: Number(item.contextK) || 0,
        note: item.note,
        known: true,
        tierLabel: (TIER_META[item.tier] || TIER_META[FALLBACK_TIER]).label,
      }
    }
  }
  return {
    name,
    tier: FALLBACK_TIER,
    vision: false,
    tools: false,
    contextK: 0,
    note: '未收录的模型，按原样使用',
    known: false,
    tierLabel: TIER_META[FALLBACK_TIER].label,
  }
}

/**
 * 给一个模型名列表分组。
 *
 * ⚠️ **一个模型都不许丢**：认不出来的归 `other`，且 `other` 永远排在最后。
 *    输入里的重复项去重，但**保持原有顺序**（网关返回的顺序通常有意义）。
 *
 * @param {string[]} models
 * @param {string} [current] 当前选中的模型 —— 它一定出现在结果里，哪怕列表里没有
 * @returns {{groups: Array<{key,label,hint,models:Array}>, total: number, known: number, unknown: string[]}}
 */
function groupModels(models, current) {
  const list = Array.isArray(models) ? models : []
  const seen = new Set()
  const ordered = []
  const push = (value) => {
    const name = String(value == null ? '' : value).trim()
    if (!name || seen.has(name)) return
    seen.add(name)
    ordered.push(name)
  }
  // 当前选中的排最前 —— 用户打开下拉时先看到自己正在用的
  push(current)
  for (const item of list) push(item)

  const buckets = new Map()
  for (const key of [...TIERS, FALLBACK_TIER]) buckets.set(key, [])
  let known = 0
  for (const name of ordered) {
    const info = describe(name)
    if (info.known) known += 1
    buckets.get(info.tier).push(name)
  }

  const groups = []
  for (const key of TIERS) {
    const items = buckets.get(key)
    if (items.length === 0) continue
    groups.push({ key, label: TIER_META[key].label, hint: TIER_META[key].hint, models: items })
  }
  // 兜底档放最后，且**只有真的用得上才显示**
  const others = buckets.get(FALLBACK_TIER)
  if (others.length) {
    groups.push({
      key: FALLBACK_TIER,
      label: TIER_META[FALLBACK_TIER].label,
      hint: TIER_META[FALLBACK_TIER].hint,
      models: others,
    })
  }

  return { groups, total: ordered.length, known, unknown: others.slice() }
}

/**
 * 按用途推荐一个模型。
 *
 * ⚠️ **永远返回可用结果**：列表为空 ⇒ `model` 为空串（界面显示「未配置模型」）；
 *    一个都认不出来 ⇒ 退到列表第一个。**绝不返回 undefined。**
 *
 * @param {string[]} models
 * @param {string} task   TASK_HINTS 的键
 * @returns {{model: string, tier: string, reason: string, fallback: boolean}}
 */
function recommendModel(models, task) {
  const list = (Array.isArray(models) ? models : [])
    .map((m) => String(m == null ? '' : m).trim())
    .filter(Boolean)
  const hint = TASK_HINTS[task] || TASK_HINTS.chat
  if (list.length === 0) {
    return { model: '', tier: hint.tier, reason: hint.why, fallback: true }
  }
  const hit = list.find((name) => describe(name).tier === hint.tier)
  if (hit) return { model: hit, tier: hint.tier, reason: hint.why, fallback: false }
  // 想要的档位一个都没有：退到「均衡」，再退到第一个 —— 不报错，只是不贴切
  const balanced = list.find((name) => describe(name).tier === 'balanced')
  if (balanced) {
    return { model: balanced, tier: 'balanced', reason: '没有正好合适的模型，先用均衡档', fallback: true }
  }
  return { model: list[0], tier: describe(list[0]).tier, reason: '按列表顺序先选第一个', fallback: true }
}

/** 档位说明表 —— 界面渲染分组标题用 */
function tierMeta(key) {
  return TIER_META[key] || TIER_META[FALLBACK_TIER]
}

/** 能力标记（界面渲染小徽标用）。**只描述，不做开关。** */
function capabilityBadges(model) {
  const info = describe(model)
  const out = []
  if (info.vision) out.push({ key: 'vision', label: '看图' })
  if (info.tools) out.push({ key: 'tools', label: '工具' })
  if (info.contextK > 0) {
    out.push({
      key: 'context',
      label: info.contextK >= 1000 ? Math.round(info.contextK / 1000) + 'M' : info.contextK + 'K',
    })
  }
  return out
}

/** 概览（自检用，不暴露正文） */
function summary() {
  const tiers = {}
  for (const item of CATALOG) {
    tiers[item.tier] = (tiers[item.tier] || 0) + 1
  }
  return { rules: CATALOG.length, tiers }
}

module.exports = {
  describe,
  groupModels,
  recommendModel,
  tierMeta,
  capabilityBadges,
  summary,
  TIERS,
  TIER_META,
  FALLBACK_TIER,
  TASK_HINTS,
  CATALOG,
}
