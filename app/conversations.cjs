/* ============================================================
 * 会话存储
 *
 * 之前所有对话只活在渲染进程的内存里，关掉应用就全没了 —— 这会让试用者
 * 第一天就失去信任。本模块负责把会话持久化到本机，并支持多会话。
 *
 * 存放位置：app.getPath('userData')/conversations/<id>.json
 *   - 放在应用自己的数据目录，不去动用户授权目录（那是只读/受控写入的地盘）
 *   - 一个会话一个文件：改动只重写受影响的那一个，不必整体重写
 *   - id 由本模块生成，**绝不采用外部传入的字符串当文件名**（防目录穿越）
 *
 * ⚠️ 关于加密的取舍（改动前先读）
 *   会话内容**按明文 JSON 存放**，未加密。这是有意的：
 *   safeStorage 加密虽然可行，但一旦系统密钥环境变化（重装系统、换用户、
 *   重置凭据），历史会**永久不可恢复** —— 对非技术用户来说这是更糟的失败模式。
 *   因此这里选择明文落盘（位于当前用户目录，受系统账户权限保护），
 *   并把「删除会话」「清空全部」做得足够容易。若将来要加密，必须同时给出
 *   导出/备份能力，否则不要做。
 *
 * 隐私相关：只保存用户输入、模型回复、可折叠思考内容与回答耗时；
 *   检索时注入给模型的资料片段**不会**被写入（那些内容属于资料库，
 *   留在资料库里，不该在会话文件中再复制一份）。
 * ============================================================ */

'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const MAX_CONVERSATIONS = 500
const MAX_MESSAGES_PER_CONV = 500
const MAX_CONTENT_CHARS = 200000
const MAX_TITLE_CHARS = 60
const LIST_PREVIEW_CHARS = 40

function newId() {
  return 'c' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex')
}

/** 只保留允许持久化的字段：streaming / 提议 id 这类临时状态不该落盘 */
function sanitizeMessage(m) {
  const src = m || {}
  const out = {
    id: String(src.id || 'm' + Date.now().toString(36)),
    role: src.role === 'user' ? 'user' : 'assistant',
    content: String(src.content == null ? '' : src.content).slice(0, MAX_CONTENT_CHARS),
    time: String(src.time || ''),
  }
  if (src.error) out.error = true
  if (src.reasoning) {
    out.reasoning = String(src.reasoning).slice(0, MAX_CONTENT_CHARS)
  }
  if (Array.isArray(src.processSteps) && src.processSteps.length > 0) {
    out.processSteps = src.processSteps.slice(0, 12).map((step) => ({
      key: String(step && step.key || '').slice(0, 40),
      label: String(step && step.label || '').slice(0, 160),
      status: ['active', 'done', 'error'].includes(String(step && step.status))
        ? String(step.status)
        : 'done',
    })).filter((step) => step.key && step.label)
  }
  const durationMs = Number(src.durationMs)
  if (Number.isFinite(durationMs) && durationMs >= 0) {
    out.durationMs = Math.min(Math.round(durationMs), 24 * 60 * 60 * 1000)
  }
  if (Array.isArray(src.sources) && src.sources.length > 0) {
    out.sources = src.sources.slice(0, 12).map((s) => ({
      rel: String(s.rel || ''),
      kind: String(s.kind || ''),
      seq: Number(s.seq) || 0,
      score: Number(s.score) || 0,
    }))
  }
  return out
}

/** 从首条用户消息生成标题 */
function makeTitle(text) {
  let t = String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
  // 标题只反映「第一句话」，所以附件说明（形如「（附 3 份资料）」）不计入。
  // 必须放在 \s+/g 压缩后剥离，否则全角括号前后可能粘着空格。
  t = t.replace(/（附\s*\d+\s*份资料）\s*$/, '')
  if (!t) return '新会话'
  return t.length > MAX_TITLE_CHARS ? t.slice(0, MAX_TITLE_CHARS) + '…' : t
}

class ConversationStore {
  /**
   * @param {object} opts
   * @param {string} opts.dir    存放目录（由调用方给出，通常是 userData/conversations）
   * @param {Function} [opts.log]
   */
  constructor(opts) {
    this.dir = opts.dir || null
    this.log = opts.log || (() => {})
    /** @type {Map<string, object>} */
    this.items = new Map()
  }

