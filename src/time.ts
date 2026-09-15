/* ============================================================
 * 时间显示
 *
 * 从 App.tsx 抽出：原先时间格式化与分组逻辑混在组件里，
 * 既难测也不好复用。这里全部改为纯函数，接收 now 参数，
 * 因此可以在自检里用固定时间点断言，不受运行时影响。
 * ============================================================ */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * 相对时间：把时间戳换算成「多久之前」。
 * 超过 30 天就失去相对表达的意义（"87 天前"不如直接给日期），转为日期。
 */
export function fmtRelTime(ts: number, now: number = Date.now()): string {
  const diff = now - ts
  if (!Number.isFinite(ts)) return '—'
  // 未来时间（时钟回拨、或数据被改过）不显示成负数
  if (diff < 0) return '刚刚'

  if (diff < MINUTE) return '刚刚'
  if (diff < HOUR) return Math.floor(diff / MINUTE) + ' 分钟前'
  if (diff < DAY) return Math.floor(diff / HOUR) + ' 小时前'
  if (diff < 30 * DAY) return Math.floor(diff / DAY) + ' 天前'
  return fmtShortDate(ts, now)
}

/** 月日；跨年时补上年份 */
export function fmtShortDate(ts: number, now: number = Date.now()): string {
  const d = new Date(ts)
  const t = new Date(now)
  const md = d.getMonth() + 1 + '月' + d.getDate() + '日'
  return d.getFullYear() === t.getFullYear() ? md : d.getFullYear() + '年' + md
}

/** 列表里的时间：今天只显示时分，更早显示月日 */
export function fmtWhen(ts: number, now: number = Date.now()): string {
  const d = new Date(ts)
  const t = new Date(now)
  const sameDay =
    d.getFullYear() === t.getFullYear() &&
    d.getMonth() === t.getMonth() &&
    d.getDate() === t.getDate()
  if (sameDay) {
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  }
  return fmtShortDate(ts, now)
}

/** 完整时间，用于 title 悬浮提示 —— 相对时间方便扫读，但核对时需要精确值 */
export function fmtFullTime(ts: number): string {
  if (!Number.isFinite(ts)) return '—'
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return (
    d.getFullYear() +
    '-' +
    p(d.getMonth() + 1) +
    '-' +
    p(d.getDate()) +
    ' ' +
    p(d.getHours()) +
    ':' +
    p(d.getMinutes()) +
    ':' +
    p(d.getSeconds())
  )
}

/**
 * 消息时间显示。
 *
 * 会话里 `time` 有两种来源：
 *   - 桌面端本地消息：写入时就是 "HH:mm"（见 App.tsx 的 now()）；
 *   - 手机助手写入的消息：完整 ISO 时间戳（app/main.cjs 用 new Date().toISOString()）。
 * 直接把字段丢进界面，后者就会露出 "2026-09-15T00:52:19.110Z" 这种原始值。
 *
 * 这里统一做一次显示层归一化：
 *   - "HH:mm" 原样返回；
 *   - 能解析成时间的 → 当天只给 HH:mm，跨天补上「月日」；
 *   - 解析不了的（如"刚刚"这类文案）原样返回，绝不吞掉内容。
 *
 * 放在显示层而不是改写入层：历史消息里已经存了 ISO，改写不回来；
 * 且 ISO 保留了日期与秒，信息量比 "HH:mm" 大，不该丢。
 */
export function fmtMsgTime(value: string, now: number = Date.now()): string {
  const raw = String(value || '').trim()
  if (!raw) return ''
  if (/^\d{1,2}:\d{2}$/.test(raw)) return raw
  const ts = Date.parse(raw)
  if (!Number.isFinite(ts)) return raw
  const d = new Date(ts)
  const t = new Date(now)
  const clock = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  const sameDay =
    d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate()
  return sameDay ? clock : fmtShortDate(ts, now) + ' ' + clock
}

/**
 * 会话按时间分组。
 *
 * 用 updatedAt 而非 createdAt 分组：分组的作用是让人快速定位"最近的会话"，
 * 一个三天前创建但刚刚还在聊的会话，出现在"更早"里会让人找不到。
 * createdAt 单独在条目上显示。
 */
export function groupByDay<T extends { updatedAt: number }>(
  items: T[],
  now: number = Date.now(),
): Array<{ label: string; items: T[] }> {
  const t = new Date(now)
  const startOfToday = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime()
  const buckets = [
    { label: '今天', items: [] as T[], from: startOfToday },
    { label: '昨天', items: [] as T[], from: startOfToday - DAY },
    { label: '近 7 天', items: [] as T[], from: startOfToday - 7 * DAY },
    { label: '更早', items: [] as T[], from: Number.NEGATIVE_INFINITY },
  ]
  for (const c of items) {
    const b = buckets.find((x) => c.updatedAt >= x.from)
    if (b) b.items.push(c)
  }
  return buckets.filter((b) => b.items.length > 0)
}
