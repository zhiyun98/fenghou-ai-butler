/* ============================================================
 * 会话导出
 *
 * 把一段会话序列化成可带走的文本（Markdown / JSON）。
 *
 * ⚠️ 关于「为什么必须有导出」（改动前先读）
 *   `conversations.cjs` 选择**明文落盘**而非 safeStorage 加密，理由写在那边：
 *   一旦系统密钥环境变化，加密的历史会永久不可恢复，那对非技术用户是更糟的
 *   失败模式。**但那个选择有一个前提条件 —— 必须同时给出导出/备份能力**，
 *   否则用户的数据就被锁在这台机器、这个账户里了。本模块就是兑现那个承诺。
 *
 * 设计约束：
 *
 * 1. **纯函数，不写文件。** 写文件由主进程做，且**只写用户显式选定的路径**。
 *    这里只负责「生成字符串」，方便单测。
 *
 * 2. 🔴 **用户内容必须转义，不能破坏文档结构。**
 *    会话标题是用户输入（或从首条消息自动生成），里面完全可能有 `#`、`**`、
 *    ``` 围栏。若直接拼进 Markdown，用户标题写个「# 我的记录」就会把整篇的
 *    层级打乱；写个 ``` 会让后面所有内容掉进代码块。**这不是洁癖，是数据损坏。**
 *
 * 3. **永不抛错。** 缺字段、类型不对时降级为空串，而不是让导出崩掉。
 *    「导不出来」比「导出内容有点缺」严重得多 —— 前者等于数据丢了。
 * ============================================================ */

'use strict'

/** 单条消息正文导出上限，防止生成一个几十 MB 的文件把编辑器卡死 */
const MAX_CONTENT_CHARS = 200000
/** JSON 导出里单条消息正文上限（与存储对齐） */
const MAX_JSON_CONTENT_CHARS = 200000

function toText(v) {
  if (v == null) return ''
  if (typeof v === 'string') return v
  try {
    return String(v)
  } catch {
    return ''
  }
}

/**
 * ISO 时间 → 本地可读字符串。
 * 刻意不依赖解析成功：解析不了就把原文返回，**绝不显示「Invalid Date」**。
 */
function fmtTime(raw) {
  const s = toText(raw)
  if (!s) return ''
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) return s
  const p = (n) => String(n).padStart(2, '0')
  return (
    d.getFullYear() +
    '-' + p(d.getMonth() + 1) +
    '-' + p(d.getDate()) +
    ' ' + p(d.getHours()) +
    ':' + p(d.getMinutes()) +
    ':' + p(d.getSeconds())
  )
}

function fmtStamp(ms) {
  const n = Number(ms)
  if (!Number.isFinite(n) || n <= 0) return ''
  return fmtTime(new Date(n).toISOString())
}

/**
 * 转义「会破坏 Markdown 结构」的字符。
 *
 * 只转义真正会改变结构的那几个 —— 过度转义（比如把 `-` 也转掉）会让人
 * 拿到的是一堆反斜杠，读起来更糟。
 *   - 行首的 `#` `>` `-` `+` `*` 数字加点 → 会变成标题 / 引用 / 列表
 *   - ``` ``` ``` 围栏 → 会把后面整段吞进代码块（最严重）
 *   - `|` → 在表格里会拆列
 */
