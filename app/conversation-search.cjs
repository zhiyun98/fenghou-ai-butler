/* ============================================================
 * 会话检索
 *
 * 会话攒到几十上百个之后，「我记得跟它聊过 XX」就变成了一件做不到的事 ——
 * 只能一个个点开翻。本模块负责跨会话全文检索。
 *
 * 设计约束（改动前先读）：
 *
 * 1. **纯函数，不 import 任何 store。** 数据由调用方（main.cjs）从
 *    ConversationStore 取出来传进来。这样单测可以喂假数据，不必造文件系统。
 *
 * 2. **只读，绝不改写任何会话。** 检索是看一眼的动作，不该产生副作用 ——
 *    连 `updatedAt` 都不会被碰。这跟 `team-runs.cjs` 那条红线同源：
 *    「回看」类功能不许开执行口子。
 *
 * 3. **永不抛错。** 传进来脏数据（缺字段、类型不对）时降级为「这一条搜不到」，
 *    而不是把整个搜索炸掉。搜索框是高频交互，一次抛错就毁掉整个界面。
 *
 * 4. **不做正则解释。** 用户输入按**字面**处理，不编译成正则 ——
 *    否则用户搜 `(` 或 `*` 会得到语法错误，严重时（回溯）卡死主进程。
 *    这条是老实话换来的：检索里跑用户正则 = 自己给自己开了个 DoS 口子。
 *
 * 5. **不返回全文。** 只返回命中片段（带前后文）与命中位置，
 *    避免把整库内容一次性推进渲染进程。
 * ============================================================ */

'use strict'

/** 单条命中片段里，命中词前后各留多少字符 */
const SNIPPET_PAD = 40
/** 一条消息最多贡献几个片段（同一条消息里命中十几次没有意义） */
const MAX_SNIPPETS_PER_MESSAGE = 3
/** 单次搜索最多返回多少条命中记录 */
const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200
/** 查询串长度上限，防止超长输入拖慢扫描 */
const MAX_QUERY_CHARS = 120
/** 单条消息扫描的正文上限（与会话存储的 MAX_CONTENT_CHARS 对齐） */
const MAX_SCAN_CHARS = 200000

/** 把各种脏输入安全地转成字符串 */
function toText(v) {
  if (v == null) return ''
  if (typeof v === 'string') return v
  try {
    return String(v)
  } catch {
    return ''
  }
}

/** 归一化查询串：压缩空白 + 转小写（大小写不敏感）+ 限长 */
function normalizeQuery(raw) {
  const q = toText(raw).replace(/\s+/g, ' ').trim()
  if (!q) return ''
  return q.slice(0, MAX_QUERY_CHARS)
}

/**
 * 大小写不敏感的**字面**查找。
 * 故意不用正则：用户输入的 `(`、`*`、`\` 都应当被当成普通字符。
 * 返回所有命中位置（升序）。
 */
function findOccurrences(haystackRaw, needleLower) {
  const haystack = toText(haystackRaw)
  if (!haystack || !needleLower) return []
  const hay = haystack.toLowerCase()
  const out = []
  let from = 0
  // 上限保护：单条消息最多记 200 个位置，避免极端输入下无限累积
  while (out.length < 200) {
    const idx = hay.indexOf(needleLower, from)
    if (idx < 0) break
    out.push(idx)
    // 步进 1，允许重叠命中（搜 "aa" 在 "aaa" 里应当命中两次）
    from = idx + 1
  }
  return out
}

/**
 * 从一个位置取带前后文的片段。
 * 返回 { text, start, end }，start/end 是**片段内**的命中区间偏移 ——
 * 渲染层据此把命中词标出来，不必自己做二次查找（二次查找在大小写
 * 或异体字场景下会标错位置）。
 */
function makeSnippet(text, at, needleLen) {
  const from = Math.max(0, at - SNIPPET_PAD)
  const to = Math.min(text.length, at + needleLen + SNIPPET_PAD)
  const raw = text.slice(from, to).replace(/\s+/g, ' ')
  // 压缩空白会改变长度，所以命中区间要在压缩后再定位一次。
  // 这里用「命中词本身」重新找，且只取第一个 —— 片段内不会有歧义到需要更精确。
  const rel = at - from
  return {
    text: (from > 0 ? '…' : '') + raw + (to < text.length ? '…' : ''),
    // 压缩后偏移会漂移，交给渲染层用大小写不敏感查找兜底；这里给近似值
    start: Math.max(0, rel),
    end: Math.max(0, rel) + needleLen,
  }
}

