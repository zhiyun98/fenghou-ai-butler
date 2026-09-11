/* ============================================================
 * 受控写入
 *
 * 这是本项目第一次引入「会改变用户磁盘」的能力，所以设计上有意做得保守。
 * 改动前请先读完这段。
 *
 * 一、本模块只做「写入」，不做「执行命令」
 *     执行命令的风险量级完全不同，不在这里。范围越小越容易守。
 *
 * 二、模型不能直接写。只能「提议」，必须由人逐条确认
 *     - 模型输出里带结构化标记 → 解析成待确认提议
 *     - 界面展示真实的「目标路径 + 内容预览 + 是否覆盖」
 *     - 用户点确认，才真正落盘
 *     - 提议有有效期，避免陈旧提议被误确认
 *
 * 三、不可绕过的硬约束（即使人已确认，仍然拒绝）
 *     - 目标必须落在已授权的资料目录内（复用已有的路径边界校验）
 *     - 命中密钥类文件名一律拒绝（不允许覆盖 .env 之类）
 *     - 单文件大小上限
 *
 * 四、可撤销
 *     覆盖前先记住原内容；新建的记住「原本不存在」。撤销即恢复原状。
 *
 * ⚠️ 必须知道的风险（不要因为"有确认"就放松）
 *     文档内容是不可信输入，可能诱导模型伪造写入提议。当前唯一的防线就是
 *     「人必须确认，且界面显示真实路径与内容」。因此：
 *       - 绝不要把确认做成默认勾选或"记住我的选择"
 *       - 覆盖操作必须在界面上做成明显不同的样子
 *       - 将来若引入自动批准规则，等于拆掉这条防线，必须重新评估
 * ============================================================ */

'use strict'

const fs = require('node:fs')

const MAX_WRITE_BYTES = 512 * 1024
const MAX_UNDO = 20
const PROPOSAL_TTL_MS = 10 * 60 * 1000
const MAX_PROPOSALS = 20
const MAX_LOG = 200

/** 提议用的标记。JSON 承载内容，避免与正文里的反引号 / 围栏冲突。 */
const OPEN_TAG = '<fenghou-write>'
const CLOSE_TAG = '</fenghou-write>'

function byteLength(s) {
  return Buffer.byteLength(String(s), 'utf8')
}

/**
 * 从模型输出里抽出写入提议，并返回「去掉提议块」的干净正文。
 *
 * 未闭合的标记原样保留：宁可让用户看到一段奇怪的文本，也不要吞掉内容。
 */
function extractProposals(text) {
  const src = String(text == null ? '' : text)
  const proposals = []
  const errors = []
  let clean = ''
  let i = 0

  for (;;) {
    const start = src.indexOf(OPEN_TAG, i)
    if (start < 0) {
      clean += src.slice(i)
      break
    }
    clean += src.slice(i, start)

    const end = src.indexOf(CLOSE_TAG, start + OPEN_TAG.length)
    if (end < 0) {
      clean += src.slice(start)
      break
    }

    const body = src.slice(start + OPEN_TAG.length, end).trim()
    try {
      const obj = JSON.parse(body)
      if (obj && typeof obj.path === 'string' && typeof obj.content === 'string') {
        proposals.push({ path: obj.path, content: obj.content })
      } else {
        errors.push('写入提议缺少 path 或 content 字段')
      }
    } catch (e) {
      errors.push('写入提议不是合法 JSON：' + ((e && e.message) || e))
    }

    i = end + CLOSE_TAG.length
  }

  return { clean: clean.trim(), proposals, errors }
}

let seq = 0
const nextId = () => 'w' + Date.now().toString(36) + '-' + (++seq)

class ControlledWriter {
  /**
   * @param {object} opts
   * @param {Function} opts.resolveInWorkspace  相对路径 → 绝对路径；越界时抛错（复用已有校验）
   * @param {Function} opts.isSensitive         判断是否密钥类文件
   * @param {Function} [opts.log]
   */
  constructor(opts) {
    this.resolveInWorkspace = opts.resolveInWorkspace
    this.isSensitive = opts.isSensitive
    this.log = opts.log || (() => {})

    this.enabled = false
    this.proposalTtlMs = opts.proposalTtlMs || PROPOSAL_TTL_MS
    this.pendingMap = new Map()
    this.undoStack = []
    this.entries = []
  }

