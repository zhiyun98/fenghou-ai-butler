'use strict'

/**
 * 本地定时任务调度（Phase 4 · 诚实本地版）
 *
 * 为什么是「本地」：没有服务端，只能做本地版。应用没运行时任务不会执行，
 * 这一点在界面上如实告知用户，不假装它是服务端调度。
 *
 * 设计要点：
 *   - 调度与执行都跑在主进程（Electron）里，定时器随应用存活。
 *   - 任务按「当前登录用户」隔离，存在该用户的 tasks.json 中。
 *   - 后台执行的任务**不调用任何工具**（没有人在场逐次审批），只让模型
 *     根据指令生成一段文字，结果记入任务记录。
 *   - computeNextRun 是纯函数，便于单测；store 不依赖任何 Electron API，
 *     因此既能被主进程使用，也能被 Node 测试直接 require。
 */

const fs = require('fs')
const path = require('path')

const MAX_TASKS = 50
const MAX_RECORDS = 30
const MAX_PROMPT = 8000
const MAX_SYSPROMPT = 4000
const MAX_NAME = 60

let seq = 0
const nextId = () => 't' + Date.now().toString(36) + '-' + (++seq)

/**
 * 计算下一次运行时间（毫秒时间戳）。纯函数。
 *
 * @param {{kind:'daily'|'interval', time?:string, minutes?:number, weekdays?:number[]}} task
 * @param {number} fromMs 参考时间
 * @returns {number} 下次运行的毫秒时间戳
 */
function computeNextRun(task, fromMs) {
  if (task.kind === 'interval') {
    const minutes = Number(task.minutes) || 60
    return fromMs + minutes * 60 * 1000
  }
  // daily：在本地时区找下一个满足 time（与可选 weekdays）的时刻
  const parts = String(task.time || '09:00').split(':')
  let hour = parseInt(parts[0], 10)
  let minute = parseInt(parts[1], 10)
  if (!Number.isFinite(hour)) hour = 9
  if (!Number.isFinite(minute)) minute = 0
  const weekdays =
    Array.isArray(task.weekdays) && task.weekdays.length
      ? task.weekdays.map((d) => ((Number(d) % 7) + 7) % 7)
      : null

  const candidate = new Date(fromMs)
  candidate.setSeconds(0, 0)
  candidate.setHours(hour, minute, 0, 0)
  // 今天的时间已经过了，从明天开始找
  if (candidate.getTime() <= fromMs) {
    candidate.setDate(candidate.getDate() + 1)
  }
  // 只在指定星期几运行：逐天推进，最多看两周，避免死循环
  let guard = 0
  while (weekdays && !weekdays.includes(candidate.getDay())) {
    candidate.setDate(candidate.getDate() + 1)
    if (++guard > 14) break
  }
  return candidate.getTime()
}

/**
 * 校验并归一化一个任务定义。
 * @throws {Error} 字段不合法时抛错（错误信息直接面向用户）
 */
function validateTask(input) {
  const src = input && typeof input === 'object' ? input : {}
  const name = String(src.name || '').trim()
  if (!name) throw new Error('任务名称不能为空')
  if (name.length > MAX_NAME) throw new Error('任务名称不超过 ' + MAX_NAME + ' 字符')

  const kind = src.kind === 'interval' ? 'interval' : 'daily'
  const out = { name, kind }

  if (kind === 'interval') {
    const minutes = Number(src.minutes)
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 60 * 24 * 30) {
      throw new Error('间隔需为 1–43200 分钟')
    }
    out.minutes = Math.floor(minutes)
  } else {
    const time = String(src.time || '')
    const m = /^(\d{1,2}):(\d{2})$/.exec(time)
    if (!m) throw new Error('请填写 HH:MM 格式的时间')
    const h = parseInt(m[1], 10)
    const mm = parseInt(m[2], 10)
    if (h > 23 || mm > 59) throw new Error('时间不合法')
    out.time = (h < 10 ? '0' + h : '' + h) + ':' + (mm < 10 ? '0' + mm : '' + mm)
    if (Array.isArray(src.weekdays)) {
      const set = []
      for (const d of src.weekdays) {
        const n = ((Number(d) % 7) + 7) % 7
        if (n >= 0 && n <= 6 && !set.includes(n)) set.push(n)
      }
      if (set.length) out.weekdays = set
    }
  }

  const prompt = String(src.prompt || '').trim()
  if (!prompt) throw new Error('任务指令不能为空')
  if (prompt.length > MAX_PROMPT) throw new Error('任务指令过长（上限 ' + MAX_PROMPT + ' 字符）')
  out.prompt = prompt

  out.systemPrompt = String(src.systemPrompt || '').slice(0, MAX_SYSPROMPT)
  out.enabled = src.enabled !== false
  // 后台作业默认不带工具。开了之后模型想调工具会**挂起等待批准**（见 job-runtime.cjs），
  // 不是拿到工具就随便用 —— 所以这里是一次「敢不敢让它动手」的显式选择。
  out.allowTools = src.allowTools === true
  return out
}

