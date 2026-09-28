import { useCallback, useEffect, useMemo, useState } from 'react'
import { IconAlert, IconListChecks, IconSearch, IconTrash, IconX } from './icons'

/**
 * 联合会话的历史记录。
 *
 * 为什么要有它：跑一次联合会话要花 N 倍 token，结论也有价值。此前它**只活在
 * 内存里** —— 关掉面板、切个团队、重启应用就没了，钱白花了。
 * 这个视图把「跑过什么、花了多少、谁说了什么」摆出来，供回看与对比。
 *
 * ⚠️ 诚实边界（界面上也写明）：
 *   这里**全是只读记录** —— 不跑模型、不调工具、不重试。
 *   「按这条记录再跑一次」不是这里能干的事，它必须回到联合会话页，
 *   走成本预估闸门与审批门。所以这个视图刻意**不做**「重跑」按钮。
 */

/** 单条成员结果（与 orchestrator 的 results[i] 对齐） */
export type TeamRunResult = {
  agentId: string
  name: string
  ok: boolean
  text?: string
  error?: string
  skipped?: boolean
  tokensUsed?: number
}

export type TeamRunSummary = { ok: boolean; text?: string; error?: string; tokensUsed?: number }

export type TeamRun = {
  id: string
  teamId: string
  teamName: string
  input: string
  ok: boolean
  results: TeamRunResult[]
  summary: TeamRunSummary | null
  tokensUsed: number
  budget: number
  budgetReached: boolean
  skipped: number
  stopReason: string
  succeeded: number
  failed: number
  conversationId: string | null
  createdAt: number
}

/** 把 token 数说成人话 —— 精确到个位没有意义，量级才对决策有用 */
function humanTokens(n: number) {
  const v = Number(n) || 0
  if (v >= 10000) return (v / 10000).toFixed(v >= 100000 ? 0 : 1) + ' 万'
  if (v >= 1000) return (v / 1000).toFixed(1) + ' 千'
  return String(v)
}