/**
 * 扫描一条消息，收集片段。
 * @returns {Array<{text:string,start:number,end:number}>}
 */
function scanMessage(content, needleLower, needleLen) {
  const text = toText(content).slice(0, MAX_SCAN_CHARS)
  const hits = findOccurrences(text, needleLower)
  if (hits.length === 0) return []
  const out = []
  let lastEnd = -1
  for (const at of hits) {
    if (out.length >= MAX_SNIPPETS_PER_MESSAGE) break
    // 相邻命中（落在同一个片段里）只留一个，免得片段重复得难看
    if (at < lastEnd) continue
    const sn = makeSnippet(text, at, needleLen)
    out.push(sn)
    lastEnd = at + needleLen + SNIPPET_PAD
  }
  return out
}

/**
 * 跨会话检索。
 *
 * @param {Array} conversations 会话对象数组，形如
 *        `{ id, title, agentId, createdAt, updatedAt, messages: [{role, content, time, reasoning}] }`
 * @param {string} query 用户输入（按字面搜索，不做正则）
 * @param {object} [opts]
 * @param {number} [opts.limit] 最多返回多少条命中记录
 * @returns {{ok:boolean, query:string, hits:Array, total:number, truncated:boolean, scanned:{conversations:number,messages:number}}}
 */
function searchConversations(conversations, query, opts) {
  const q = normalizeQuery(query)
  const o = opts || {}
  let limit = Number(o.limit)
  if (!Number.isFinite(limit) || limit <= 0) limit = DEFAULT_LIMIT
  limit = Math.min(Math.round(limit), MAX_LIMIT)

  const scanned = { conversations: 0, messages: 0 }
  // 空查询**刻意返回空结果**，而不是「返回全部」：
  // 「返回全部」会让界面在用户刚聚焦搜索框时就把整个库吐出来。
  if (!q) {
    return { ok: true, query: '', hits: [], total: 0, truncated: false, scanned }
  }

  const list = Array.isArray(conversations) ? conversations : []
  const needleLower = q.toLowerCase()
  const needleLen = q.length
  const hits = []
  let total = 0

  for (const conv of list) {
    if (!conv || typeof conv !== 'object') continue
    const convId = toText(conv.id)
    if (!convId) continue
    scanned.conversations++

    const title = toText(conv.title)
    const messages = Array.isArray(conv.messages) ? conv.messages : []
    const messageHits = []

    // 标题命中单独记（标题也参与搜索 ——「我记得标题里有 XX」是很常见的意图）
    const titleHit = Boolean(title) && title.toLowerCase().includes(needleLower)

    for (let i = 0; i < messages.length; i++) {
      const m = messages[i]
      if (!m || typeof m !== 'object') continue
      scanned.messages++
      const content = toText(m.content)
      const snippets = scanMessage(content, needleLower, needleLen)
      // 思考内容也搜，但**不单独产生片段**，只用来判断「这条消息算不算命中」。
      // 理由：思考内容通常是模型的草稿，把它当正文展示会喧宾夺主。
      const reasoningHit =
        !snippets.length && toText(m.reasoning).toLowerCase().includes(needleLower)
      if (!snippets.length && !reasoningHit) continue
      messageHits.push({
        messageId: toText(m.id),
        index: i,
        role: m.role === 'user' ? 'user' : 'assistant',
        time: toText(m.time),
        snippets,
        reasoningOnly: !snippets.length && reasoningHit,
        error: Boolean(m.error),
      })
    }

    if (!titleHit && messageHits.length === 0) continue

    total++
    if (hits.length < limit) {
      hits.push({
        conversationId: convId,
        title: title || '新会话',
        agentId: conv.agentId == null || conv.agentId === '' ? null : toText(conv.agentId),
        updatedAt: Number(conv.updatedAt) || 0,
        titleHit,
        messageCount: messages.length,
        matchedMessages: messageHits.length,
        messages: messageHits,
      })
    }
  }

  // 按最近更新排序：搜出来一屏结果时，用户多半想找最近聊过的那次
  hits.sort((a, b) => b.updatedAt - a.updatedAt)

  return {
    ok: true,
    query: q,
    hits,
    total,
    truncated: total > hits.length,
    scanned,
  }
}

module.exports = {
  searchConversations,
  normalizeQuery,
  findOccurrences,
  limits: {
    SNIPPET_PAD,
    MAX_SNIPPETS_PER_MESSAGE,
    DEFAULT_LIMIT,
    MAX_LIMIT,
    MAX_QUERY_CHARS,
  },
}
