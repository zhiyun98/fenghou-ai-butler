'use strict'

/* ============================================================
 * 本地审批留痕（append-only JSONL）
 *
 * 为什么要有它：
 *   本地模式的审批门（`local-approval.cjs`）是**纯内存**的 —— 一个 `Map`，
 *   进程一关就没了。平台模式下的审批与审计在服务端（DB + consumption 表），
 *   但本地模式什么都不留：用户批准过什么、拒绝过什么、有没有被执行过，
 *   事后**无从查证**。
 *
 *   这不是「少了个功能」，是**治理层有个洞**：审批门的全部价值在于「事后能追溯谁
 *   放行了什么」。没有留痕，审批就退化成一次弹窗确认。
 *
 * 🔴 定位必须说清：**这是「仅本机留痕」，不是平台审计。**
 *   - 它**不上传**服务端，服务端也不认它；
 *   - 它**不具备**平台审计的权威性与防篡改能力（本机文件，账户自己就能改）；
 *   - 所以界面上必须写明它是「本机留痕」，**不许假装与服务端等价**。
 *
 * 留痕内容刻意**只记元数据，不记完整参数**：
 *   工具名 / 风险 / **指纹** / 时间 / 决定 / 结果。指纹本来就绑定了参数，
 *   能追溯「批准的是不是这一次的这些参数」，不需要再把参数原文抄一份进来 ——
 *   参数里可能有用户本地文件的完整内容，抄一份等于制造第二处泄漏点。
 *
 * 🔴 永不抛错：审计是**旁挂**，绝不能成为审批门的阻塞点。
 *   写盘失败（磁盘满 / 只读 / 未登录没有目录）一律静默降级，审批照常进行。
 *
 * 纯函数部分（`normalizeEvent` / `toLine` / `parseLine`）不依赖 fs，可单测。
 * ============================================================ */

const fs = require('node:fs')
const path = require('node:path')

/** 单条留痕的字段长度上限。留痕是给人查的，不是用来存内容的。 */
const MAX_FIELD_CHARS = 200
/** 单个文件超过它就轮转。留痕不能无限增长把用户磁盘撑满。 */
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024
/** 只保留一份旧档 —— 这是「能查最近」与「不占空间」之间的取舍，界面要如实说明。 */
const KEEP_ROTATED = 1
/** tail 一次最多读多少条（界面展示用，不需要全量） */
const DEFAULT_TAIL = 50

/** 合法的事件类型。写死白名单：未知的 kind 不落盘，避免调用方误传把噪音写进去。 */
const KINDS = ['REQUEST', 'DECIDE', 'CONSUME', 'CANCEL', 'EXPIRE']

function clipText(value, max = MAX_FIELD_CHARS) {
  const s = value === undefined || value === null ? '' : String(value)
  const t = s.replace(/[\r\n\t]+/g, ' ').trim()
  return t.length > max ? t.slice(0, max) + '…' : t
}