class LocalTaskStore {
  /**
   * @param {{getPath: Function, log?: Function}} opts
   *   getPath 在调用时返回 tasks.json 的绝对路径（依赖当前登录用户目录）。
   */
  constructor(opts) {
    this.getPath = opts.getPath
    this.log = opts.log || (() => {})
    this.tasks = []
    this._loaded = false
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.getPath(), 'utf8'))
      this.tasks = Array.isArray(raw) ? raw.map((t) => this._normalize(t)) : []
    } catch {
      this.tasks = []
    }
    this._loaded = true
    return this.tasks
  }

  /** 切换用户时调用：丢弃内存状态，等待下次 load */
  clear() {
    this.tasks = []
    this._loaded = false
  }

  save() {
    try {
      const p = this.getPath()
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, JSON.stringify(this.tasks, null, 2), 'utf8')
    } catch (e) {
      this.log('保存定时任务失败：' + ((e && e.message) || e))
    }
  }

  _normalize(t) {
    const weekdays = Array.isArray(t.weekdays) ? t.weekdays.filter((d) => d >= 0 && d <= 6) : undefined
    return {
      id: String(t.id || nextId()),
      name: String(t.name || ''),
      kind: t.kind === 'interval' ? 'interval' : 'daily',
      time: /^\d{1,2}:\d{2}$/.test(String(t.time || '')) ? t.time : '09:00',
      minutes: Number(t.minutes) || 60,
      weekdays,
      prompt: String(t.prompt || ''),
      systemPrompt: String(t.systemPrompt || ''),
      allowTools: t.allowTools === true,
      enabled: t.enabled !== false,
      lastRunAt: t.lastRunAt || null,
      nextRunAt: typeof t.nextRunAt === 'number' ? t.nextRunAt : null,
      records: Array.isArray(t.records) ? t.records.slice(-MAX_RECORDS) : [],
      createdAt: t.createdAt || Date.now(),
    }
  }

  list() {
    return this.tasks.map((t) => ({ ...t, records: t.records.slice() }))
  }

  get(id) {
    return this.tasks.find((t) => t.id === id) || null
  }

  create(input) {
    if (this.tasks.length >= MAX_TASKS) throw new Error('定时任务数量已达上限（' + MAX_TASKS + '）')
    const v = validateTask(input)
    const now = Date.now()
    const task = this._normalize({
      ...v,
      id: nextId(),
      createdAt: now,
      nextRunAt: computeNextRun(v, now),
    })
    this.tasks.push(task)
    this.save()
    return { ...task }
  }

  update(id, patch) {
    const task = this.get(id)
    if (!task) throw new Error('任务不存在')
    const merged = { ...task, ...patch }
    const v = validateTask(merged)
    const scheduleChanged = Boolean(
      patch.kind !== undefined || patch.time !== undefined || patch.minutes !== undefined || patch.weekdays !== undefined,
    )
    const updated = this._normalize({ ...task, ...v })
    if (scheduleChanged || !updated.nextRunAt) {
      updated.nextRunAt = computeNextRun(updated, Date.now())
    }
    Object.assign(task, updated)
    this.save()
    return { ...task }
  }

  toggle(id, enabled) {
    const task = this.get(id)
    if (!task) throw new Error('任务不存在')
    task.enabled = Boolean(enabled)
    if (task.enabled && !task.nextRunAt) task.nextRunAt = computeNextRun(task, Date.now())
    this.save()
    return { ...task }
  }

  remove(id) {
    const i = this.tasks.findIndex((t) => t.id === id)
    if (i < 0) throw new Error('任务不存在')
    this.tasks.splice(i, 1)
    this.save()
  }

  record(id, rec) {
    const task = this.get(id)
    if (!task) return
    const entry = Object.assign({ at: Date.now() }, rec)
    task.records.unshift(entry)
    if (task.records.length > MAX_RECORDS) task.records.length = MAX_RECORDS
    task.lastRunAt = entry.at
    this.save()
  }

  setNext(id, nextRunAt) {
    const task = this.get(id)
    if (task) {
      task.nextRunAt = nextRunAt
      this.save()
    }
  }
}

module.exports = { computeNextRun, validateTask, LocalTaskStore }
