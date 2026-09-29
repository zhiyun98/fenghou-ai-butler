'use strict'

/* ============================================================
 * 本机交互式审批门（v0.5.x 工具调用框架的治理层）
 *
 * 平台任务已有服务端 ActionApproval。本机对话不能依赖它：
 *   - 「离线优先」是产品前提，断网时工具调用不该整条不可用；
 *   - 「本机工具操作本机文件」这件事本来就不需要上行到服务端。
 * 所以这里是一套对等的本地实现 —— 只放纯逻辑，不依赖 electron，便于单测。
 *
 * 三条不可退让的约束：
 *   1. **指纹绑定参数**：批准的是「这一次、这些参数」，不是「这个工具」。
 *      否则模型只要在批准之后换掉参数，就能借旧批准做另一件事。
 *   2. **一次性**：消费过即作废，同样的动作再来一次必须重新批准。
 *   3. **会过期**：用户离开一会儿再回来，之前的批准不该还生效。
 *
 * 刻意**不做**「本次会话内始终允许该工具」：那等于把上面第 1 条作废，
 * 模型随后可以对任意路径写入。需要减少打扰，应该去收敛工具粒度，而不是放宽审批。
 * ============================================================ */

/** 全部可调参数（唯一来源）。环境变量覆盖见 ENV_MAP。 */
const DEFAULTS = {
  /** 单条审批的有效期：用户看到弹窗后过了这么久还没点，就作废 */
  ttlMs: 5 * 60 * 1000,
  /** 同时挂起等待的审批上限：一次回复里不该堆一长串待批动作 */
  maxPending: 8,
}

const ENV_MAP = {
  FENGHOU_APPROVAL_TTL_MS: 'ttlMs',
  FENGHOU_APPROVAL_MAX_PENDING: 'maxPending',
}

function positiveInt(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null
}

/** 读取可调参数：默认值 + 环境变量覆盖。非法值忽略并回落，不抛错。 */
function readConfig(env = {}) {
  const config = { ...DEFAULTS }
  for (const [key, field] of Object.entries(ENV_MAP)) {
    const n = positiveInt(env[key])
    if (n !== null) config[field] = n
  }
  return config
}

function approvalError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

/**
 * 审批门。
 *
 * `request` 只登记；真正的放行发生在 `consume` —— 那里会重新校验状态、有效期与指纹，
 * 所以「批准之后模型改了参数」这种情况会在消费时被挡住，而不是在审批时被放过。
 */
