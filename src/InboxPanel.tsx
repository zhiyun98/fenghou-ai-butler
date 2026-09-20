import { useCallback, useEffect, useMemo, useState } from 'react'
import { IconAlert, IconCheck, IconInbox, IconX } from './icons'

/**
 * 异步收件箱。
 *
 * 一人公司只有一个老板：AI 每干完一步就来打断他，他的注意力就成了整家公司
 * 吞吐量的瓶颈。这里把「同步逐次应答」改成「异步批量处置」—— 后台作业把产物
 * 投进来，老板一天开一两次，批量采纳 / 驳回，一次扫完。
 *
 * ⚠️ 诚实边界（界面上也写明）：采纳 / 驳回**只是标记**，不会执行任何动作
 *    （不写文件、不发消息、不调工具）。需要落到实处的动作仍须走审批门。
 *    这不是偷懒，是刻意设计 —— 否则就等于绕过审批门。
 */

interface InboxItem {
  id: string
  source: string
  sourceId: string | null
  title: string
  text: string
  ok: boolean
  status: 'pending' | 'accepted' | 'rejected'
  createdAt: number
  decidedAt: number | null
}

type Filter = 'pending' | 'accepted' | 'rejected' | 'all'

const FILTERS: Array<[Filter, string]> = [
  ['pending', '待处置'],
  ['accepted', '已采纳'],
  ['rejected', '已驳回'],
  ['all', '全部'],
]

const STATUS_LABEL: Record<string, string> = {
  pending: '待处置',
  accepted: '已采纳',
  rejected: '已驳回',
}

function fmtTime(ms: number) {
  const d = new Date(ms)
  const p = (n: number) => (n < 10 ? '0' + n : '' + n)
  return `${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function InboxPanel({ onClose, onChanged }: { onClose: () => void; onChanged?: () => void }) {
  const [items, setItems] = useState<InboxItem[]>([])
  const [filter, setFilter] = useState<Filter>('pending')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [expanded, setExpanded] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  const reload = useCallback(async () => {
    const api = window.fenghou
    if (!api?.inboxList) {
      setLoading(false)
      return
    }
    try {
      const r = (await api.inboxList()) as InboxItem[]
      setItems(Array.isArray(r) ? r : [])
    } catch {
      /* 读取失败时保持旧列表，不把界面清空 */
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const visible = useMemo(
    () => (filter === 'all' ? items : items.filter((i) => i.status === filter)),
    [items, filter],
  )
  const pendingCount = items.filter((i) => i.status === 'pending').length

  const toggleSel = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // 全选只作用于当前筛选出的可见项，避免误选中看不见的条目
  const visibleIds = visible.map((i) => i.id)
  const allChecked = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id))
  const toggleAll = () => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (allChecked) visibleIds.forEach((id) => next.delete(id))
      else visibleIds.forEach((id) => next.add(id))
      return next
    })
  }

  const act = async (kind: 'accepted' | 'rejected' | 'remove') => {
    const ids = [...selected].filter((id) => visibleIds.includes(id))
    if (!ids.length || busy) return
    setBusy(true)
    setNotice('')
    try {
      const api = window.fenghou
      if (kind === 'remove') await api?.inboxRemove(ids)
      else await api?.inboxDecide(ids, kind)
      setSelected(new Set())
      setNotice(kind === 'remove' ? `已删除 ${ids.length} 项` : `已标记 ${ids.length} 项`)
      await reload()
      onChanged?.()
    } catch (e) {
      setNotice('操作失败：' + String((e as Error)?.message || e))
    } finally {
      setBusy(false)
    }
  }

  const countOf = (f: Filter) => (f === 'all' ? items.length : items.filter((i) => i.status === f).length)

  return (
    <div className="inbox-panel">
      <div className="inbox-head">
        <IconInbox size={18} />
        <div className="inbox-head-text">
          <h2>收件箱</h2>
          <p>
            后台作业的产物投到这里，你批量处置。
            {pendingCount > 0 ? ` 当前 ${pendingCount} 项待处置。` : ' 暂无待处置事项。'}
          </p>
        </div>
        <button className="icon-btn plain" onClick={onClose} title="关闭">
          <IconX size={15} />
        </button>
      </div>

      {/* 诚实说明：把「标记 ≠ 执行」讲清楚，避免用户以为点采纳就会自动干活 */}
      <div className="inbox-disclaimer">
        <IconAlert size={13} />
        <span>
          采纳 / 驳回<strong>只是标记</strong>，不会执行任何动作（不写文件、不发消息、不调工具）。
          需要落到实处的动作仍会在对话里走审批门。
        </span>
      </div>

      <div className="inbox-tabs">
        {FILTERS.map(([f, label]) => (
          <button
            key={f}
            className={`inbox-tab ${filter === f ? 'active' : ''}`}
            onClick={() => {
              setFilter(f)
              setSelected(new Set())
            }}
          >
            {label}
            <span className="inbox-tab-count">{countOf(f)}</span>
          </button>
        ))}
      </div>

      {visible.length > 0 && (
        <div className="inbox-bulkbar">
          <label className="inbox-check">
            <input type="checkbox" checked={allChecked} onChange={toggleAll} />
            <span>全选</span>
          </label>
          <span className="inbox-selcount">{selected.size > 0 ? `已选 ${selected.size} 项` : ''}</span>
          <div className="spacer" />
          <button className="ghost-btn sm" disabled={!selected.size || busy} onClick={() => void act('accepted')}>
            <IconCheck size={13} /> 采纳
          </button>
          <button className="ghost-btn sm" disabled={!selected.size || busy} onClick={() => void act('rejected')}>
            <IconX size={13} /> 驳回
          </button>
          <button className="ghost-btn sm danger" disabled={!selected.size || busy} onClick={() => void act('remove')}>
            删除
          </button>
        </div>
      )}

      {notice && <div className="inbox-notice">{notice}</div>}

      <div className="inbox-list">
        {loading && <div className="inbox-empty">正在读取…</div>}
        {!loading && visible.length === 0 && (
          <div className="inbox-empty">
            {filter === 'pending'
              ? '没有待处置事项。定时任务的产物跑完后会出现在这里。'
              : '这个分类下暂时没有内容。'}
          </div>
        )}
        {visible.map((item) => {
          const open = expanded === item.id
          return (
            <div key={item.id} className={`inbox-item ${item.status} ${open ? 'open' : ''}`}>
              <div className="inbox-item-head">
                <label className="inbox-check">
                  <input type="checkbox" checked={selected.has(item.id)} onChange={() => toggleSel(item.id)} />
                </label>
                <button className="inbox-item-main" onClick={() => setExpanded(open ? null : item.id)}>
                  <span className="inbox-item-title">
                    {!item.ok && <em className="inbox-fail">失败</em>}
                    {item.title}
                  </span>
                  <span className="inbox-item-meta">
                    {item.source ? item.source + ' · ' : ''}
                    {fmtTime(item.createdAt)}
                    {' · '}
                    {STATUS_LABEL[item.status]}
                  </span>
                </button>
              </div>
              {open && <pre className="inbox-item-text">{item.text || '（无内容）'}</pre>}
            </div>
          )
        })}
      </div>
    </div>
  )
}