  setEnabled(on) {
    this.enabled = Boolean(on)
    // 关闭时丢弃全部待确认提议：能力关掉之后不该还留着一堆待落盘的写入
    if (!this.enabled) this.pendingMap.clear()
    return this.enabled
  }

  /**
   * 清空所有与当前授权主体绑定的内存状态。
   *
   * setEnabled(false) 只表示暂时关掉能力，仍允许用户在同一授权会话中撤销；
   * reset() 用于账户切换、登出或目录授权被撤销，此时绝不能保留旧账户的
   * 待确认项、撤销记录或审计内容。
   */
  reset() {
    this.enabled = false
    this.pendingMap.clear()
    this.undoStack = []
    this.entries = []
  }

  /** 清理过期提议 */
  sweep() {
    const now = Date.now()
    for (const entry of Array.from(this.pendingMap.entries())) {
      if (entry[1].expiresAt <= now) {
        this.pendingMap.delete(entry[0])
        this.pushLog({
          action: 'expire',
          rel: entry[1].rel,
          bytes: entry[1].bytes,
          result: 'expired',
        })
      }
    }
  }

  pushLog(e) {
    this.entries.push(Object.assign({ at: Date.now(), id: nextId() }, e))
    if (this.entries.length > MAX_LOG) {
      this.entries.splice(0, this.entries.length - MAX_LOG)
    }
  }

  /**
   * 解析模型输出，登记待确认提议。
   * 校验不通过的提议会被丢弃并记入 errors —— 校验在「提议阶段」就做，
   * 而不是等到确认时，这样用户在界面上看到的都是真正可执行的。
   */
  propose(rawText, source) {
    const parsed = extractProposals(rawText)
    const accepted = []
    const errors = parsed.errors.slice()

    for (const p of parsed.proposals) {
      if (!this.enabled) {
        errors.push('写入能力未开启，提议已忽略：' + p.path)
        continue
      }
      if (this.pendingMap.size >= MAX_PROPOSALS) {
        errors.push('待确认提议过多，已忽略：' + p.path)
        continue
      }

      let abs
      try {
        abs = this.resolveInWorkspace(p.path)
      } catch (e) {
        errors.push('目标越界或非法，已拒绝：' + p.path + '（' + ((e && e.message) || e) + '）')
        continue
      }

      if (this.isSensitive(abs)) {
        errors.push('目标是密钥类文件，已拒绝写入：' + p.path)
        continue
      }

      const bytes = byteLength(p.content)
      if (bytes > MAX_WRITE_BYTES) {
        errors.push(
          '内容过大（' +
            (bytes / 1024).toFixed(1) +
            ' KB，上限 ' +
            MAX_WRITE_BYTES / 1024 +
            ' KB），已拒绝：' +
            p.path,
        )
        continue
      }

      let overwrite = false
      try {
        overwrite = fs.statSync(abs).isFile()
      } catch {
        overwrite = false
      }

      const rel = p.path.replace(/\\/g, '/')
      const item = {
        id: nextId(),
        rel,
        abs,
        content: p.content,
        bytes,
        overwrite,
        source: source || 'model',
        createdAt: Date.now(),
        expiresAt: Date.now() + this.proposalTtlMs,
      }
      this.pendingMap.set(item.id, item)
      accepted.push(item)
      this.pushLog({ action: 'propose', rel, bytes, overwrite, result: 'pending' })
    }

    return { clean: parsed.clean, accepted, errors }
  }

  pending() {
    this.sweep()
    const out = []
    for (const item of this.pendingMap.values()) {
      out.push({
        id: item.id,
        rel: item.rel,
        bytes: item.bytes,
        overwrite: item.overwrite,
        source: item.source,
        createdAt: item.createdAt,
        expiresAt: item.expiresAt,
        preview: item.content.length > 800 ? item.content.slice(0, 800) + '…' : item.content,
      })
    }
    return out.sort((a, b) => a.createdAt - b.createdAt)
  }

