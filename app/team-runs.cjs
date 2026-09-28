'use strict'

/**
 * 联合会话执行记录（一人公司 · Phase 5 可观测性）
 *
 * 为什么要有它：联合会话跑完一次要花钱（N 个成员 ≈ N 倍 token），结论也确实
 * 有价值，但在此之前它**只活在渲染进程的内存里** —— 关掉面板、切个团队、
 * 重启应用，那次分析就彻底没了，钱白花、结论也找不回来。
 * 磁盘上只留下一份「孤儿会话」：有提问、没有回答。
 *
 * 🔴 设计红线：只存**已经跑完的结果**。
 *   这里不跑模型、不调工具、不重试、不发消息 —— 它和 inbox.cjs 一样是
 *   纯粹的记录层。将来若要做「一键重跑」，那必须走 team:run 那条完整链路
 *   （含成本预估闸门与审批门），**不能在这里开后门**。
 *
 * 与「团队定义」（teams.cjs）的区别：
 *   teams.cjs     = 配置（成员、预算、汇总方式），可改可删，是「怎么做」
 *   team-runs.cjs = 记录（某次跑了什么、花了多少、谁说了什么），只增不改，是「做过什么」
 *
 * 隐私边界：成员输出与汇总都是**已经发给过用户看的内容**，不额外多存任何东西。
 *   刻意**不存** members 的 prompt（那是配置，在 teams.cjs 里）。
 *
 * store 不依赖任何 Electron API，可被 Node 测试直接 require。
 */

const fs = require('node:fs')
const path = require('node:path')

const MAX_RUNS = 100
const MAX_TEXT = 60000
const MAX_TITLE = 80
const MAX_INPUT = 4000
const MAX_STOP_REASON = 40

let seq = 0
const nextId = () => 'r' + Date.now().toString(36) + '-' + (++seq)

/** 只保留合法状态，避免写入意料之外的值 */
function normalizeStopReason(v) {
  return String(v == null ? '' : v).slice(0, MAX_STOP_REASON)
}

function num(v, fallback) {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

/**
 * 规范化一条成员结果。
 *
 * ⚠️ `ok` 的判定要看**两个条件**：既要 ok 为真，也要（去空白后）text 非空。
 * 执行器返回 null 时编排层已经记成失败，但落盘这一步是最后一道关 ——
 * 一条 ok=true 却 text 为空的记录会让回看界面显示「绿标 + 空白正文」，
 * 用户会以为是自己漏看了，实际是数据本身就坏。
 * 注意判空要 `trim()`：一串空格同样是「什么都没说」。
 */
function normalizeResult(r) {
  const src = r && typeof r === 'object' ? r : {}
  const text = String(src.text == null ? '' : src.text).slice(0, MAX_TEXT)
  const ok = src.ok === true && text.trim().length > 0
  const out = {
    agentId: String(src.agentId || '').slice(0, 80),
    name: String(src.name || src.agentId || '未知成员').slice(0, 80),
    ok,
    text: ok ? text : '',
    tokensUsed: num(src.tokensUsed, 0),
  }
  if (src.skipped === true) out.skipped = true
  if (!ok) {
    // 原本是 ok 却因正文为空被降级的，要说清原因 —— 不然用户看到
    // 「未成功」会去查网络，实际问题是模型这次什么都没吐。
    out.error = src.ok === true
      ? '没有输出任何内容'
      : String(src.error || '未成功').slice(0, 300)
  }
  return out
}

function normalizeSummary(s) {
  if (!s || typeof s !== 'object') return null
  const text = String(s.text == null ? '' : s.text).slice(0, MAX_TEXT)
  if (s.ok === true && text.trim()) return { ok: true, text, tokensUsed: num(s.tokensUsed, 0) }
  return { ok: false, error: String(s.error || '汇总未成功').slice(0, 300) }
}

class TeamRunStore {
  /**
   * @param {{getPath: Function, log?: Function}} opts
   *   getPath 调用时才求值（依赖当前登录用户目录），与 inbox / teams 同一套做法。
   */
  constructor(opts) {
    this.getPath = opts.getPath
    this.log = opts.log || (() => {})
    this.items = []
    this._loaded = false
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.getPath(), 'utf8'))
      this.items = Array.isArray(raw) ? raw.map((i) => this._normalize(i)) : []
    } catch {
      // 文件不存在属首次运行；内容损坏则宁可丢掉也不带着坏数据跑
      this.items = []
    }
    this._loaded = true
    return this.items
  }

  /** 切换用户时调用：丢弃内存态，等下次 load */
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
      this.log('保存执行记录失败：' + ((e && e.message) || e))
    }
  }

  _normalize(i) {
    const src = i && typeof i === 'object' ? i : {}
    const results = Array.isArray(src.results) ? src.results.map(normalizeResult) : []
    const okCount = results.filter((r) => r.ok).length
    return {
      id: String(src.id || nextId()),
      teamId: String(src.teamId || ''),
      teamName: String(src.teamName || '未命名团队').slice(0, MAX_TITLE),
      input: String(src.input || '').slice(0, MAX_INPUT),
      ok: src.ok === true,
      results,
      summary: normalizeSummary(src.summary),
      tokensUsed: num(src.tokensUsed, 0),
      budget: num(src.budget, 0),
      budgetReached: src.budgetReached === true,
      skipped: num(src.skipped, 0),
      stopReason: normalizeStopReason(src.stopReason),
      succeeded: num(src.succeeded, okCount),
      failed: num(src.failed, results.length - okCount),
      conversationId: src.conversationId ? String(src.conversationId) : null,
      createdAt: num(src.createdAt, Date.now()),
    }
  }

  /** 列表，最新的排最前。不传 filters 返回全部。 */
  list(filters) {
    const f = filters && typeof filters === 'object' ? filters : {}
    let out = this.items.map((i) => ({ ...i }))
    if (f.teamId) out = out.filter((i) => i.teamId === String(f.teamId))
    out.sort((a, b) => b.createdAt - a.createdAt)
    return out
  }

  count() {
    return this.items.length
  }

  get(id) {
    const hit = this.items.find((i) => i.id === String(id))
    return hit ? { ...hit } : null
  }

  /** 记一次跑完的结果。最新的排最前，超出上限丢最旧的。 */
  add(input) {
    const src = input && typeof input === 'object' ? input : {}
    const item = this._normalize({
      ...src,
      id: src.id || nextId(),
      createdAt: num(src.createdAt, Date.now()),
    })
    this.items.unshift(item)
    if (this.items.length > MAX_RUNS) this.items.length = MAX_RUNS
    this.save()
    return { ...item }
  }

  remove(ids) {
    const set = new Set((Array.isArray(ids) ? ids : [ids]).map(String))
    if (!set.size) return 0
    const before = this.items.length
    this.items = this.items.filter((i) => !set.has(i.id))
    const n = before - this.items.length
    if (n) this.save()
    return n
  }

  clearAll() {
    const n = this.items.length
    this.items = []
    this.save()
    return n
  }
}

module.exports = {
  TeamRunStore,
  limits: { MAX_RUNS, MAX_TEXT, MAX_TITLE, MAX_INPUT },
}
