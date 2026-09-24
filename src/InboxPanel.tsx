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

/**
 * 待批动作：后台作业跑到工具调用处停下来，把「想做什么」摆在这里等老板点头。
 * 它与收件箱条目是两回事 —— 批准它**会真的执行动作**，所以要单独摆在最上面。
 */
interface ApprovalItem {
  id: string
  jobId: string | null
  tool: string
  fingerprint: string
  risk: string
  reason: string
  argsPreview: string
  status: string
  createdAt: number
  expiresAt: number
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
  const [approvals, setApprovals] = useState<ApprovalItem[]>([])
  const [apprSelected, setApprSelected] = useState<Set<string>>(new Set())

  const loadApprovals = useCallback(async () => {
    const api = window.fenghou
    if (!api?.approvalsList) return
    try {
      const r = (await api.approvalsList()) as ApprovalItem[]
      setApprovals(Array.isArray(r) ? r : [])
    } catch {
      /* 读取失败时保持旧列表，不把界面清空 */
    }
  }, [])

  useEffect(() => {
    void loadApprovals()
  }, [loadApprovals])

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

  /**
   * 处置待批动作。
   * ⚠️ 与下面的「采纳」不同：这里的批准**会让作业真的执行那个动作**。
   * 之所以安全，是因为批的是「这一次、这些参数」（指纹绑定 + 一次性 + 会过期），
   * 执行前主进程还会再校验一遍指纹 —— 不是给作业发一张万能通行证。
   */
  const decideApprovals = async (kind: 'approve' | 'reject') => {
    const ids = [...apprSelected]
    if (!ids.length || busy) return
    setBusy(true)
    setNotice('')
    try {
      await window.fenghou?.approvalsDecide(ids, kind)
      setApprSelected(new Set())
      setNotice(
        kind === 'approve'
          ? `已批准 ${ids.length} 个动作，作业会从断点接着跑`
          : `已驳回 ${ids.length} 个动作，作业保持挂起`,
      )
      await loadApprovals()
      await reload()
      onChanged?.()
    } catch (e) {
      setNotice('操作失败：' + String((e as Error)?.message || e))
    } finally {
      setBusy(false)
    }
  }

  const toggleAppr = (id: string) => {
    setApprSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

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
          产物区的采纳 / 驳回<strong>只是标记</strong>，不会执行任何动作（不写文件、不发消息、不调工具）。
          真正会动到东西的，是下面「待批动作」里的批准。
        </span>
      </div>

      {/* 待批动作：作业正卡在这里等老板点头 —— 比产物更紧急，所以摆在前面 */}
      {approvals.length > 0 && (
        <div className="appr-block">
          <div className="appr-head">
            <IconAlert size={14} />
            <span className="appr-title">待批动作 {approvals.length}</span>
            <div className="spacer" />
            <button className="ghost-btn sm" disabled={!apprSelected.size || busy} onClick={() => void decideApprovals('approve')}>
              <IconCheck size={13} /> 批准
            </button>
            <button className="ghost-btn sm danger" disabled={!apprSelected.size || busy} onClick={() => void decideApprovals('reject')}>
              <IconX size={13} /> 驳回
            </button>
          </div>
          <p className="appr-hint">
            作业跑到这些动作前停下了。批准后它才会执行，并从断点接着跑完 ——
            批的是<strong>这一次、这些参数</strong>，换参数就要重新批。
          </p>
          {approvals.map((item) => (
            <label className="appr-item" key={item.id}>
              <input type="checkbox" checked={apprSelected.has(item.id)} onChange={() => toggleAppr(item.id)} />
              <span className="appr-item-main">
                <span className="appr-tool">{item.tool}</span>
                <span className="appr-args">{item.argsPreview || '（无参数）'}</span>
                <span className="appr-meta">
                  {item.reason ? item.reason + ' · ' : ''}
                  {fmtTime(item.createdAt)} 发起 · {fmtTime(item.expiresAt)} 过期
                </span>
              </span>
            </label>
          ))}
        </div>
      )}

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
