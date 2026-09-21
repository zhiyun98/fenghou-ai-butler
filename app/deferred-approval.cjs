'use strict'

/* ============================================================
 * 延期审批队列（一人公司 · 阶段 B1）
 *
 * 为什么它不是 local-approval.cjs 的副本：
 *   对话内的审批门是「阻塞 + 5 分钟 TTL + 纯内存」—— 它假设有一个人正在屏幕前等着点。
 *   但异步后台作业（定时任务 / 委托）恰好相反：发出去的时候老板不在，
 *   可能隔几个小时甚至隔天才回来看收件箱。那 5 分钟的 TTL 会让每一条都过期，
 *   等于「后台作业永远拿不到工具权限」。
 *
 *   所以这里补一层**持久化**的延期审批：作业跑到工具调用处挂起，把这次调用
 *   连同它的参数指纹存进磁盘；老板哪天回来都能批，批准一次只放行这一个指纹。
 *
 * 🔴 与对话内审批门的关系：不是替代，也不是放宽。
 *   三条性质一条不少地搬过来，只是把「等多久」和「在哪批」换掉：
 *     1. 指纹绑定参数 —— 批的是「这一次、这些参数」，模型改了参数就批不上；
 *     2. 一次性 —— 消费过即作废，同样动作再来一次必须重新批；
 *     3. 会过期 —— TTL 默认 48 小时（不是「永久」），超时显式落为 EXPIRED。
 *   ⚠️ 刻意不做「批准这个工具以后都能用」：那等于把第 1 条作废。
 *
 * store 不依赖任何 Electron API，可被 Node 测试直接 require。
 * ============================================================ */

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { previewArgs } = require('./local-approval.cjs')

const DEFAULT_TTL_MS = 48 * 60 * 60 * 1000
/** 同时挂起的待批上限：一个跑飞的作业不该把收件箱刷爆 */
const DEFAULT_MAX_PENDING = 50
/** 落盘保留的最大条数（含已处置的），防止长期运行后无限增长 */
const DEFAULT_MAX_RECORDS = 200
const SESSION_NOTE_MAX = 200

const PENDING = 'PENDING'
const APPROVED = 'APPROVED'
const REJECTED = 'REJECTED'
const EXPIRED = 'EXPIRED'
const CONSUMED = 'CONSUMED'

const OPEN_STATUSES = [PENDING, APPROVED]

let seq = 0
const nextId = () => 'da' + Date.now().toString(36) + '-' + (++seq)

function deferredError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

/** 稳定序列化：对象键排序，避免「参数一样但顺序不同」算出两个指纹把审批绕过 */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  const keys = Object.keys(value).sort()
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}'
}

/**
 * 参数指纹：工具名 + 规范化后的入参。
 * 这是「批的是这一次」的技术依据 —— 同一个工具换个路径就是另一个指纹。
 */
function fingerprintOf(tool, args) {
  return crypto
    .createHash('sha256')
    .update(stableStringify({ tool: String(tool), args: args === undefined ? null : args }))
    .digest('hex')
    .slice(0, 16)
}

