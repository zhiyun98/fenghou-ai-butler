'use strict'

/* ============================================================
 * 团队定义（联合会话 · 阶段 3）
 *
 * 场景：用户把若干个不同人格的智能体组成一支小队 —— 比如
 *       「通用助理 + 审校助手 + 纪要助手」，用来做一次多角度会诊。
 *       团队是**声明式配置**：几个成员、怎么汇总、花多少 token 以内。
 *
 * 🔴 三条边界（写清楚，免得被当成「多智能体运行时」乱改）
 *
 *   1. **本模块只存配置，不执行任何东西。**
 *      没有 handler、不调模型、不碰工具。真正的并行执行在
 *      `agent-runtime/orchestrator.cjs`，而工具调用仍然必须走
 *      既有的两道门（授权 → 一次性审批）。团队定义里**没有也不许有**
 *      任何「自动放行工具」的字段。
 *
 *   2. **预算是必填的，不是可选项。**
 *      N 个成员并行 = N 倍 token。这是**乘数级**成本，不是「贵一点」。
 *      所以 `tokenBudget` 有默认值且会被强制收敛到合理区间 ——
 *      不允许出现「不设上限」的团队（那就是成本失控的入口）。
 *
 *   3. **成员 id 必须能在调用时解析到真实智能体。**
 *      存的时候只校验形状；解析不到的成员在运行前被剔除并**如实报出** ——
 *      悄悄少跑一个成员，而用户以为 8 个都看过，比直接报错更糟。
 *
 * store 不依赖任何 Electron API，可被 Node 测试直接 require。
 * ============================================================ */

const fs = require('node:fs')
const path = require('node:path')

const MIN_MEMBERS = 2
const MAX_MEMBERS = 8
const MAX_TEAMS = 30
const MAX_NAME = 40
const MAX_DESC = 200
const MAX_ID = 40

/** 与 orchestrator 保持一致：太少不叫联合，太多成本与可读性都崩。 */
const MIN_BUDGET = 4000
const MAX_BUDGET = 400000
const DEFAULT_BUDGET = 60000

const SUMMARY_STRATEGIES = ['chair', 'none']

let seq = 0
const nextId = () => 't' + Date.now().toString(36) + '-' + (++seq)

/** 收敛到 [min, max]；非法值用兜底而不是抛错 —— 存配置不该因为一个数字崩掉。 */
function clampNumber(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function normalizeText(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max)
}

/**
 * 把一个成员条目收敛成 {id, name?}。
 * 只留 id 与可选显示名 —— 多余字段一律丢弃，避免把任意内容带进运行期。
 */
function normalizeMember(item) {
  if (typeof item === 'string') {
    const id = normalizeText(item, MAX_ID)
    return id ? { id, name: '' } : null
  }
  const src = item && typeof item === 'object' ? item : {}
  const id = normalizeText(src.id, MAX_ID)
  if (!id) return null
  return { id, name: normalizeText(src.name, MAX_NAME) }
}

/**
 * 收敛一个团队定义。
 *
 * ⚠️ 成员不足 2 个时**返回 null**（由调用方决定是拒绝保存还是剔除）——
 * 一个只有 1 个成员的「联合会话」是概念错误，不该被存下来。
 */
function normalizeTeam(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}

  // 成员去重：同一个智能体出现两次会拿到两份几乎相同的意见，
  // 白花钱还挤占了别人的位置
  const seen = new Set()
  const members = []
  for (const item of Array.isArray(src.members) ? src.members : []) {
    const member = normalizeMember(item)
    if (!member || seen.has(member.id)) continue
    seen.add(member.id)
    members.push(member)
    if (members.length >= MAX_MEMBERS) break
  }
  if (members.length < MIN_MEMBERS) return null

  const strategy = SUMMARY_STRATEGIES.includes(src.strategy) ? src.strategy : 'chair'
  return {
    id: normalizeText(src.id, MAX_ID) || nextId(),
    name: normalizeText(src.name, MAX_NAME) || '未命名团队',
    desc: normalizeText(src.desc, MAX_DESC),
    members,
    // 🔴 预算**永远有值**。缺省给默认，且强制落在 [MIN, MAX] ——
    // 没有「不设上限」这个状态。
    tokenBudget: clampNumber(src.tokenBudget, MIN_BUDGET, MAX_BUDGET, DEFAULT_BUDGET),
    strategy,
    createdAt: Number(src.createdAt) || Date.now(),
    updatedAt: Number(src.updatedAt) || Date.now(),
  }
}