function escapeInline(raw) {
  return toText(raw)
    // 反引号围栏最容易造成大范围损坏，优先处理
    .replace(/```/g, '\\`\\`\\`')
    // 行首的块级标记（逐行处理，只动行首）
    .replace(/^(\s*)(#{1,6}\s)/gm, '$1\\$2')
    .replace(/^(\s*)(>\s?)/gm, '$1\\$2')
    .replace(/^(\s*)([-+*]\s)/gm, '$1\\$2')
    .replace(/^(\s*)(\d+\.\s)/gm, '$1\\$2')
    // 表格分隔符（正文里出现会拆列，虽然不是块首）
    .replace(/\|/g, '\\|')
}

/**
 * 选一段**够长**的代码围栏。
 *
 * 🔴 正文要用围栏包起来（模型输出里几乎一定有 Markdown 和代码，摊平会让
 * 引用块/代码块的边界含糊）。但正文**自己就含有 ``` **时，固定用三反引号
 * 会被提前关掉 —— 后面的内容会「逃出」围栏，整个文档结构塌掉。
 * 这是最容易踩的一个坑，因为助手回答里带代码块是常态，不是边缘情况。
 *
 * 解法：扫描正文里最长的连续反引号串，围栏比它更长即可（CommonMark 规则）。
 */
function fenceFor(text) {
  const s = toText(text)
  let maxRun = 0
  let cur = 0
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '`') {
      cur++
      if (cur > maxRun) maxRun = cur
    } else {
      cur = 0
    }
  }
  // 最少 3 个（Markdown 规范下限），需要时加长
  return '`'.repeat(Math.max(3, maxRun + 1))
}

/**
 * 把正文安全地包进围栏里。
 */
function wrapInFence(content) {
  const fence = fenceFor(content)
  // 正文以反引号开头时，围栏后紧跟换行会让它看起来像围栏的一部分；
  // 以换行打头即可，渲染结果不受影响。
  const body = toText(content)
  const lead = body.startsWith('`') ? '\n' : ''
  return fence + 'text' + lead + '\n' + body + '\n' + fence
}

/**
 * 导出为 Markdown。
 *
 * @param {object} conv 单个会话对象
 * @param {object} [opts]
 * @param {boolean} [opts.includeReasoning=true] 是否带上思考内容（可折叠）
 * @param {string}  [opts.appName='风候']
 * @param {string}  [opts.appVersion='']
 * @returns {string} Markdown 文本（永不抛错，最坏返回一个合法的空文档）
 */
function toMarkdown(conv, opts) {
  const o = opts || {}
  const includeReasoning = o.includeReasoning !== false
  const appName = toText(o.appName) || '风候'
  const appVersion = toText(o.appVersion)
  const c = conv && typeof conv === 'object' ? conv : {}

  // 标题里的换行要先抹平（用户重命名时可能粘进去），否则会拆成多行、
  // 第二行就成了正文 —— 那就不是标题了。
  const title = toText(c.title).replace(/\s+/g, ' ').trim() || '新会话'
  const messages = Array.isArray(c.messages) ? c.messages : []

  const lines = []
  // 🔴 标题**必须**转义后再拼：用户标题写「# 我的记录」时，
  // 不转义就会变成 `# # 我的记录` —— 凭空多出一级标题，后面的层级全乱。
  // （曾经在这里转义完又 `.replace(/^\\#/,'#')` 给还原回去，等于白做，已修。）
  lines.push('# ' + escapeInline(title))
  lines.push('')

  const meta = []
  const created = fmtStamp(c.createdAt)
  const updated = fmtStamp(c.updatedAt)
  if (created) meta.push('- 创建时间：' + created)
  if (updated) meta.push('- 最后更新：' + updated)
  meta.push('- 消息条数：' + messages.length)
  if (c.agentId) meta.push('- 关联智能体：' + escapeInline(toText(c.agentId)))
  meta.push('- 导出时间：' + fmtTime(new Date().toISOString()))
  meta.push(
    '- 导出工具：' + appName + (appVersion ? ' ' + appVersion : ''),
  )
  lines.push(...meta)
  lines.push('')
  lines.push('---')
  lines.push('')

  if (messages.length === 0) {
    lines.push('> 这个会话还没有任何消息。')
    lines.push('')
    return lines.join('\n')
  }

  for (const m of messages) {
    const msg = m && typeof m === 'object' ? m : {}
    const isUser = msg.role === 'user'
    const who = isUser ? '我' : '助手'
    const time = fmtTime(msg.time)
    const head = time ? '## ' + who + ' · ' + time : '## ' + who
    lines.push(head)
    if (msg.error) lines.push('')
    if (msg.error) lines.push('> ⚠️ 这条回复出错了。')
    lines.push('')

    const content = toText(msg.content).slice(0, MAX_CONTENT_CHARS)
    if (content.trim()) {
      // 围栏长度按正文内容动态选，见 fenceFor 的说明
      lines.push(wrapInFence(content))
    } else {
      lines.push('_（无正文）_')
    }
    lines.push('')

    if (includeReasoning) {
      const reasoning = toText(msg.reasoning).slice(0, MAX_CONTENT_CHARS)
      if (reasoning.trim()) {
        lines.push('<details><summary>思考过程</summary>')
        lines.push('')
        lines.push(wrapInFence(reasoning))
        lines.push('')
        lines.push('</details>')
        lines.push('')
      }
    }

    const sources = Array.isArray(msg.sources) ? msg.sources : []
    if (sources.length > 0) {
      lines.push('参考来源：')
      lines.push('')
      for (const s of sources) {
        const rel = toText(s && s.rel)
        if (!rel) continue
        lines.push('- ' + escapeInline(rel))
      }
      lines.push('')
    }

    const dur = Number(msg.durationMs)
    if (Number.isFinite(dur) && dur > 0) {
      lines.push('_耗时 ' + Math.round(dur) + ' ms_')
      lines.push('')
    }
  }

  return lines.join('\n')
}

/**
 * 导出为 JSON。
 * 结构与会话存储文件保持一致（多了 exportedAt / exportedBy），
 * 这样「导出的文件」可以直接当成一个会话文件用。
 *
 * @returns {string} 格式化后的 JSON 文本
 */
function toJson(conv, opts) {
  const o = opts || {}
  const c = conv && typeof conv === 'object' ? conv : {}
  const messages = Array.isArray(c.messages) ? c.messages : []

  const payload = {
    id: toText(c.id),
    title: toText(c.title) || '新会话',
    agentId: c.agentId == null || c.agentId === '' ? null : toText(c.agentId),
    createdAt: Number(c.createdAt) || 0,
    updatedAt: Number(c.updatedAt) || 0,
    exportedAt: new Date().toISOString(),
    exportedBy: toText(o.appName) || '风候',
    messages: messages.map((m) => {
      const msg = m && typeof m === 'object' ? m : {}
      const out = {
        id: toText(msg.id),
        role: msg.role === 'user' ? 'user' : 'assistant',
        content: toText(msg.content).slice(0, MAX_JSON_CONTENT_CHARS),
        time: toText(msg.time),
      }
      if (msg.error) out.error = true
      if (msg.reasoning) out.reasoning = toText(msg.reasoning).slice(0, MAX_JSON_CONTENT_CHARS)
      if (Array.isArray(msg.sources) && msg.sources.length > 0) {
        out.sources = msg.sources.map((s) => ({
          rel: toText(s && s.rel),
          kind: toText(s && s.kind),
        }))
      }
      const dur = Number(msg.durationMs)
      if (Number.isFinite(dur) && dur >= 0) out.durationMs = Math.round(dur)
      return out
    }),
  }

  try {
    return JSON.stringify(payload, null, 2)
  } catch {
    // 理论上到不了这里（上面已全部转成原始类型），但兜底不能崩
    return JSON.stringify({ id: payload.id, title: payload.title, messages: [] }, null, 2)
  }
}

/**
 * 生成建议的文件名（**只给建议，最终路径由用户选**）。
 *
 * 🔴 文件名必须清洗：Windows 不允许 `\ / : * ? " < > |`，
 * 且 `/` 与 `..` 会造成目录穿越。用户标题里出现这些字符非常正常
 * （「报销/差旅」就是一个），不清洗会让保存直接失败、或写到别处去。
 */
function suggestFileName(conv, ext) {
  const c = conv && typeof conv === 'object' ? conv : {}
  let base = toText(c.title) || '新会话'
  base = base
    // 空白与所有路径/保留字符一律换成下划线
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    // 收敛连续下划线
    .replace(/_{2,}/g, '_')
    // 开头的点（隐藏文件 / `..`）一律去掉
    .replace(/^\.+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    // 结尾的点和空格在 Windows 上会被静默吞掉，主动去掉
    .replace(/[.\s]+$/, '')
  if (!base) base = '会话'
  // 给时间戳打头，保证同名会话不会互相覆盖
  const stamp = fmtStamp(c.updatedAt || Date.now()).replace(/[-: ]/g, '').slice(0, 14)
  const safeExt = toText(ext).replace(/[^a-z0-9]/gi, '') || 'md'
  const name = (stamp ? stamp + '_' : '') + base
  // 整体长度保护（Windows 全路径 260 限制）
  return name.slice(0, 80) + '.' + safeExt
}

module.exports = {
  toMarkdown,
  toJson,
  suggestFileName,
  escapeInline,
  fmtTime,
  fmtStamp,
  limits: { MAX_CONTENT_CHARS, MAX_JSON_CONTENT_CHARS },
}
