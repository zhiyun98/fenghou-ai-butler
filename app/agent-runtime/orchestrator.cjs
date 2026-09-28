'use strict'

/* ============================================================
 * 多智能体编排核心（联合会话）
 *
 * 场景：把 2–8 个不同人格的智能体组成一支小队，让它们**并行**看同一个问题，
 *       各自给出独立结论，再由主智能体汇总 —— 或只并列展示、由人自己看。
 *
 * 🔴 这一层最容易做错的三件事（都是「看起来能跑但语义已经错了」）：
 *
 *   1. **上下文串味**。
 *      成员必须各拿一份**独立**的消息数组。若图省事共用同一个数组，
 *      甲的输出会进到乙的上下文里 —— 它们不再是独立判断，
 *      而是「第一个人的答案在带偏后面所有人」。
 *      并行跑还会彼此踩踏。所以 `buildMemberMessages()` 每次都返回新数组。
 *
 *   2. **成本失控**。
 *      N 个成员并行 = N 倍 token。这不是「贵一点」，是**乘数级**的。
 *      所以这里有两道闸（见 `estimateCost` / `runTeam`）：
 *        ① 跑之前**预估**，超过预算直接不启动（省下的是真金白银）；
 *        ② 跑起来之后**累计实测**，到硬上限就中止剩下的成员。
 *      两道闸缺一不可：预估防「一开始就不该跑」，硬上限防「预估不准还继续烧」。
 *
 *   3. **审批门被绕过**。
 *      成员要用工具，走的必须还是**同一条** executeTool（授权 → 入参 → 审批 → 执行）。
 *      ⚠️ 尤其注意 `TOOL_SUSPENDED`：它是「等待用户审批」的中断信号，
 *      **必须原样往外抛**，绝不能被当成「这个成员失败了」吞掉 ——
 *      一吞，编排就会换个办法继续跑，审批门当场失效。
 *      这一条与 native.cjs / external.cjs 里那两处 if 是同一条红线。
 *
 * 不依赖任何 Electron API，可被 Node 测试直接 require。
 * ============================================================ */

/** 单次联合会话的成员数边界。少于 2 就不叫「联合」；多于 8 成本与可读性都崩。 */
const MIN_MEMBERS = 2
const MAX_MEMBERS = 8

/**
 * 默认的 token 硬上限。
 *
 * 取 60k 的理由：一次单人对话通常在 2–6k，8 个成员并行就是 16–48k；
 * 60k 能容纳一次正常的 8 人联合会话，又能在「某个成员跑飞了疯狂重试」时
 * 及时踩刹车。**它是上限不是目标** —— 正常用法不该碰到它。
 */
const DEFAULT_TOKEN_BUDGET = 60000

/** 单个成员允许的输出上限，防止某一个成员吃掉全部预算。 */
const DEFAULT_MEMBER_MAX_TOKENS = 4000

/** 汇总策略 */
const SUMMARY_STRATEGIES = ['chair', 'none']

/** 抽查文本大致占多少 token：中文约 1 字 1 token，英文约 4 字符 1 token。
 *  这里取保守估计（偏大），宁可把预算估高一点，也不要估低了跑超。 */
function roughTokens(text) {
  const s = String(text == null ? '' : text)
  if (!s) return 0
  // 非 ASCII（中文等）按 1 字符 ≈ 1 token；ASCII 按 4 字符 ≈ 1 token
  let ascii = 0
  let wide = 0
  for (const ch of s) {
    if (ch.charCodeAt(0) < 128) ascii += 1
    else wide += 1
  }
  return Math.ceil(ascii / 4) + wide
}

/**
 * 预估一次联合会话的成本 —— **跑之前**算，用来决定「该不该跑」。
 *
 * 估算口径（故意给上界）：
 *   每个成员 = 输入（人格提示 + 用户提问 + 每成员附加上下文）× 可能的多轮
 *            + 输出上限
 *   再乘成员数，最后加上汇总那一次。
 *
 * ⚠️ 这是**估算不是承诺**。工具往返轮次、实际输出长度都会浮动，
 * 所以它只用来拦「明显不该跑的」，真正兜底的是运行时的硬上限。
 *
 * @returns {{estimated: number, members: number, breakdown: Array, overBudget: boolean, budget: number}}
 */