class TeamStore {
  /**
   * @param {{getPath: Function, log?: Function}} opts
   *   getPath 在调用时才取值（依赖当前登录用户目录），与收件箱 / 任务调度同一套做法。
   */
  constructor(opts) {
    if (!opts || typeof opts.getPath !== 'function') {
      throw new Error('团队定义模块缺少依赖：getPath')
    }
    this.getPath = opts.getPath
    this.log = opts.log || (() => {})
    /** @type {Array} */
    this.teams = []
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.getPath(), 'utf8'))
      const list = Array.isArray(raw) ? raw : Array.isArray(raw && raw.teams) ? raw.teams : []
      // 坏掉的条目直接丢掉而不是让整份文件失效 ——
      // 一个团队的配置写坏了不该带走其它团队。
      this.teams = list.map(normalizeTeam).filter(Boolean).slice(0, MAX_TEAMS)
      return { loaded: true, count: this.teams.length }
    } catch {
      // 文件不存在 / 损坏 —— 都当作「还没有团队」，不是错误
      this.teams = []
      return { loaded: false, count: 0 }
    }
  }

  persist() {
    try {
      const file = this.getPath()
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const payload = JSON.stringify({ version: 1, teams: this.teams }, null, 2)
      const tmp = file + '.tmp'
      fs.writeFileSync(tmp, payload, 'utf8')
      try {
        fs.renameSync(tmp, file)
      } catch {
        fs.writeFileSync(file, payload, 'utf8')
      }
      return true
    } catch (e) {
      this.log('[团队] 保存失败：' + ((e && e.message) || e))
      return false
    }
  }

  /** 清单（按更新时间倒序，最近改的排前面） */
  list() {
    return this.teams
      .map((t) => ({ ...t, members: t.members.map((m) => ({ ...m })) }))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  get(id) {
    const key = normalizeText(id, MAX_ID)
    if (!key) return null
    const hit = this.teams.find((t) => t.id === key)
    return hit ? { ...hit, members: hit.members.map((m) => ({ ...m })) } : null
  }

  /**
   * 只清内存，不写盘 —— 与收件箱 / 定时任务 / 行业角色等 store 的 clear() 语义一致。
   * 切换账户时用它丢掉上一位用户的内存态，再 load() 出新账户的。
   */
  clear() {
    this.teams = []
  }

  /**
   * 新建或更新一个团队。
   * @returns {{ok: boolean, message?: string, team?: object}}
   */
  save(raw) {
    const candidate = normalizeTeam({
      ...(raw && typeof raw === 'object' ? raw : {}),
      updatedAt: Date.now(),
    })
    if (!candidate) {
      return {
        ok: false,
        message: `团队至少要有 ${MIN_MEMBERS} 个不重复的成员（当前不足，或成员重复）`,
      }
    }

    const existingAt = this.teams.findIndex((t) => t.id === candidate.id)
    if (existingAt >= 0) {
      // 保留原创建时间，更新修改时间
      candidate.createdAt = this.teams[existingAt].createdAt || candidate.createdAt
      this.teams[existingAt] = candidate
    } else {
      if (this.teams.length >= MAX_TEAMS) {
        return { ok: false, message: `最多保存 ${MAX_TEAMS} 个团队，请先删掉不再用的` }
      }
      candidate.createdAt = Date.now()
      this.teams.unshift(candidate)
    }

    if (!this.persist()) return { ok: false, message: '团队写入磁盘失败，请检查磁盘权限' }
    return { ok: true, team: this.get(candidate.id) }
  }

  remove(id) {
    const key = normalizeText(id, MAX_ID)
    const before = this.teams.length
    this.teams = this.teams.filter((t) => t.id !== key)
    if (this.teams.length === before) return { ok: false, message: '没有这个团队：' + key }
    if (!this.persist()) return { ok: false, message: '团队写入磁盘失败，请检查磁盘权限' }
    return { ok: true }
  }

  /**
   * 把团队的成员解析成真实的智能体对象。
   *
   * 🔴 **解析不到的成员会被剔除并放进 `missing`，必须如实报给界面。**
   * 悄悄少跑一个成员、而用户以为全员都看过 —— 这比直接报错严重得多，
   * 因为用户会基于「8 个视角的结论」做决定，实际只有 5 个。
   *
   * @param {string} id
   * @param {Array<{id:string,name?:string,prompt?:string}>} available 可用的智能体
   */
  resolveMembers(id, available) {
    const team = this.get(id)
    if (!team) return { ok: false, message: '没有这个团队：' + id }
    const pool = new Map(
      (Array.isArray(available) ? available : [])
        .filter((a) => a && a.id)
        .map((a) => [String(a.id), a]),
    )
    const resolved = []
    const missing = []
    for (const member of team.members) {
      const hit = pool.get(member.id)
      if (!hit) {
        missing.push(member.id)
        continue
      }
      resolved.push({
        id: member.id,
        name: member.name || hit.name || member.id,
        prompt: hit.prompt || '',
      })
    }
    if (resolved.length < MIN_MEMBERS) {
      return {
        ok: false,
        message:
          `团队「${team.name}」可用成员只有 ${resolved.length} 个（至少要 ${MIN_MEMBERS} 个）` +
          (missing.length ? `，以下成员已不可用：${missing.join('、')}` : ''),
        missing,
      }
    }
    return { ok: true, team, members: resolved, missing }
  }
}

module.exports = {
  TeamStore,
  normalizeTeam,
  MIN_MEMBERS,
  MAX_MEMBERS,
  MAX_TEAMS,
  MIN_BUDGET,
  MAX_BUDGET,
  DEFAULT_BUDGET,
  SUMMARY_STRATEGIES,
}