  /**
   * 切换数据目录（登录 / 退出 / 换账户时调用）。
   *
   * 传 null 表示「当前没有登录用户」：此时清空内存中的会话并把目录置空，
   * 后续任何写入都会被拒绝 —— 退出登录后绝不能还留着上一位用户的会话在内存里。
   */
  useDir(dir) {
    this.items.clear()
    this.dir = dir || null
    if (this.dir) return this.load()
    return { loaded: 0 }
  }

  fileFor(id) {
    if (!this.dir) throw new Error('当前没有登录用户，无法访问会话')
    // 双保险：id 只允许字母数字与连字符，杜绝任何路径拼接的可能
    if (!/^[A-Za-z0-9-]+$/.test(String(id))) throw new Error('非法的会话 id')
    return path.join(this.dir, String(id) + '.json')
  }

  load() {
    let names = []
    try {
      names = fs.readdirSync(this.dir)
    } catch {
      // 目录还不存在，属于首次运行
      return { loaded: 0 }
    }

    let loaded = 0
    let bad = 0
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      const id = name.slice(0, -5)
      if (!/^[A-Za-z0-9-]+$/.test(id)) continue
      try {
        const raw = fs.readFileSync(path.join(this.dir, name), 'utf8')
        const obj = JSON.parse(raw)
        if (!obj || !Array.isArray(obj.messages)) throw new Error('结构不完整')
        this.items.set(id, {
          id,
          title: String(obj.title || '新会话'),
          // agentId 允许 null —— 表示「通用会话」，与具体智能体解耦。
          // 历史数据中若没有该字段或为空，保留为 null 而不是强制填 'general'。
          agentId: obj.agentId == null || obj.agentId === '' ? null : String(obj.agentId),
          createdAt: Number(obj.createdAt) || Date.now(),
          updatedAt: Number(obj.updatedAt) || Date.now(),
          messages: obj.messages.map(sanitizeMessage),
        })
        loaded++
      } catch (e) {
        // 单个文件坏了不能影响整体：跳过并留痕
        bad++
        this.log('[会话] 跳过损坏的文件 ' + name + '：' + ((e && e.message) || e))
      }
    }
    return { loaded, bad }
  }

  /** 落盘单个会话。先写临时文件再改名，避免写到一半断电留下半个文件 */
  persist(conv) {
    if (!this.dir) {
      this.log('[会话] 当前没有登录用户，拒绝写入')
      return false
    }
    try {
      fs.mkdirSync(this.dir, { recursive: true })
      const target = this.fileFor(conv.id)
      const tmp = target + '.tmp'
      const payload = JSON.stringify(
        {
          id: conv.id,
          title: conv.title,
          agentId: conv.agentId,
          createdAt: conv.createdAt,
          updatedAt: conv.updatedAt,
          messages: conv.messages,
        },
        null,
        0,
      )
      fs.writeFileSync(tmp, payload, 'utf8')
      try {
        fs.renameSync(tmp, target)
      } catch {
        // 某些环境不允许改名覆盖，退化为直接写目标文件
        fs.writeFileSync(target, payload, 'utf8')
      }
      return true
    } catch (e) {
      this.log('[会话] 保存失败 ' + conv.id + '：' + ((e && e.message) || e))
      return false
    }
  }


  /** 列表（不含消息正文），按最近更新排序 */
  list() {
    const out = []
    for (const c of this.items.values()) {
      const last = c.messages.length ? c.messages[c.messages.length - 1] : null
      out.push({
        id: c.id,
        title: c.title,
        agentId: c.agentId,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        messageCount: c.messages.length,
        preview: last ? String(last.content || '').replace(/\s+/g, ' ').slice(0, LIST_PREVIEW_CHARS) : '',
      })
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt)
    return out
  }

  get(id) {
    const c = this.items.get(String(id))
    return c ? { ...c, messages: c.messages.slice() } : null
  }

  create(opts) {
    const o = opts || {}
    if (this.items.size >= MAX_CONVERSATIONS) {
      // 达到上限时，淘汰最久未更新的空会话或最旧会话
      const oldest = this.list()[this.list().length - 1]
      if (oldest) this.remove(oldest.id)
    }
    const now = Date.now()
    const conv = {
      id: newId(),
      title: String(o.title || '新会话').slice(0, MAX_TITLE_CHARS),
      // 不传或传 null/空字符串时，存 null —— 表示「通用会话」，
      // 智能体是后续通过 skill 接入的角色，新建聊天不应绑定特定智能体。
      agentId: o.agentId == null || o.agentId === '' ? null : String(o.agentId),
      createdAt: now,
      updatedAt: now,
      messages: [],
    }
    this.items.set(conv.id, conv)
    this.persist(conv)
    return conv
  }

  rename(id, title) {
    const c = this.items.get(String(id))
    if (!c) return { ok: false, message: '会话不存在' }
    const t = String(title == null ? '' : title).trim()
    c.title = (t || '未命名会话').slice(0, MAX_TITLE_CHARS)
    c.updatedAt = Date.now()
    this.persist(c)
    return { ok: true, title: c.title }
  }

  remove(id) {
    const key = String(id)
    const c = this.items.get(key)
    if (!c) return { ok: false, message: '会话不存在' }
    this.items.delete(key)
    try {
      fs.unlinkSync(this.fileFor(key))
    } catch (e) {
      // 删除失败要如实告知：文件还在磁盘上，不能假装删掉了
      this.log('[会话] 删除文件失败 ' + key + '：' + ((e && e.message) || e))
      return { ok: true, fileRemoved: false, message: '记录已移除，但文件未能删除，可能仍残留在磁盘上' }
    }
    return { ok: true, fileRemoved: true }
  }

  /**
   * 批量删除。
   *
   * 刻意不做「全部成功才算成功」的原子语义：每个会话是独立文件，
   * 一个删不掉（被占用、权限不足）不该连累其他的。但必须**如实分类报告**：
   *   - failed     ：记录不存在或删除失败
   *   - leftovers  ：记录已从内存移除，但文件仍残留在磁盘上
   * 后一种最容易被忽略 —— 界面说"删掉了"，磁盘上却还留着用户数据。
   */
  removeMany(ids) {
    const results = []
    for (const raw of ids || []) {
      const key = String(raw)
      let r
      try {
        r = this.remove(key)
      } catch (e) {
        r = { ok: false, message: (e && e.message) || String(e) }
      }
      results.push({ id: key, ...r })
    }
    return {
      ok: results.every((r) => r.ok),
      removed: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).map((r) => ({ id: r.id, message: r.message || '删除失败' })),
      leftovers: results.filter((r) => r.ok && r.fileRemoved === false).map((r) => r.id),
    }
  }

  appendMessage(id, message) {
    const c = this.items.get(String(id))
    if (!c) return { ok: false, message: '会话不存在' }
    const m = sanitizeMessage(message)
    c.messages.push(m)

    // 标题原本是「新会话」的话，用第一条用户消息补上
    if (m.role === 'user' && (c.title === '新会话' || !c.title)) {
      c.title = makeTitle(m.content)
    }

    if (c.messages.length > MAX_MESSAGES_PER_CONV) {
      c.messages.splice(0, c.messages.length - MAX_MESSAGES_PER_CONV)
    }
    c.updatedAt = Date.now()
    const saved = this.persist(c)
    return { ok: true, id: m.id, title: c.title, saved }
  }

  updateMessage(id, messageId, patch) {
    const c = this.items.get(String(id))
    if (!c) return { ok: false, message: '会话不存在' }
    const idx = c.messages.findIndex((m) => m.id === String(messageId))
    if (idx < 0) return { ok: false, message: '消息不存在' }
    const merged = sanitizeMessage({ ...c.messages[idx], ...(patch || {}) })
    c.messages[idx] = merged
    c.updatedAt = Date.now()
    this.persist(c)
    return { ok: true }
  }

  clearAll() {
    let removed = 0
    let failed = 0
    for (const id of Array.from(this.items.keys())) {
      const r = this.remove(id)
      if (r.ok && r.fileRemoved) removed++
      else failed++
    }
    return { ok: true, removed, failed }
  }

  snapshot() {
    const list = this.list()
    let messages = 0
    for (const c of this.items.values()) messages += c.messages.length
    return {
      dir: this.dir,
      count: list.length,
      messages,
      limits: {
        maxConversations: MAX_CONVERSATIONS,
        maxMessagesPerConversation: MAX_MESSAGES_PER_CONV,
        maxContentChars: MAX_CONTENT_CHARS,
      },
      list,
    }
  }
}

module.exports = {
  ConversationStore,
  makeTitle,
  sanitizeMessage,
  limits: {
    MAX_CONVERSATIONS,
    MAX_MESSAGES_PER_CONV,
    MAX_CONTENT_CHARS,
    MAX_TITLE_CHARS,
  },
}