function fmtFull(ms: number) {
  const d = new Date(ms)
  const p = (n: number) => (n < 10 ? '0' + n : '' + n)
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 停止原因。空串是正常跑完，不显示 —— 显示「正常完成」是噪音 */
const STOP_LABEL: Record<string, string> = {
  TOKEN_BUDGET_REACHED: 'token 预算到顶',
  NO_MEMBER_SUCCEEDED: '没有成员给出结果',
}

export function TeamRunPanel({
  onClose,
  onOpenConversation,
  onChanged,
}: {
  onClose: () => void
  /** 跳到对应会话（会话里存着完整对话流水）。不可用时按钮不渲染。 */
  onOpenConversation?: (conversationId: string) => void
  /** 记录数变化时通知外层刷新侧栏角标（删除/清空后角标不能停在旧值） */
  onChanged?: () => void
}) {
  const api = window.fenghou
  const [runs, setRuns] = useState<TeamRun[]>([])
  const [loading, setLoading] = useState(true)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [teamFilter, setTeamFilter] = useState('')
  const [keyword, setKeyword] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  const reload = useCallback(async () => {
    if (!api?.teamRuns) {
      setLoading(false)
      setNotice('当前环境不支持执行记录。')
      return
    }
    try {
      const res = (await api.teamRuns()) as { ok?: boolean; runs?: TeamRun[] }
      setRuns(Array.isArray(res?.runs) ? res.runs : [])
    } catch (e) {
      /* 读取失败时保持旧列表，不把界面清空 */
      setNotice('读取记录失败：' + String((e as Error)?.message || e))
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => {
    void reload()
  }, [reload])

  /* 团队筛选项从**已有记录**里推出来：没有记录的团队列出来也没意义，
     而且用户删掉团队后旧记录仍在（记录是历史，不该跟着配置一起消失）。 */
  const teamOptions = useMemo(() => {
    const seen = new Map<string, string>()
    for (const r of runs) {
      if (r.teamId && !seen.has(r.teamId)) seen.set(r.teamId, r.teamName)
    }
    return Array.from(seen.entries()).map(([id, name]) => ({ id, name }))
  }, [runs])

  /** 累计消耗 —— 这是这个视图最值钱的数字 */
  const totalTokens = useMemo(() => runs.reduce((n, r) => n + (Number(r.tokensUsed) || 0), 0), [runs])

  const visible = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    return runs.filter((r) => {
      if (teamFilter && r.teamId !== teamFilter) return false
      if (!kw) return true
      // 关键词同时搜「问题」与「成员姓名」：想找「上次那个合同的事」两种都能命中
      const hay = (r.input + ' ' + r.results.map((x) => x.name).join(' ')).toLowerCase()
      return hay.includes(kw)
    })
  }, [runs, teamFilter, keyword])

  const toggleSel = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const act = async (kind: 'remove' | 'clear') => {
    if (busy) return
    setBusy(true)
    setNotice('')
    try {
      if (kind === 'remove') {
        const ids = [...selected].filter((id) => visible.some((r) => r.id === id))
        if (!ids.length) return
        await api?.teamRunRemove(ids)
        setSelected(new Set())
        setNotice(`已删除 ${ids.length} 条记录`)
      } else {
        if (!runs.length) return
        await api?.teamRunClear()
        setSelected(new Set())
        setNotice(`已清空 ${runs.length} 条记录`)
      }
      await reload()
      onChanged?.()
    } catch (e) {
      setNotice('操作失败：' + String((e as Error)?.message || e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="tr-panel" data-total={runs.length}>
      <div className="tr-head">
        <IconListChecks size={18} />
        <div className="tr-head-text">
          <h2>执行记录</h2>
          <p>
            每次联合会话跑完的结果都在这里，可以回看和对比。
            {runs.length > 0 ? ` 共 ${runs.length} 次，累计 ≈ ${humanTokens(totalTokens)} token。` : ' 还没有跑过。'}
          </p>
        </div>
        <button className="icon-btn plain" onClick={onClose} title="关闭">
          <IconX size={15} />
        </button>
      </div>

      <div className="tr-disclaimer">
        <IconAlert size={13} />
        <span>
          这里是<strong>只读记录</strong> —— 不会重跑、不会调工具。
          想按老问题再跑一次，请回到联合会话页，那里有成本预估和审批门。
        </span>
      </div>

      {runs.length > 0 && (
        <div className="tr-filters">
          <label className="tr-search">
            <IconSearch size={13} />
            <input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜问题或成员名"
            />
          </label>
          {teamOptions.length > 1 && (
            <select
              className="tr-team-filter"
              value={teamFilter}
              onChange={(e) => setTeamFilter(e.target.value)}
            >
              <option value="">全部团队</option>
              {teamOptions.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          )}
          <div className="spacer" />
          <span className="tr-count">{visible.length}/{runs.length}</span>
          <button className="ghost-btn sm" disabled={!selected.size || busy} onClick={() => void act('remove')}>
            <IconTrash size={12} /> 删除选中
          </button>
          <button className="ghost-btn sm danger" disabled={busy} onClick={() => void act('clear')}>
            清空
          </button>
        </div>
      )}

      {notice && <div className="tr-notice">{notice}</div>}

      <div className="tr-list">
        {loading && <div className="tr-empty">正在读取…</div>}
        {!loading && runs.length === 0 && (
          <div className="tr-empty">
            还没有执行记录。在「联合会话」里跑一次，结果会自动落到这里。
          </div>
        )}
        {!loading && runs.length > 0 && visible.length === 0 && (
          <div className="tr-empty">没有符合筛选条件的记录。</div>
        )}

        {visible.map((run) => {
          const open = expanded === run.id
          const stop = STOP_LABEL[run.stopReason] || ''
          return (
            <div key={run.id} className={`tr-item ${run.ok ? '' : 'bad'} ${open ? 'open' : ''}`}>
              <div className="tr-item-head">
                <label className="tr-check">
                  <input type="checkbox" checked={selected.has(run.id)} onChange={() => toggleSel(run.id)} />
                </label>
                <button className="tr-item-main" onClick={() => setExpanded(open ? null : run.id)}>
                  <span className="tr-item-title">
                    {!run.ok && <em className="tr-fail">失败</em>}
                    {run.input || '（没有问题正文）'}
                  </span>
                  <span className="tr-item-meta">
                    <span className="tr-team-tag">{run.teamName}</span>
                    <span>{fmtFull(run.createdAt)}</span>
                    <span>
                      成功 {run.succeeded}/{run.results.length} · ≈{humanTokens(run.tokensUsed)} token
                    </span>
                    {stop && <span className="tr-stop">{stop}</span>}
                  </span>
                </button>
              </div>

              {open && (
                <div className="tr-detail">
                  {(run.skipped > 0 || run.budgetReached) && (
                    <div className="tr-warn">
                      <IconAlert size={12} />
                      <span>
                        {run.skipped > 0 ? `有 ${run.skipped} 个成员**没有跑**（预算到顶）。` : ''}
                        {run.budgetReached ? ' 已触及本次 token 上限。' : ''}
                      </span>
                    </div>
                  )}

                  <div className="tr-question">
                    <span className="tr-section-label">当时问的是</span>
                    <pre className="tr-question-text">{run.input || '（无）'}</pre>
                  </div>

                  {run.summary?.ok && run.summary.text && (
                    <div className="tr-summary">
                      <span className="tr-section-label">主持者汇总</span>
                      <pre className="tr-summary-text">{run.summary.text}</pre>
                    </div>
                  )}
                  {run.summary && !run.summary.ok && (
                    <div className="tr-warn">
                      <IconAlert size={12} />
                      <span>汇总未成功（{run.summary.error}）—— 各成员结论仍然有效。</span>
                    </div>
                  )}

                  <div className="tr-results">
                    {run.results.map((item) => (
                      <div key={item.agentId} className={`tr-result ${item.ok ? '' : 'bad'}`}>
                        <div className="tr-result-head">
                          <span className="tr-result-name">{item.name || item.agentId}</span>
                          <span className={`tr-result-badge ${item.ok ? 'ok' : 'bad'}`}>
                            {item.ok
                              ? `≈${humanTokens(item.tokensUsed || 0)}`
                              : item.skipped
                                ? '未运行'
                                : '未成功'}
                          </span>
                        </div>
                        {item.ok ? (
                          <pre className="tr-result-text">{item.text}</pre>
                        ) : (
                          <p className="tr-result-error">{item.error}</p>
                        )}
                      </div>
                    ))}
                  </div>

                  {run.conversationId && onOpenConversation && (
                    <div className="tr-detail-foot">
                      <button
                        className="ghost-btn sm"
                        onClick={() => onOpenConversation(run.conversationId as string)}
                      >
                        在会话里打开
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
