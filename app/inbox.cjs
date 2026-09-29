'use strict'

/**
 * 异步收件箱（一人公司 · 阶段 A）
 *
 * 为什么要有它：一人公司只有一个老板。AI 每干完一步就来打断他，
 * 老板的注意力就成了整家公司吞吐量的瓶颈。收件箱把「同步逐次应答」
 * 改成「异步批量处置」—— AI 干完把产物投进来，老板一天开一两次，
 * 批量采纳 / 驳回，一次扫完。
 *
 * 🔴 设计红线：零副作用。
 *   处置（采纳 / 驳回）**只改状态并落盘**，绝不顺带执行任何改动动作
 *   （不写文件、不发消息、不调工具）。
 *   将来若某项需要「采纳后执行某个动作」，必须走已有的审批门
 *   （local-approval.cjs：指纹绑定参数 + 一次性 + 会过期），
 *   **不能在这里开后门** —— 否则等于用审批门换执行力，审批门就名存实亡了。
 *
 * 与审批门的分工（两层，互不替代）：
 *   审批门 = 对话内、阻塞、逐次、绑定入参（工具调用那一层）
 *   收件箱 = 异步、队列、批量（作业产物处置这一层）
 *
 * store 不依赖任何 Electron API，可被 Node 测试直接 require。
 */

const fs = require('fs')
const path = require('path')
const kindUtil = require('./inbox-kind.cjs')

const MAX_ITEMS = 200
const MAX_TEXT = 20000
const MAX_TITLE = 120
const MAX_SOURCE = 60

const PENDING = 'pending'
const ACCEPTED = 'accepted'
const REJECTED = 'rejected'

let seq = 0
const nextId = () => 'i' + Date.now().toString(36) + '-' + (++seq)

/** 只认两种处置结果，其它一律归入「采纳」，避免写入非法状态 */
function normalizeDecision(d) {
  return d === REJECTED ? REJECTED : ACCEPTED
}

class InboxStore {
  /**
   * @param {{getPath: Function, log?: Function}} opts
   *   getPath 在调用时才取值（依赖当前登录用户目录），与任务调度保持同一套做法。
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
      this.log('保存收件箱失败：' + ((e && e.message) || e))
    }
  }

  _normalize(i) {
    const src = i && typeof i === 'object' ? i : {}
    const status = src.status === ACCEPTED || src.status === REJECTED ? src.status : PENDING
    const base = {
      id: String(src.id || nextId()),
      source: String(src.source || '').slice(0, MAX_SOURCE),
      sourceId: src.sourceId ? String(src.sourceId) : null,
      title: String(src.title || '未命名').slice(0, MAX_TITLE),
      text: String(src.text || '').slice(0, MAX_TEXT),
      ok: src.ok !== false,
      status,
      createdAt: typeof src.createdAt === 'number' ? src.createdAt : Date.now(),
      decidedAt: typeof src.decidedAt === 'number' ? src.decidedAt : null,
    }
    /* 来源类型：**落盘时不存推断结果**，只存投递方显式给出的（合法才存）。
       为什么：① 推断规则将来可能改（多了投递方、改了前缀），存下来的旧推断
       会让「列表」与「分组」永远对不上；② 让 kind 保持「投递方声明」的语义，
       推断只是读时的兜底。取值统一走 inbox-kind.inferKind()。 */
    const declared = kindUtil.normalizeKind(src.kind)
    if (declared) base.kind = declared
    return base
  }

  /** @param {string} [status] 不传返回全部 */
  list(status) {
    const all = this.items.map((i) => ({ ...i }))
    return status ? all.filter((i) => i.status === status) : all
  }

  get(id) {
    return this.items.find((i) => i.id === id) || null
  }

  /** 总条数（冒烟造数据时用，判断「确实写进去了」） */
  count() {
    return this.items.length
  }

  /** 待处置条数（侧边栏角标用） */
  pendingCount() {
    return this.items.reduce((n, i) => (i.status === PENDING ? n + 1 : n), 0)
  }

  /** 某条的来源类型（旧数据走推断）。永远返回受控值，不返 undefined。 */
  kindOf(id) {
    const it = this.get(id)
    return it ? kindUtil.inferKind(it) : kindUtil.KIND_OTHER
  }

  /**
   * 按来源类型分组（界面用）。**只读**，不改状态。
   * @param {string} [status] 先按状态过滤再分组
   */
  groups(status) {
    return kindUtil.groupByKind(this.list(status))
  }

  /** 各来源类型的待处置条数 */
  pendingByKind() {
    return kindUtil.pendingByKind(this.items)
  }

  /** 投递一项。总是以「待处置」进入，最新的排最前。 */
  add(input) {
    const src = input && typeof input === 'object' ? input : {}
    const item = this._normalize({
      ...src,
      id: src.id || nextId(),
      status: PENDING,
      createdAt: typeof src.createdAt === 'number' ? src.createdAt : Date.now(),
      decidedAt: null,
    })
    this.items.unshift(item)
    if (this.items.length > MAX_ITEMS) this.items.length = MAX_ITEMS
    this.save()
    return { ...item }
  }

  /**
   * 批量处置。**只改状态并落盘**，不做任何其它动作。
   * @param {string[]} ids
   * @param {'accepted'|'rejected'} decision
   * @returns {number} 实际状态发生变化的条数
   */
  decide(ids, decision) {
    const set = new Set((Array.isArray(ids) ? ids : [ids]).map(String))
    if (!set.size) return 0
    const next = normalizeDecision(decision)
    const at = Date.now()
    let n = 0
    for (const item of this.items) {
      if (!set.has(item.id) || item.status === next) continue
      item.status = next
      item.decidedAt = at
      n++
    }
    if (n) this.save()
    return n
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
}

module.exports = { InboxStore, PENDING, ACCEPTED, REJECTED, KIND_META: kindUtil.KIND_META }