  /** 确认并落盘 */
  async confirm(id) {
    this.sweep()
    const item = this.pendingMap.get(id)
    if (!item) return { ok: false, message: '该提议不存在或已过期' }

    // 再次校验：目录授权可能在进行中被撤销、文件也可能刚好被创建
    let abs
    try {
      abs = this.resolveInWorkspace(item.rel)
    } catch (e) {
      this.pendingMap.delete(id)
      this.pushLog({ action: 'write', rel: item.rel, bytes: item.bytes, result: 'blocked' })
      return { ok: false, message: '目录授权已变更，写入被拒绝：' + ((e && e.message) || e) }
    }
    if (this.isSensitive(abs)) {
      this.pendingMap.delete(id)
      this.pushLog({ action: 'write', rel: item.rel, bytes: item.bytes, result: 'blocked' })
      return { ok: false, message: '目标是密钥类文件，拒绝写入' }
    }

    // 记住原状以便撤销
    let original = null
    let existed = false
    try {
      const st = await fs.promises.stat(abs)
      if (st.isFile()) {
        existed = true
        original = await fs.promises.readFile(abs)
      }
    } catch {
      existed = false
    }

    try {
      await fs.promises.mkdir(require('node:path').dirname(abs), { recursive: true })
      await fs.promises.writeFile(abs, item.content, 'utf8')
    } catch (e) {
      this.pushLog({ action: 'write', rel: item.rel, bytes: item.bytes, result: 'failed', error: e.message })
      return { ok: false, message: '写入失败：' + e.message }
    }

    this.pendingMap.delete(id)

    this.undoStack.push({
      id: nextId(),
      rel: item.rel,
      abs,
      existed,
      original,
      bytes: item.bytes,
      at: Date.now(),
    })
    if (this.undoStack.length > MAX_UNDO) this.undoStack.splice(0, this.undoStack.length - MAX_UNDO)

    this.pushLog({
      action: 'write',
      rel: item.rel,
      bytes: item.bytes,
      overwrite: existed,
      result: 'done',
    })
    return { ok: true, rel: item.rel, bytes: item.bytes, overwrote: existed }
  }

  discard(id) {
    const item = this.pendingMap.get(id)
    if (!item) return { ok: false, message: '该提议不存在' }
    this.pendingMap.delete(id)
    this.pushLog({ action: 'discard', rel: item.rel, bytes: item.bytes, result: 'discarded' })
    return { ok: true }
  }

  discardAll() {
    const n = this.pendingMap.size
    this.pendingMap.clear()
    return { ok: true, count: n }
  }

  /** 撤销最近一次写入；传 id 则撤销指定那条 */
  async undo(id) {
    while (this.undoStack.length > 0) {
      const rec = id ? this.undoStack.find((r) => r.id === id) : this.undoStack[this.undoStack.length - 1]
      if (!rec) return { ok: false, message: '没有可撤销的记录' }

      try {
        if (rec.existed) {
          await fs.promises.writeFile(rec.abs, rec.original)
          this.undoStack = this.undoStack.filter((r) => r.id !== rec.id)
          this.pushLog({ action: 'undo', rel: rec.rel, result: 'restored' })
          return { ok: true, rel: rec.rel, restored: true }
        }
        await fs.promises.unlink(rec.abs)
        this.undoStack = this.undoStack.filter((r) => r.id !== rec.id)
        this.pushLog({ action: 'undo', rel: rec.rel, result: 'removed' })
        return { ok: true, rel: rec.rel, restored: false }
      } catch (e) {
        // 恢复失败时保留该记录，让用户还能再试；但必须把失败原因说清楚
        this.pushLog({ action: 'undo', rel: rec.rel, result: 'failed', error: e.message })
        return { ok: false, message: '撤销失败：' + e.message + '（记录已保留，可重试）' }
      }
    }
    return { ok: false, message: '没有可撤销的记录' }
  }

  snapshot() {
    this.sweep()
    return {
      enabled: this.enabled,
      maxBytes: MAX_WRITE_BYTES,
      proposalTtlMs: PROPOSAL_TTL_MS,
      pending: this.pending(),
      canUndo: this.undoStack.length,
      log: this.entries.slice(-50).reverse(),
    }
  }
}

module.exports = {
  ControlledWriter,
  extractProposals,
  OPEN_TAG,
  CLOSE_TAG,
  limits: { MAX_WRITE_BYTES, MAX_UNDO, PROPOSAL_TTL_MS, MAX_PROPOSALS, MAX_LOG },
}