function positiveInt(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

/**
 * 归一化一条留痕事件。
 *
 * 只放行白名单字段 —— 调用方多传的一律丢弃。
 * 返回 `null` 表示「这条不值得记」，调用方应直接跳过（不是报错）。
 */
function normalizeEvent(event, at = Date.now()) {
  if (!event || typeof event !== 'object') return null
  const kind = String(event.kind || '').toUpperCase()
  if (!KINDS.includes(kind)) return null

  const ts = Number.isFinite(Number(event.ts)) ? Number(event.ts) : at
  return {
    ts,
    at: new Date(ts).toISOString(),
    kind,
    id: clipText(event.id, 64),
    tool: clipText(event.tool, 80),
    risk: clipText(event.risk, 24),
    fingerprint: clipText(event.fingerprint, 128),
    status: clipText(event.status, 24),
    note: clipText(event.note),
  }
}

/** 事件 → JSONL 一行。JSON.stringify 天然转义换行，不会破坏行结构。 */
function toLine(event) {
  return JSON.stringify(event)
}

/** JSONL 一行 → 事件。脏行返回 null（降级，不抛）。 */
function parseLine(line) {
  const raw = String(line || '').trim()
  if (!raw) return null
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  if (!KINDS.includes(String(parsed.kind || '').toUpperCase())) return null
  return parsed
}

/**
 * 创建留痕写入器。
 *
 * @param {object} opts
 * @param {() => string} opts.getPath 文件路径（**调用时才求值** —— 未登录时目录可能不存在）
 * @param {(msg: string) => void} [opts.log]
 * @param {number} [opts.maxBytes]
 * @param {object} [opts.fs] 注入用（单测传内存实现）
 */
function createAuditSink(opts = {}) {
  const getPath = typeof opts.getPath === 'function' ? opts.getPath : () => ''
  const log = typeof opts.log === 'function' ? opts.log : () => {}
  const io = opts.fs || fs
  const maxBytes = positiveInt(opts.maxBytes, DEFAULT_MAX_BYTES)

  function currentPath() {
    try {
      return String(getPath() || '')
    } catch {
      return ''
    }
  }

  /** 轮转：只保留一份旧档。失败不影响写入（宁可文件偏大，也不能丢留痕）。 */
  function rotateIfNeeded(file) {
    try {
      const st = io.statSync(file)
      if (!st || st.size < maxBytes) return
      // 先删掉最老的，再逐级改名
      const oldest = file + '.' + KEEP_ROTATED
      if (io.existsSync(oldest)) io.unlinkSync(oldest)
      for (let i = KEEP_ROTATED - 1; i >= 1; i--) {
        const from = i === 1 ? file : file + '.' + (i - 1)
        if (io.existsSync(from)) io.renameSync(from, file + '.' + i)
      }
      io.renameSync(file, file + '.1')
    } catch (err) {
      log('[audit] 轮转失败（继续写入当前文件）: ' + (err && err.message))
    }
  }

  return {
    /** 当前留痕文件路径（可能为空串 —— 未登录时）。 */
    path() {
      return currentPath()
    },

    /**
     * 追加一条。🔴 **任何时候都不抛错** —— 审计是旁挂，不能阻断审批。
     * @returns {boolean} 是否真的写进去了
     */
    append(event) {
      const normalized = normalizeEvent(event)
      if (!normalized) return false
      const file = currentPath()
      if (!file) return false
      try {
        const dir = path.dirname(file)
        if (dir && !io.existsSync(dir)) io.mkdirSync(dir, { recursive: true })
        if (io.existsSync(file)) rotateIfNeeded(file)
        io.appendFileSync(file, toLine(normalized) + '\n', 'utf8')
        return true
      } catch (err) {
        log('[audit] 写入失败（审批不受影响）: ' + (err && err.message))
        return false
      }
    },

    /**
     * 读最近 n 条（**只读**，不改文件）。
     * 脏行跳过；文件不存在返回空数组 —— 「还没有留痕」不等于「出错了」。
     */
    tail(n = DEFAULT_TAIL) {
      const file = currentPath()
      if (!file) return []
      const limit = positiveInt(n, DEFAULT_TAIL)
      let raw = ''
      try {
        if (!io.existsSync(file)) return []
        raw = io.readFileSync(file, 'utf8')
      } catch (err) {
        log('[audit] 读取失败: ' + (err && err.message))
        return []
      }
      const lines = raw.split('\n')
      const out = []
      // 文件是追加写的（旧 → 新），从尾往前取，取到的顺序天然就是「最新在前」
      for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
        const parsed = parseLine(lines[i])
        if (parsed) out.push(parsed)
      }
      return out
    },

    /** 总条数（含轮转档？不含 —— 只数当前档，界面要如实说是「当前档」）。 */
    count() {
      const file = currentPath()
      if (!file) return 0
      try {
        if (!io.existsSync(file)) return 0
        const raw = io.readFileSync(file, 'utf8')
        let n = 0
        for (const line of raw.split('\n')) if (parseLine(line)) n += 1
        return n
      } catch {
        return 0
      }
    },
  }
}

module.exports = {
  KINDS,
  DEFAULT_TAIL,
  DEFAULT_MAX_BYTES,
  MAX_FIELD_CHARS,
  clipText,
  normalizeEvent,
  toLine,
  parseLine,
  createAuditSink,
}