function estimateCost({ members, input, budget = DEFAULT_TOKEN_BUDGET, memberMaxTokens = DEFAULT_MEMBER_MAX_TOKENS, maxToolRounds = 0, strategy = 'chair' }) {
  const list = Array.isArray(members) ? members : []
  const inputTokens = roughTokens(input)
  const breakdown = list.map((member) => {
    const promptTokens = roughTokens(member && member.prompt)
    // 工具往返会让上下文反复重发，按轮次线性放大（保守取 2 倍系数）
    const roundFactor = 1 + Math.max(0, Number(maxToolRounds) || 0) * 2
    const inputSide = Math.ceil((promptTokens + inputTokens) * roundFactor)
    return {
      agentId: String((member && member.id) || ''),
      inputTokens: inputSide,
      outputTokens: Math.max(0, Number(memberMaxTokens) || 0),
      total: inputSide + Math.max(0, Number(memberMaxTokens) || 0),
    }
  })
  const membersTotal = breakdown.reduce((sum, item) => sum + item.total, 0)
  // 汇总要把所有成员的产出再读一遍，所以它的输入 = 成员产出之和
  const summaryTokens = strategy === 'chair' ? membersTotal + Math.max(0, Number(memberMaxTokens) || 0) : 0
  const estimated = membersTotal + summaryTokens
  const cap = Math.max(0, Number(budget) || 0)
  return {
    estimated,
    members: list.length,
    breakdown,
    overBudget: estimated > cap,
    budget: cap,
  }
}

/**
 * 给某个成员构造**独立**的上下文。
 *
 * 🔴 每次调用都返回新数组 —— 这是「上下文隔离」的落点。
 * 共用同一份 messages 会让甲的结论污染乙的判断，
 * 那样跑出来的「多方独立意见」是假的。
 *
 * 成员之间的差异只用 `prompt`（人格）与 `extra`（这一成员被要求的侧重）表达，
 * 用户的问题原文对所有成员**完全一致** —— 不同的问题问不同的成员，
 * 那不是联合会话，是分别提问。
 */
function buildMemberMessages({ member, input, context = [] }) {
  const messages = []
  const prompt = String((member && member.prompt) || '').trim()
  if (prompt) messages.push({ role: 'system', content: prompt })
  for (const item of Array.isArray(context) ? context : []) {
    // 沿用调用方给的上下文（如检索结果），仍然拷贝一份，不与外部共享引用
    messages.push({ ...item })
  }
  messages.push({ role: 'user', content: String(input == null ? '' : input) })
  return messages
}

/** 取消信号被触发时用的错误，便于与「成员自己失败」区分。 */
function abortError() {
  const error = new Error('联合会话已取消')
  error.code = 'TEAM_ABORTED'
  return error
}

/**
 * 跑一次联合会话。
 *
 * @param {object} opts
 * @param {Array}    opts.members      成员（2–8 个，每个至少 {id})
 * @param {string}   opts.input        用户的问题
 * @param {Array}    [opts.context]    公共上下文（检索结果等），每成员各拷一份
 * @param {AbortSignal} [opts.signal]  用于取消
 * @param {Function} opts.runMember    ({member, messages, signal, budgetLeft}) => Promise<{text, tokensUsed?}>
 * @param {Function} [opts.summarize]  汇总器 ({input, results, signal, budgetLeft}) => Promise<{text, tokensUsed?}>
 * @param {string}   [opts.strategy]   'chair'（主智能体汇总）/ 'none'（只并列）
 * @param {number}   [opts.budget]     token 硬上限
 * @param {boolean}  [opts.skipEstimate] 跳过预估拦截（供「用户已确认要跑」的场景）
 * @returns {Promise<object>} 结果报告，**不抛错**（除取消外）——
 *          某个成员失败不代表整场失败，部分结果也是有价值的。
 */