class DeferredApprovalStore {
  /**
   * @param {{getPath: Function, log?: Function, ttlMs?: number, maxPending?: number}} opts
   *   getPath 在调用时才取值（依赖当前登录用户目录）。
   */
  constructor(opts) {
    this.getPath = opts.getPath
    this.log = opts.log || (() => {})
    this.ttlMs = Math.max(1000, Number(opts.ttlMs) || DEFAULT_TTL_MS)
    this.maxPending = Math.max(1, Number(opts.maxPending) || DEFAULT_MAX_PENDING)
    this.maxRecords = Math.max(10, Number(opts.maxRecords) || DEFAULT_MAX_RECORDS)
    this.items = []
    this._loaded = false
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.getPath(), 'utf8'))
      this.items = Array.isArray(raw) ? raw.map((r) => this._normalize(r)) : []
    } catch {
      this.items = []
    }
    this._loaded = true
    return this.items
  }

  clear() {
    this.items = []
    this._loaded = false
  }

  save() {
    try {
      const p = this.getPath()
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, JSON.stringify(this.items, null, 2), 'utf8')
    } catch (e) {
      this.log('保存延期审批失败：' + ((e && e.message) || e))
    }
  }

  _normalize(r) {
    const src = r && typeof r === 'object' ? r : {}
    const status = [PENDING, APPROVED, REJECTED, EXPIRED, CONSUMED].includes(src.status) ? src.status : PENDING
    return {
      id: String(src.id || nextId()),
      jobId: src.jobId ? String(src.jobId) : null,
      round: Number.isFinite(Number(src.round)) ? Number(src.round) : 0,
      tool: String(src.tool || ''),
      fingerprint: String(src.fingerprint || ''),
      risk: String(src.risk || 'HIGH'),
      reason: String(src.reason || '').slice(0, 500),
      argsPreview: String(src.argsPreview || '').slice(0, 400),
      status,
      note: String(src.note || '').slice(0, SESSION_NOTE_MAX),
      createdAt: typeof src.createdAt === 'number' ? src.createdAt : Date.now(),
      expiresAt: typeof src.expiresAt === 'number' ? src.expiresAt : Date.now() + this.ttlMs,
      decidedAt: typeof src.decidedAt === 'number' ? src.decidedAt : null,
    }
  }

  _isExpired(item, at) {
    return OPEN_STATUSES.includes(item.status) && at >= item.expiresAt
  }

  /** 把超时的 PENDING / 已批未消费的落定为 EXPIRED —— 状态要显式，别让它挂着像还在等 */
  sweep(at = Date.now()) {
    let changed = 0
    for (const item of this.items) {
      if (this._isExpired(item, at)) {
        item.status = EXPIRED
        item.decidedAt = at
        changed += 1
      }
    }
    if (changed) this.save()
    return changed
  }

  /** 作业跑到工具调用处时登记一条待批。返回给界面的最小信息集。 */
  enqueue(input, at = Date.now()) {
    const src = input && typeof input === 'object' ? input : {}
    const tool = String(src.tool || '').trim()
    if (!tool) throw deferredError('DEFERRED_TOOL_REQUIRED', '待批动作必须指定工具名')
    this.sweep(at)

    // 同一指纹已经在等待了，不重复登记 —— 否则界面上会堆两条一模一样的请求
    const fingerprint = String(src.fingerprint || fingerprintOf(tool, src.args))
    const duplicate = this.items.find((i) => i.fingerprint === fingerprint && OPEN_STATUSES.includes(i.status))
    if (duplicate) return { ...duplicate, duplicated: true }

    let waiting = 0
    for (const item of this.items) if (item.status === PENDING) waiting += 1
    if (waiting >= this.maxPending) {
      throw deferredError('DEFERRED_LIMIT', `待批动作过多（上限 ${this.maxPending}），请先处理已有请求`)
    }

    const item = this._normalize({
      ...src,
      id: src.id || nextId(),
      tool,
      fingerprint,
      argsPreview: src.argsPreview !== undefined ? src.argsPreview : previewArgs(src.args, 300),
      status: PENDING,
      createdAt: at,
      expiresAt: at + this.ttlMs,
      decidedAt: null,
    })
    this.items.unshift(item)
    this._trim()
    this.save()
    return { ...item }
  }

  _trim() {
    if (this.items.length <= this.maxRecords) return
    // 先丢已终结的（已消费 / 已拒 / 已过期），挂起中的一条都不删
    const kept = []
    const terminal = []
    for (const item of this.items) (OPEN_STATUSES.includes(item.status) ? kept : terminal).push(item)
    const need = this.items.length - this.maxRecords
    terminal.sort((a, b) => (b.decidedAt || b.createdAt) - (a.decidedAt || a.createdAt))
    terminal.splice(0, need)
    this.items = kept.concat(terminal)
  }

  list(status) {
    return this.items.map((i) => ({ ...i })).filter((i) => (status ? i.status === status : true))
  }

  pending(at = Date.now()) {
    this.sweep(at)
    return this.list(PENDING)
  }

  pendingCount(at = Date.now()) {
    return this.pending(at).length
  }

  get(id) {
    return this.items.find((i) => i.id === String(id)) || null
  }

  forJob(jobId) {
    return this.items.filter((i) => i.jobId === String(jobId)).map((i) => ({ ...i }))
  }

  /**
   * 老板做出决定。批量处置走这里（收件箱「批准 / 驳回」）。
   * 只允许从 PENDING 出发 —— 避免「先拒后批」这类竞态把结果翻回来。
   */
  decide(ids, decision, note = '', at = Date.now()) {
    const set = new Set((Array.isArray(ids) ? ids : [ids]).map(String))
    if (!set.size) return 0
    const normalized = String(decision || '').toUpperCase()
    if (normalized !== 'APPROVE' && normalized !== 'REJECT') {
      throw deferredError('DEFERRED_DECISION_INVALID', '决定只能是 APPROVE 或 REJECT')
    }
    let n = 0
    for (const item of this.items) {
      if (!set.has(item.id)) continue
      if (item.status === PENDING && this._isExpired(item, at)) {
        item.status = EXPIRED
        item.decidedAt = at
        continue
      }
      if (item.status !== PENDING) continue
      item.status = normalized === 'APPROVE' ? APPROVED : REJECTED
      item.note = String(note || '')
      item.decidedAt = at
      n += 1
    }
    if (n) this.save()
    return n
  }

  /**
   * 消费一次批准 —— 这是唯一的放行点，作业恢复执行时调用。
   * 指纹在这里再对一遍：从「老板点了批准」到「真正执行」之间隔着落盘与重启，
   * 参数必须在这个时刻重新校验，而不是信任登记时的判断。
   */
  consume(id, { tool, fingerprint, at = Date.now() } = {}) {
    const item = this.get(id)
    if (!item) throw deferredError('DEFERRED_NOT_FOUND', '审批记录不存在或已被清理')
    if (item.status === OPEN_STATUSES[1] && this._isExpired(item, at)) item.status = EXPIRED
    if (item.status === REJECTED) throw deferredError('DEFERRED_REJECTED', '老板已拒绝该动作')
    if (item.status === EXPIRED) throw deferredError('DEFERRED_EXPIRED', '该审批已过期，请重新发起')
    if (item.status === CONSUMED) throw deferredError('DEFERRED_ALREADY_CONSUMED', '该审批已被消费，不能重复使用')
    if (item.status !== APPROVED) throw deferredError('DEFERRED_NOT_APPROVED', '该动作尚未获得批准')
    if (tool !== undefined && String(tool) !== item.tool) {
      throw deferredError('DEFERRED_TOOL_MISMATCH', '审批对应的工具与当前动作不一致')
    }
    if (fingerprint !== undefined && String(fingerprint) !== item.fingerprint) {
      throw deferredError('DEFERRED_FINGERPRINT_MISMATCH', '审批对应的参数与当前动作不一致，请重新批准')
    }
    item.status = CONSUMED
    item.decidedAt = at
    this.save()
    return { ...item }
  }

  /** 作业被中止 / 删除时，把它名下还在等待的请求全部作废 */
  cancelPendingForJob(jobId, note = '作业已中止', at = Date.now()) {
    let n = 0
    for (const item of this.items) {
      if (item.jobId !== String(jobId) || item.status !== PENDING) continue
      item.status = EXPIRED
      item.note = String(note).slice(0, SESSION_NOTE_MAX)
      item.decidedAt = at
      n += 1
    }
    if (n) this.save()
    return n
  }
}

module.exports = {
  DeferredApprovalStore,
  fingerprintOf,
  stableStringify,
  DEFAULT_TTL_MS,
  DEFAULT_MAX_PENDING,
  PENDING,
  APPROVED,
  REJECTED,
  EXPIRED,
  CONSUMED,
  OPEN_STATUSES,
}
