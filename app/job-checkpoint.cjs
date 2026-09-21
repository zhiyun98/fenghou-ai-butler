'use strict'

/* ============================================================
 * 作业断点（checkpoint）—— 让异步作业能被挂起再恢复
 *
 * 为什么必须有它：
 *   延期审批把「等批准」从 5 分钟拉长到 48 小时。这段时间里进程可能重启、
 *   应用可能关掉，模型跑到一半的上下文如果只留在内存里，批准之后就没法接着跑，
 *   「异步 + 审批门」到头来还是只能停在 tool_calls 那一步。
 *
 *   所以每次走到工具调用处就把当前消息序列落盘。恢复时原样灌回去，
 *   模型看到的是一段连续的对话 —— 就好像它刚才真的问过、也真的拿到了结果。
 *
 * 存储内容刻意**只留恢复所必需的最小集**：消息序列 + 轮次 + 归属。
 * 工具的完整返回值不重复存一份（它已经在 messages 里了）。
 *
 * ⚠️ 断点里**不含任何放行信息** —— 「能不能执行」只由 deferred-approval 决定。
 *    这里只管「上下文还在不在」。两者职责分开，避免断点文件变成绕过审批的通道。
 *
 * store 不依赖任何 Electron API，可被 Node 测试直接 require。
 * ============================================================ */

const fs = require('fs')
const path = require('path')

const MAX_JOBS = 40
const MAX_MESSAGES = 60
const MAX_CONTENT = 20000
const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

const SUSPENDED = 'suspended'
const RUNNING = 'running'
const DONE = 'done'

let seq = 0
const nextJobId = () => 'j' + Date.now().toString(36) + '-' + (++seq)

/** 消息可能带很长的工具返回值，落盘前截断，避免把断点文件写成几十 MB */
function trimMessages(messages) {
  if (!Array.isArray(messages)) return []
  const out = messages.slice(-MAX_MESSAGES).map((m) => {
    const src = m && typeof m === 'object' ? m : {}
    const item = { role: String(src.role || 'user') }
    if (typeof src.content === 'string') item.content = src.content.slice(0, MAX_CONTENT)
    else if (src.content !== undefined && src.content !== null) item.content = src.content
    if (Array.isArray(src.tool_calls)) item.tool_calls = src.tool_calls
    if (src.tool_call_id) item.tool_call_id = String(src.tool_call_id)
    if (src.name) item.name = String(src.name)
    return item
  })
  return out
}

class JobCheckpointStore {
  /**
   * @param {{getPath: Function, log?: Function, maxJobs?: number, maxAgeMs?: number}} opts
   *   getPath 在调用时才取值（依赖当前登录用户目录）。
   */
  constructor(opts) {
    this.getPath = opts.getPath
    this.log = opts.log || (() => {})
    this.maxJobs = Math.max(1, Number(opts.maxJobs) || MAX_JOBS)
    this.maxAgeMs = Math.max(60_000, Number(opts.maxAgeMs) || DEFAULT_MAX_AGE_MS)
    this.jobs = []
    this._loaded = false
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.getPath(), 'utf8'))
      this.jobs = Array.isArray(raw) ? raw.map((c) => this._normalize(c)) : []
    } catch {
      this.jobs = []
    }
    this._loaded = true
    return this.jobs
  }

  clear() {
    this.jobs = []
    this._loaded = false
  }

  save() {
    try {
      const p = this.getPath()
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, JSON.stringify(this.jobs, null, 2), 'utf8')
    } catch (e) {
      this.log('保存作业断点失败：' + ((e && e.message) || e))
    }
  }

  _normalize(c) {
    const src = c && typeof c === 'object' ? c : {}
    return {
      jobId: String(src.jobId || nextJobId()),
      taskId: src.taskId ? String(src.taskId) : null,
      title: String(src.title || '未命名作业').slice(0, 120),
      status: [SUSPENDED, RUNNING, DONE].includes(src.status) ? src.status : SUSPENDED,
      round: Number.isFinite(Number(src.round)) ? Number(src.round) : 0,
      // 挂起原因：为什么停在这儿（等哪条审批）
      waitingFor: Array.isArray(src.waitingFor) ? src.waitingFor.map(String) : [],
      messages: trimMessages(src.messages),
      text: String(src.text || '').slice(0, MAX_CONTENT),
      createdAt: typeof src.createdAt === 'number' ? src.createdAt : Date.now(),
      updatedAt: typeof src.updatedAt === 'number' ? src.updatedAt : Date.now(),
    }
  }

  create(input) {
    const checkpoint = this._normalize({ ...input, createdAt: Date.now(), updatedAt: Date.now() })
    this.jobs = this.jobs.filter((c) => c.jobId !== checkpoint.jobId)
    this.jobs.unshift(checkpoint)
    this._trim()
    this.save()
    return { ...checkpoint }
  }

  upsert(input) {
    return this.create(input)
  }

  get(jobId) {
    const found = this.jobs.find((c) => c.jobId === String(jobId))
    return found ? { ...found } : null
  }

  patch(jobId, fields) {
    const checkpoint = this.jobs.find((c) => c.jobId === String(jobId))
    if (!checkpoint) return null
    Object.assign(checkpoint, this._normalize({ ...checkpoint, ...fields }))
    checkpoint.updatedAt = Date.now()
    this.save()
    return { ...checkpoint }
  }

  remove(jobId) {
    const before = this.jobs.length
    this.jobs = this.jobs.filter((c) => c.jobId !== String(jobId))
    const n = before - this.jobs.length
    if (n) this.save()
    return n
  }

  list(status) {
    const all = this.jobs.map((c) => ({ ...c }))
    return status ? all.filter((c) => c.status === status) : all
  }

  suspended() {
    return this.list(SUSPENDED)
  }

  _trim() {
    this.jobs.sort((a, b) => b.updatedAt - a.updatedAt)
    if (this.jobs.length <= this.maxJobs) return
    // 先丢已完结的和超龄的；仍在等待审批的断点一条都不丢 —— 丢了就等于白批准
    const now = Date.now()
    const keep = []
    const droppable = []
    for (const c of this.jobs) {
      (c.status === DONE || now - c.updatedAt > this.maxAgeMs ? droppable : keep).push(c)
    }
    for (const c of keep) {
      if (this.jobs.length <= this.maxJobs) break
      this.jobs.splice(this.jobs.indexOf(c), 1)
    }
    for (const c of droppable) {
      if (this.jobs.length <= this.maxJobs) break
      const i = this.jobs.indexOf(c)
      if (i >= 0) this.jobs.splice(i, 1)
    }
  }

  /**
   * 清理无用断点，返回被清理的条数。
   *   - DONE：作业跑完了，产物已经投进收件箱，断点再无保留价值 —— 立刻清。
   *     不这么做的话，跑得多的日子里断点文件会被几十 KB 的工具返回值堆成胖子。
   *   - 超龄（> maxAgeMs）：连 SUSPENDED 也清。默认 7 天远长于延期审批的 48 小时 TTL，
   *     所以走到这一步时对应的审批必然已经 EXPIRED，就算恢复也放不了行 —— 留着没意义。
   */
  sweep(at = Date.now()) {
    const before = this.jobs.length
    this.jobs = this.jobs.filter((c) => c.status !== DONE && at - c.updatedAt <= this.maxAgeMs)
    const n = before - this.jobs.length
    if (n) this.save()
    return n
  }
}

module.exports = {
  JobCheckpointStore,
  trimMessages,
  nextJobId,
  SUSPENDED,
  RUNNING,
  DONE,
  MAX_MESSAGES,
  MAX_CONTENT,
}