function createApprovalGate(options = {}) {
  const config = { ...readConfig(options.env || {}), ...options }
  const ttlMs = Math.max(1000, Number(config.ttlMs) || DEFAULTS.ttlMs)
  const maxPending = Math.max(1, Number(config.maxPending) || DEFAULTS.maxPending)
  const records = new Map()
  let sequence = 0

  /**
   * 可选的留痕钩子（`approval-audit.cjs` 用）。
   *
   * 本门是**纯内存**的 —— 进程一关，批准过什么就无从查证了。留痕是补上这个洞。
   *
   * 🔴 两条硬约束：
   *   1. **可选**：不传就是不开，现有调用方行为完全不变。
   *   2. **任何异常一律吞掉**：留痕是**旁挂**，绝不能成为审批的阻塞点或失败原因。
   *      审计写不进去，审批该怎么判还怎么判。
   */
  const onEvent = typeof config.onEvent === 'function' ? config.onEvent : null
  function emit(kind, record, extra) {
    if (!onEvent) return
    try {
      onEvent({
        ...(extra || {}),
        kind,
        id: record.id,
        tool: record.tool,
        risk: record.risk,
        fingerprint: record.fingerprint,
        status: record.status,
        note: extra && extra.note !== undefined ? extra.note : record.note,
        ts: (extra && extra.ts) || Date.now(),
      })
    } catch {
      /* 留痕失败不影响审批 */
    }
  }

  const isExpired = (record, at) => record.expiresAt > 0 && at >= record.expiresAt

  /** 把已过期的待批项落定为 EXPIRED —— 状态要显式，别让它一直挂着像还在等。 */
  function sweep(at = Date.now()) {
    for (const record of records.values()) {
      if (record.status === 'PENDING' && isExpired(record, at)) record.status = 'EXPIRED'
    }
  }

  function get(id) {
    const record = records.get(String(id))
    if (!record) throw approvalError('APPROVAL_NOT_FOUND', '审批记录不存在或已被清理')
    return record
  }

  return {
    /** 登记一条待批动作。返回给界面的最小信息集，不含内部状态。 */
    request({ tool, args, risk, fingerprint, reason, at = Date.now() }) {
      sweep(at)
      let waiting = 0
      for (const record of records.values()) if (record.status === 'PENDING') waiting += 1
      if (waiting >= maxPending) {
        throw approvalError('APPROVAL_LIMIT', `待审批动作过多（上限 ${maxPending}），请先处理已有请求`)
      }
      sequence += 1
      const record = {
        id: `ap-${sequence}-${Math.random().toString(36).slice(2, 8)}`,
        tool: String(tool),
        risk: String(risk || 'MEDIUM'),
        fingerprint: String(fingerprint),
        reason: String(reason || ''),
        // 只留参数摘要用于界面展示；完整参数由调用方在内存中持有，不在这里再存一份
        argsPreview: previewArgs(args),
        status: 'PENDING',
        note: '',
        createdAt: at,
        expiresAt: at + ttlMs,
        decidedAt: 0,
        consumedAt: 0,
      }
      records.set(record.id, record)
      emit('REQUEST', record, { ts: at, note: record.reason })
      return { ...record }
    },

    /** 用户做出决定。只允许从 PENDING 出发，避免「先拒后批」这类竞态把结果翻回来。 */
    decide(id, decision, note = '', at = Date.now()) {
      const record = get(id)
      if (record.status === 'PENDING' && isExpired(record, at)) record.status = 'EXPIRED'
      if (record.status !== 'PENDING') {
        throw approvalError('APPROVAL_ALREADY_DECIDED', `该审批已处于 ${record.status} 状态，无法再次决定`)
      }
      const normalized = String(decision || '').toUpperCase()
      if (normalized !== 'APPROVE' && normalized !== 'REJECT') {
        throw approvalError('APPROVAL_DECISION_INVALID', '审批决定只能是 APPROVE 或 REJECT')
      }
      record.status = normalized === 'APPROVE' ? 'APPROVED' : 'REJECTED'
      record.note = String(note || '')
      record.decidedAt = at
      emit('DECIDE', record, { ts: at })
      return { ...record }
    },

    /**
     * 消费一次批准 —— 这是唯一的放行点。
     *
     * 重新校验指纹是刻意的：从「用户点了批准」到「真正执行」之间隔着一次 IPC 往返，
     * 参数必须在这个时刻再对一遍，而不是信任登记时的判断。
     */
    consume(id, { tool, fingerprint, at = Date.now() } = {}) {
      const record = get(id)
      if (record.status === 'APPROVED' && isExpired(record, at)) {
        record.status = 'EXPIRED'
        // 过期也是要留痕的：用户批准了但没在有效期内执行，这件事事后要能查到
        emit('EXPIRE', record, { ts: at, note: '超过有效期未执行' })
      }
      if (record.status === 'REJECTED') throw approvalError('APPROVAL_REJECTED', '用户已拒绝该动作')
      if (record.status === 'EXPIRED') throw approvalError('APPROVAL_EXPIRED', '该审批已过期，请重新发起')
      if (record.status === 'CONSUMED') throw approvalError('APPROVAL_ALREADY_CONSUMED', '该审批已被消费，不能重复使用')
      if (record.status !== 'APPROVED') throw approvalError('APPROVAL_NOT_APPROVED', '该动作尚未获得批准')
      if (tool !== undefined && String(tool) !== record.tool) {
        throw approvalError('APPROVAL_TOOL_MISMATCH', '审批对应的工具与当前动作不一致')
      }
      if (fingerprint !== undefined && String(fingerprint) !== record.fingerprint) {
        throw approvalError('APPROVAL_FINGERPRINT_MISMATCH', '审批对应的参数与当前动作不一致，请重新批准')
      }
      record.status = 'CONSUMED'
      record.consumedAt = at
      emit('CONSUME', record, { ts: at })
      return { ...record }
    },

    /** 撤销一条还在等待的审批（例如整轮对话被中止）。 */
    cancel(id, at = Date.now()) {
      const record = get(id)
      if (record.status !== 'PENDING') return { ...record }
      record.status = 'EXPIRED'
      record.note = '已取消'
      record.decidedAt = at
      emit('CANCEL', record, { ts: at })
      return { ...record }
    },

    /** 撤销全部还在等待的审批，返回被撤销的条数。 */
    cancelAllPending(at = Date.now()) {
      let cancelled = 0
      for (const id of records.keys()) {
        const record = records.get(id)
        if (record.status !== 'PENDING') continue
        record.status = 'EXPIRED'
        record.note = '已取消'
        record.decidedAt = at
        emit('CANCEL', record, { ts: at })
        cancelled += 1
      }
      return cancelled
    },

    /** 保留最近的若干条，避免长时间运行后无限增长。 */
    prune(keep = 50) {
      if (records.size <= keep) return 0
      const ordered = [...records.values()].sort((a, b) => a.createdAt - b.createdAt)
      let removed = 0
      for (const record of ordered) {
        if (records.size <= keep) break
        if (record.status === 'PENDING') continue
        records.delete(record.id)
        removed += 1
      }
      return removed
    },

    /** 给界面/自检的快照。 */
    snapshot(at = Date.now()) {
      sweep(at)
      return [...records.values()].map((record) => ({ ...record }))
    },

    list(status, at = Date.now()) {
      return this.snapshot(at).filter((record) => (status ? record.status === status : true))
    },

    get size() {
      return records.size
    },
  }
}

/** 只给界面看的参数摘要：截断长值，避免把整篇文档塞进弹窗。 */
function previewArgs(args, maxLength = 160) {
  if (args === undefined || args === null) return ''
  let text
  try {
    text = JSON.stringify(args)
  } catch {
    text = String(args)
  }
  const value = String(text)
  return value.length > maxLength ? value.slice(0, maxLength) + '…' : value
}

module.exports = { DEFAULTS, ENV_MAP, readConfig, createApprovalGate, previewArgs }