async function runTeam({
  members,
  input,
  context = [],
  signal,
  runMember,
  summarize,
  strategy = 'chair',
  budget = DEFAULT_TOKEN_BUDGET,
  memberMaxTokens = DEFAULT_MEMBER_MAX_TOKENS,
  maxToolRounds = 0,
  skipEstimate = false,
}) {
  // ---- 入参校验：宁可在开跑前报清楚，也不要跑到一半才发现配置不对 ----
  if (!Array.isArray(members)) throw new Error('联合会话的成员必须是一个数组')
  if (members.length < MIN_MEMBERS) throw new Error(`联合会话至少需要 ${MIN_MEMBERS} 个智能体`)
  if (members.length > MAX_MEMBERS) throw new Error(`单次联合会话最多允许 ${MAX_MEMBERS} 个智能体`)
  if (typeof runMember !== 'function') throw new Error('缺少智能体执行器')
  if (!SUMMARY_STRATEGIES.includes(strategy)) {
    throw new Error(`未知的汇总策略：${strategy}`)
  }
  if (strategy === 'chair' && typeof summarize !== 'function') {
    throw new Error('选择「主智能体汇总」时必须提供汇总器')
  }
  const ids = members.map((m) => String((m && m.id) || '')).filter(Boolean)
  if (new Set(ids).size !== ids.length) throw new Error('联合会话的成员不能重复')

  // ---- 第一道闸：预估。超预算就**不启动**，省下的是真金白银 ----
  const cost = estimateCost({ members, input, budget, memberMaxTokens, maxToolRounds, strategy })
  if (cost.overBudget && !skipEstimate) {
    const error = new Error(
      `预估消耗约 ${cost.estimated} token，超过本次预算上限 ${cost.budget}。` +
        `请减少成员数、缩短问题，或调高预算后重试。`,
    )
    error.code = 'TEAM_BUDGET_EXCEEDED'
    error.estimate = cost
    throw error
  }

  const cap = Math.max(0, Number(budget) || 0)
  /** 每个成员的结果都在这里，失败也保留 —— 部分结果有价值 */
  const results = []
  let stopReason = ''

  /* ⚠️ 预算记账必须在**跑的过程中**做，不能在全部跑完之后再算 ——
     后者只能报告「已经花超了」，拦不住任何东西。
     因为是并行，无法精确到「谁先花完」；这里用保守策略：
     按成员顺序**预留**各自的输出额度，预留失败就不再启动该成员。
     这样最坏情况也不会超出「预算 + 一个成员的额度」。 */
  let reserved = 0
  const perMember = Math.max(0, Number(memberMaxTokens) || 0)
  let skipped = 0

  const settled = await Promise.allSettled(
    members.map(async (member, index) => {
      if (signal && signal.aborted) throw abortError()
      // 输入侧也要算进去，否则「预估」和「实测」两个口径会对不上
      const inputSide = roughTokens(input) + roughTokens(member && member.prompt)
      const need = inputSide + perMember
      if (cap > 0 && reserved + need > cap) {
        skipped += 1
        const error = new Error('已触及本次 token 预算上限，该成员未启动')
        error.code = 'TEAM_MEMBER_SKIPPED'
        throw error
      }
      reserved += need
      const messages = buildMemberMessages({ member, input, context })
      const budgetLeft = Math.max(0, cap - reserved)
      return { index, out: await runMember({ member, messages, signal, budgetLeft }) }
    }),
  )

  let used = 0
  for (let i = 0; i < settled.length; i += 1) {
    const member = members[i]
    const item = settled[i]
    if (item.status === 'fulfilled') {
      const { out } = item.value
      /* ⚠️ 执行器返回 null/undefined（或没有 text 字段）时，**不能**当成
         「成功但输出为空」记成 ok —— 界面会显示一个绿色徽标配空白正文，
         用户看到的是「它跑过了但什么都没说」。实际上这是调用链出了岔子，
         如实报失败才能让人知道要重试/去查。 */
      if (!out || typeof out !== 'object') {
        results.push({
          agentId: String((member && member.id) || ''),
          name: String((member && member.name) || ''),
          ok: false,
          error: '执行器没有返回结果',
        })
        continue
      }
      const tokens = Number(out && out.tokensUsed) || roughTokens(String((out && out.text) || ''))
      used += tokens
      results.push({
        agentId: String((member && member.id) || ''),
        name: String((member && member.name) || ''),
        ok: true,
        text: String((out && out.text) || ''),
        tokensUsed: tokens,
      })
    } else {
      const reason = item.reason
      // 🔴 取消要原样往外抛，不能当成「这个成员失败了」
      if (reason && reason.code === 'TEAM_ABORTED') throw reason
      /* 🔴 审批挂起同理：它是「等人批准」而不是「失败」。
         吞掉它 = 编排换个办法继续跑 = 审批门失效。 */
      if (reason && reason.code === 'TOOL_SUSPENDED') throw reason
      if (reason && reason.code === 'TEAM_MEMBER_SKIPPED') {
        stopReason = stopReason || 'TOKEN_BUDGET_REACHED'
        results.push({
          agentId: String((member && member.id) || ''),
          name: String((member && member.name) || ''),
          ok: false,
          skipped: true,
          error: String((reason && reason.message) || reason),
        })
        continue
      }
      results.push({
        agentId: String((member && member.id) || ''),
        name: String((member && member.name) || ''),
        ok: false,
        error: String((reason && reason.message) || reason),
      })
    }
  }

  // ---- 第二道闸：实测已到顶就不再跑汇总 ----
  let summary = null
  const okResults = results.filter((r) => r.ok)
  if (used >= cap && cap > 0) {
    stopReason = 'TOKEN_BUDGET_REACHED'
  } else if (strategy === 'chair' && okResults.length > 0) {
    if (signal && signal.aborted) throw abortError()
    try {
      const out = await summarize({
        input,
        results: okResults,
        signal,
        budgetLeft: Math.max(0, cap - used),
      })
      const tokens = Number(out && out.tokensUsed) || roughTokens(String((out && out.text) || ''))
      used += tokens
      summary = { ok: true, text: String((out && out.text) || ''), tokensUsed: tokens }
    } catch (e) {
      if (e && e.code === 'TEAM_ABORTED') throw e
      if (e && e.code === 'TOOL_SUSPENDED') throw e
      // 汇总失败不该让整场白跑 —— 逐成员结果仍然有效
      summary = { ok: false, error: String((e && e.message) || e) }
    }
  } else if (strategy === 'chair') {
    stopReason = stopReason || 'NO_MEMBER_SUCCEEDED'
  }

  return {
    ok: okResults.length > 0,
    strategy,
    results,
    summary,
    estimate: cost,
    tokensUsed: used,
    budget: cap,
    budgetReached: used >= cap,
    /** 因预算不足而**没有启动**的成员数 —— 必须如实报出来，
        否则用户会以为「8 个成员都看过这个问题」，实际只跑了 3 个。 */
    skipped,
    stopReason,
    succeeded: okResults.length,
    failed: results.length - okResults.length,
  }
}

/**
 * 把逐成员结果拼成一段给主智能体/人看的文本。
 *
 * 每个成员**单独成段并标名**：合在一起会让人分不清哪句话是谁说的，
 * 而「谁说的」正是联合会话的价值所在。
 */
function formatResults(results) {
  const list = Array.isArray(results) ? results : []
  return list
    .map((item) => {
      const name = item.name || item.agentId || '未知成员'
      if (!item.ok) return `## ${name}\n（该成员未成功：${item.error || '未知原因'}）`
      return `## ${name}\n${item.text || '（无输出）'}`
    })
    .join('\n\n')
}

module.exports = {
  runTeam,
  estimateCost,
  buildMemberMessages,
  formatResults,
  roughTokens,
  MIN_MEMBERS,
  MAX_MEMBERS,
  DEFAULT_TOKEN_BUDGET,
  DEFAULT_MEMBER_MAX_TOKENS,
  SUMMARY_STRATEGIES,
}
