'use strict'

/* ============================================================
 * 收件箱 · 来源分类（纯函数，不做 IO）
 *
 * 为什么需要它：
 *   收件箱是「一人公司」的批量处置入口。投递方有定时任务、后台作业、
 *   联合会话等多个来源，而 `source` 是**用户自定义的自由文本**（任务名 /
 *   作业标题）—— 粒度太细，直接拿来分组会碎成一堆只有 1 条的组。
 *   真正该分组的是**来源类型**：老板想的是「把这几条定时任务的产物一起过掉」，
 *   而不是「按每条任务名分别看一遍」。
 *
 * 🔴 为什么要单独一层、而不是在界面里判断：
 *   ① 分类规则要能被单测钉住（否则「哪些算定时任务」会各处演化）；
 *   ② 旧数据没有 kind 字段，**必须能推断**出来 —— 推断逻辑只能有一份，
 *      散在界面里就会出现「列表显示对、分组显示错」这类不一致；
 *   ③ 界面只负责渲染，不负责猜。
 *
 * 🔴 铁律：本模块**只分类，不处置**。它不碰状态、不写盘、不调工具。
 * ============================================================ */

/** 来源类型（受控枚举）。`other` 是兜底，永远排在最后。 */
const KIND_TASK = 'task' // 定时任务
const KIND_JOB = 'job' // 后台作业
const KIND_TEAM = 'team' // 联合会话
const KIND_APPROVAL = 'approval' // 待批动作（阻塞、更紧急）
const KIND_OTHER = 'other' // 兜底：认不出来的

/** 展示顺序 + 中文名。顺序即界面上的分组顺序。 */
const KIND_META = [
  { kind: KIND_APPROVAL, label: '待批动作', hint: '作业卡在这里等你点头 —— 批准后才会真的执行' },
  { kind: KIND_TASK, label: '定时任务', hint: '按计划跑出来的产物' },
  { kind: KIND_JOB, label: '后台作业', hint: '异步作业的产出' },
  { kind: KIND_TEAM, label: '联合会话', hint: '多智能体并行分析的结论' },
  { kind: KIND_OTHER, label: '其它来源', hint: '未归类' },
]

const VALID_KINDS = new Set(KIND_META.map((m) => m.kind))

/** 兜底：认不出来的一律归到 other（宁可归错类，也不要显示成空白） */
function normalizeKind(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase()
  return VALID_KINDS.has(s) ? s : ''
}

/**
 * 由已有字段**推断**来源类型。用于旧数据（没有 kind 字段）。
 *
 * 🔴 推断必须保守：拿不准就返 `other`，绝不能猜成某个具体类型 ——
 *    猜错会让老板把「后台作业的产物」当成「定时任务的产物」批量处置。
 *    可按 `source` 精确匹配的只有少量系统写入的固定串（如「后台作业」）。
 *
 * @param {{kind?:string, source?:string, sourceId?:string, title?:string}} item
 * @returns {string} 受控 kind
 */
function inferKind(item) {
  const src = item && typeof item === 'object' ? item : {}

  // 1) 有显式 kind 且合法 —— 直接用
  const explicit = normalizeKind(src.kind)
  if (explicit) return explicit

  const source = String(src.source == null ? '' : src.source)
  const sourceId = String(src.sourceId == null ? '' : src.sourceId)

  /* 2) 按 sourceId 前缀推断 —— 这是**系统生成**的 id，比用户可编辑的
        source/title 可靠。见各投递点的 id 构造：
        定时任务 taskId、后台作业 jobId、联合会话 team-<ts>。 */
  if (/^team-/i.test(sourceId)) return KIND_TEAM
  if (/^job/i.test(sourceId)) return KIND_JOB
  if (/^task/i.test(sourceId)) return KIND_TASK

  /* 3) 按 source 精确匹配系统写入的固定串。
        ⚠️ 用**全等**而不是 includes：用户完全可能把任务命名成
        「后台作业汇总」，用 includes 会误判。 */
  const s = source.trim()
  if (s === '后台作业') return KIND_JOB

  // 4) 认不出来 → other（不猜）
  return KIND_OTHER
}

/**
 * 分组。返回按 KIND_META 顺序排好的组，**空组不返回**。
 *
 * @param {Array} items 收件箱条目
 * @returns {Array<{kind:string, label:string, hint:string, items:Array}>}
 */
function groupByKind(items) {
  const list = Array.isArray(items) ? items : []

  // 先分桶，避免 O(n²)
  const buckets = new Map()
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const kind = inferKind(item)
    if (!buckets.has(kind)) buckets.set(kind, [])
    buckets.get(kind).push(item)
  }

  const groups = []
  for (const meta of KIND_META) {
    const bucket = buckets.get(meta.kind)
    if (!bucket || bucket.length === 0) continue
    groups.push({ kind: meta.kind, label: meta.label, hint: meta.hint, items: bucket })
  }
  return groups
}

/**
 * 每个来源类型的待处置条数（界面角标用）。
 * @returns {Array<{kind:string, label:string, count:number}>} 只含 count>0 的
 */
function pendingByKind(items) {
  const list = Array.isArray(items) ? items : []
  const counts = new Map()
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    if (String(item.status) !== 'pending') continue
    const kind = inferKind(item)
    counts.set(kind, (counts.get(kind) || 0) + 1)
  }
  const out = []
  for (const meta of KIND_META) {
    const n = counts.get(meta.kind) || 0
    if (n > 0) out.push({ kind: meta.kind, label: meta.label, count: n })
  }
  return out
}

module.exports = {
  KIND_TASK,
  KIND_JOB,
  KIND_TEAM,
  KIND_APPROVAL,
  KIND_OTHER,
  KIND_META,
  VALID_KINDS,
  normalizeKind,
  inferKind,
  groupByKind,
  pendingByKind,
}
