import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  IconAlert,
  IconCheck,
  IconCpu,
  IconListChecks,
  IconSparkles,
  IconStop,
  IconTrash,
  IconX,
} from './icons'

/**
 * 团队定义与联合会话。
 *
 * 为什么要有它：单人对答是「一个视角」，遇到需要判断的事（合同风险、
 * 方案评审、要不要做某个决定）一个视角容易漏。团队让几个不同人格的
 * 智能体**并行**看同一个问题，各自独立给结论，再由主智能体汇总。
 *
 * 🔴 三条必须让人看见的事（写在界面上，不能只写代码里）：
 *
 *   1. **成本是乘数级的**。N 个成员 = N 倍 token。所以「预估消耗」和
 *      「本次预算上限」必须**在按下运行之前**就显示出来 ——
 *      跑完才发现烧掉一大截，那是设计失误不是意外。
 *
 *   2. **必须是真并行、真隔离**。每个成员各拿一份独立上下文；
 *      甲的输出不会进到乙的判断里。否则所谓「多方独立意见」是假的。
 *
 *   3. **成员调工具仍然要审批**。联合会话不绕过审批门 ——
 *      工具授权与一次性审批照旧，这里只是把「谁来看这个问题」变成多个。
 */

export type TeamMemberRef = { id: string; name: string }

export type Team = {
  id: string
  name: string
  desc: string
  members: TeamMemberRef[]
  tokenBudget: number
  strategy: 'chair' | 'none'
  createdAt?: number
  updatedAt?: number
}

type Estimate = {
  estimated: number
  members: number
  budget: number
  overBudget: boolean
  breakdown: Array<{ agentId: string; inputTokens: number; outputTokens: number; total: number }>
}

type MemberResult = {
  agentId: string
  name: string
  ok: boolean
  text?: string
  error?: string
  skipped?: boolean
  tokensUsed?: number
}

type RunReport = {
  ok: boolean
  strategy: string
  results: MemberResult[]
  summary?: { ok: boolean; text?: string; error?: string; tokensUsed?: number } | null
  tokensUsed: number
  budget: number
  budgetReached: boolean
  skipped: number
  stopReason: string
  succeeded: number
  failed: number
}

export type AgentChoice = { id: string; name: string; desc: string; prompt?: string; ready: boolean }

/**
 * 预设团队模板。
 *
 * 它的价值在于把「哪种问题该配哪几个人」沉淀成一句话 ——
 * 新用户最大的困难不是不会用，而是**不知道该选谁**，
 * 于是随便勾两个，跑出来的东西自然没价值，他会以为「多智能体没用」。
 */
export type TeamPreset = {
  id: string
  name: string
  /** 什么时候该用它（给人看的一句话） */
  when: string
  /** 为什么是这几个人的组合 */
  desc: string
  members: { id: string; name: string }[]
  tokenBudget: number
  strategy: 'chair' | 'none'
}

const MIN_MEMBERS = 2
const MAX_MEMBERS = 8
const BUDGET_PRESETS = [
  { value: 20000, label: '2 万 · 省着用' },
  { value: 60000, label: '6 万 · 常规（推荐）' },
  { value: 150000, label: '15 万 · 深挖' },
]

/** 把 token 数说成人话 —— 精确到个位没有意义，量级才对决策有用 */
function humanTokens(n: number) {
  const v = Number(n) || 0
  if (v >= 10000) return (v / 10000).toFixed(v >= 100000 ? 0 : 1) + ' 万'
  if (v >= 1000) return (v / 1000).toFixed(1) + ' 千'
  return String(v)
}

export function TeamPanel({
  onClose,
  agents,
  onOpenRuns,
}: {
  onClose: () => void
  /** 可用的智能体清单（来自 App 的 AGENTS，主进程不认识它们） */
  agents: AgentChoice[]
  /** 打开「执行记录」。跑完一次后最想知道的就是「上次那次呢」 */
  onOpenRuns?: () => void
}) {
  const api = window.fenghou
  const [teams, setTeams] = useState<Team[]>([])
  const [activeId, setActiveId] = useState('')
  const [draftName, setDraftName] = useState('')
  const [draftMembers, setDraftMembers] = useState<string[]>([])
  const [draftBudget, setDraftBudget] = useState(60000)
  const [draftStrategy, setDraftStrategy] = useState<'chair' | 'none'>('chair')
  const [question, setQuestion] = useState('')
  const [estimate, setEstimate] = useState<Estimate | null>(null)
  const [report, setReport] = useState<RunReport | null>(null)
  const [running, setRunning] = useState(false)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  /** 预设模板 —— 解决「面对空白页不知道该选哪几个人」 */
  const [presets, setPresets] = useState<TeamPreset[]>([])

  const usableAgents = useMemo(() => agents.filter((a) => a.ready), [agents])

  const loadTeams = useCallback(async () => {
    if (!api?.teamList) {
      setNotice('当前环境不支持团队功能。')
      return
    }
    try {
      const res = (await api.teamList()) as { ok?: boolean; teams?: Team[] }
      const list = Array.isArray(res?.teams) ? res.teams : []
      setTeams(list)
      if (list.length > 0 && !activeId) selectTeam(list[0])
    } catch (e) {
      setNotice('读取团队失败：' + String((e as Error)?.message || e))
    }
  }, [api, activeId])

  useEffect(() => {
    void loadTeams()
    // 只在挂载时加载一次；切换团队不重新拉列表
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* 模板清单：把可用智能体名单一起传过去，让主进程能顺手校验
     「模板引用的成员是不是真的存在」。拿到问题时只提示、不拦 ——
     模板本身仍然可读可看，但用户点「采用」前就该知道它缺人。 */
  useEffect(() => {
    if (!api?.teamPresets) return
    let alive = true
    void (async () => {
      try {
        const res = (await api.teamPresets({
          availableAgents: usableAgents.map((a) => ({ id: a.id, name: a.name, ready: a.ready })),
        })) as { ok?: boolean; presets?: TeamPreset[]; problems?: string[] }
        if (!alive) return
        setPresets(Array.isArray(res?.presets) ? res.presets : [])
        if (res?.problems && res.problems.length > 0) {
          setNotice('有模板引用了当前不可用的智能体：' + res.problems.join('；'))
        }
      } catch {
        // 模板取不到不影响主流程 —— 用户仍可自己拼一个团队
        if (alive) setPresets([])
      }
    })()
    return () => {
      alive = false
    }
  }, [api, usableAgents])

  const selectTeam = (team: Team) => {
    setActiveId(team.id)
    setDraftName(team.name)
    setDraftMembers(team.members.map((m) => m.id))
    setDraftBudget(team.tokenBudget)
    setDraftStrategy(team.strategy)
    setReport(null)
    setEstimate(null)
    setNotice('')
  }

  const startNew = () => {
    setActiveId('')
    setDraftName('新团队')
    setDraftMembers([])
    setDraftBudget(60000)
    setDraftStrategy('chair')
    setReport(null)
    setEstimate(null)
    setNotice('')
  }

  /**
   * 采用一个模板：**只把内容填进草稿**，不保存。
   *
   * 🔴 刻意不直接存盘 —— 与「丢给助手只填输入框不自动发送」同一条原则。
   * 直接落盘等于替用户往他的团队列表里塞东西，而他可能只是想看看。
   * 填进草稿后他可以改成员、改预算，再决定要不要保存。
   */
  const usePreset = async (id: string) => {
    if (!api?.teamFromPreset) {
      // 拿不到转换结果就退回本地填（模板内容界面已经有一份）
      const hit = presets.find((p) => p.id === id)
      if (!hit) return
      setActiveId('')
      setDraftName(hit.name)
      setDraftMembers(hit.members.map((m) => m.id))
      setDraftBudget(hit.tokenBudget)
      setDraftStrategy(hit.strategy)
      setReport(null)
      setEstimate(null)
      setNotice('已填入模板内容，确认后点「保存为新团队」。')
      return
    }
    try {
      const res = (await api.teamFromPreset(id)) as { ok?: boolean; team?: Team; message?: string }
      if (!res?.ok || !res.team) {
        setNotice(res?.message || '无法采用这个模板')
        return
      }
      const t = res.team
      // 模板自带 id 已被主进程清空 —— 采用产生的是**用户自己的**团队
      setActiveId('')
      setDraftName(t.name)
      setDraftMembers(t.members.map((m) => m.id))
      setDraftBudget(t.tokenBudget)
      setDraftStrategy(t.strategy)
      setReport(null)
      setEstimate(null)
      setNotice('已按模板填好成员与预算，确认后点「保存为新团队」。')
    } catch (e) {
      setNotice('采用模板失败：' + String((e as Error)?.message || e))
    }
  }

  const toggleMember = (id: string) => {
    setDraftMembers((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id)
      if (prev.length >= MAX_MEMBERS) {
        setNotice(`单次联合会话最多 ${MAX_MEMBERS} 个成员 —— 再多成本会失控、结论也更难读`)
        return prev
      }
      setNotice('')
      return [...prev, id]
    })
  }

  const save = async () => {
    if (!api?.teamSave) return
    setBusy(true)
    setNotice('')
    try {
      const res = (await api.teamSave({
        id: activeId || undefined,
        name: draftName,
        members: draftMembers,
        tokenBudget: draftBudget,
        strategy: draftStrategy,
      })) as { ok?: boolean; message?: string; team?: Team }
      if (res?.ok && res.team) {
        setTeams((prev) => {
          const others = prev.filter((t) => t.id !== res.team!.id)
          return [res.team!, ...others]
        })
        selectTeam(res.team)
      } else {
        setNotice(res?.message || '保存失败')
      }
    } catch (e) {
      setNotice('保存失败：' + String((e as Error)?.message || e))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string) => {
    if (!api?.teamRemove) return
    try {
      const res = (await api.teamRemove(id)) as { ok?: boolean; message?: string }
      if (res?.ok) {
        setTeams((prev) => prev.filter((t) => t.id !== id))
        if (activeId === id) startNew()
      } else {
        setNotice(res?.message || '删除失败')
      }
    } catch (e) {
      setNotice('删除失败：' + String((e as Error)?.message || e))
    }
  }

  /* 预估：每次成员数或问题变化都重算 —— 让用户**当场**看见成本怎么随成员数涨。
     这是「N 倍成本」这件事最有效的呈现方式：把成员从 2 个勾到 8 个，
     数字当场翻四倍，比任何文字说明都直观。 */
  useEffect(() => {
    if (!api?.teamEstimate) return
    if (draftMembers.length < MIN_MEMBERS) {
      setEstimate(null)
      return
    }
    let alive = true
    /* 用「草稿」而不是「已保存的团队」来预估：用户勾成员的那一刻就该看到成本变化，
       不必先保存。主进程按同一套公式算，所以这里传的是原始参数不是 teamId。 */
    const payload = {
      members: draftMembers.map((id) => {
        const hit = usableAgents.find((a) => a.id === id)
        return { id, prompt: hit?.prompt || '' }
      }),
      input: question,
      tokenBudget: draftBudget,
      strategy: draftStrategy,
    }
    api
      .teamEstimate(payload)
      .then((res) => {
        if (!alive) return
        const r = res as { ok?: boolean; estimate?: Estimate }
        setEstimate(r?.ok ? r.estimate || null : null)
      })
      .catch(() => {
        if (alive) setEstimate(null)
      })
    return () => {
      alive = false
    }
  }, [api, draftMembers, question, draftBudget, draftStrategy, usableAgents])

  const run = async () => {
    if (!api?.teamRun || !activeId) {
      setNotice('请先保存团队再运行')
      return
    }
    if (!question.trim()) {
      setNotice('请先写下要让团队分析的问题')
      return
    }
    setRunning(true)
    setNotice('')
    setReport(null)
    try {
      const res = (await api.teamRun({
        teamId: activeId,
        input: question,
        availableAgents: usableAgents.map((a) => ({ id: a.id, name: a.name, prompt: a.prompt || '' })),
      })) as { ok?: boolean; report?: RunReport; message?: string; missing?: string[]; code?: string }
      if (res?.report) {
        setReport(res.report)
        if (res.missing && res.missing.length > 0) {
          setNotice(`有 ${res.missing.length} 个成员已不可用，未参与本次分析：${res.missing.join('、')}`)
        }
      } else if (res?.code === 'TOOL_SUSPENDED') {
        setNotice('有成员请求调用工具，需要你在对话里批准后才会继续。')
      } else {
        setNotice(res?.message || '运行失败')
      }
    } catch (e) {
      setNotice('运行失败：' + String((e as Error)?.message || e))
    } finally {
      setRunning(false)
    }
  }

  const editing = !!activeId
  const overBudget = !!estimate?.overBudget
  const canRun = editing && draftMembers.length >= MIN_MEMBERS && question.trim().length > 0 && !running && !overBudget

  return (
    <div className="tm-panel">
      <div className="tm-head">
        <IconSparkles size={18} />
        <div className="tm-head-text">
          <h2>联合会话</h2>
          <p>让几个不同人格的智能体并行看同一个问题，各自独立给结论，再由主持者汇总。</p>
        </div>
        <button className="icon-btn plain" onClick={onClose} title="关闭">
          <IconX size={15} />
        </button>
      </div>

      <div className="tm-disclaimer">
        <IconAlert size={13} />
        <span>
          成员<strong>并行独立</strong>分析，彼此看不到对方的结论。
          成本是<strong>乘数级</strong>的 —— N 个成员大约花 N 倍 token，所以下面是先算再跑。
          成员若要用工具，<strong>照样要你逐次批准</strong>，联合会话不绕过审批。
        </span>
      </div>

      {notice && <div className="tm-notice">{notice}</div>}

      {/* ---------- 左：模板 + 我的团队 ---------- */}
      <div className="tm-body">
        <aside className="tm-side">
          {/* 模板放在**最上面**：新用户的第一困难不是「不会用」，是「不知道该选谁」 */}
          {presets.length > 0 && (
            <div className="tm-presets">
              <div className="tm-side-head">
                <span>常用阵容</span>
                <span className="tm-side-hint">点一下填入</span>
              </div>
              <div className="tm-preset-list">
                {presets.map((preset) => (
                  <button
                    key={preset.id}
                    className="tm-preset"
                    onClick={() => void usePreset(preset.id)}
                    title={preset.desc}
                  >
                    <span className="tm-preset-name">{preset.name}</span>
                    <span className="tm-preset-when">{preset.when}</span>
                    <span className="tm-preset-members">
                      {preset.members.map((m) => m.name || m.id).join(' + ')}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="tm-side-head">
            <span>我的团队（{teams.length}）</span>
            <button className="link-btn" onClick={startNew}>新建</button>
          </div>
          {teams.length === 0 ? (
            <div className="tm-empty-sm">还没有团队。选两三个智能体，给它起个名字。</div>
          ) : (
            <div className="tm-team-list">
              {teams.map((team) => (
                <div key={team.id} className={`tm-team ${team.id === activeId ? 'active' : ''}`}>
                  <button className="tm-team-main" onClick={() => selectTeam(team)}>
                    <span className="tm-team-name">{team.name}</span>
                    <span className="tm-team-meta">
                      {team.members.length} 名成员 · {humanTokens(team.tokenBudget)} token
                    </span>
                  </button>
                  <button
                    className="icon-btn plain tm-team-del"
                    title="删除团队"
                    onClick={() => void remove(team.id)}
                  >
                    <IconTrash size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </aside>

        {/* ---------- 右：编辑与运行 ---------- */}
        <section className="tm-main">
          <div className="tm-field">
            <label className="tm-label" htmlFor="tm-name">团队名称</label>
            <input
              id="tm-name"
              className="tm-input"
              value={draftName}
              maxLength={40}
              onChange={(e) => setDraftName(e.target.value)}
              placeholder="例如：合同风险会诊"
            />
          </div>

          <div className="tm-field">
            <div className="tm-label-row">
              <span className="tm-label">
                成员（{draftMembers.length}/{MAX_MEMBERS}）
              </span>
              <span className="tm-label-hint">
                {draftMembers.length < MIN_MEMBERS
                  ? `至少选 ${MIN_MEMBERS} 个`
                  : `${draftMembers.length} 个成员 ≈ ${draftMembers.length} 倍成本`}
              </span>
            </div>
            <div className="tm-agent-grid">
              {usableAgents.map((agent) => {
                const on = draftMembers.includes(agent.id)
                return (
                  <button
                    key={agent.id}
                    className={`tm-agent ${on ? 'on' : ''}`}
                    onClick={() => toggleMember(agent.id)}
                    aria-pressed={on}
                  >
                    <span className="tm-agent-check">{on ? <IconCheck size={12} /> : null}</span>
                    <span className="tm-agent-main">
                      <span className="tm-agent-name">{agent.name}</span>
                      <span className="tm-agent-desc">{agent.desc}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="tm-field">
            <span className="tm-label">汇总方式</span>
            <div className="tm-strategy">
              <button
                className={`tm-choice ${draftStrategy === 'chair' ? 'on' : ''}`}
                onClick={() => setDraftStrategy('chair')}
              >
                <IconCpu size={14} />
                <span>
                  <strong>主持者汇总</strong>
                  <em>另花一次调用，把分歧和共识理出来</em>
                </span>
              </button>
              <button
                className={`tm-choice ${draftStrategy === 'none' ? 'on' : ''}`}
                onClick={() => setDraftStrategy('none')}
              >
                <IconListChecks size={14} />
                <span>
                  <strong>只并列展示</strong>
                  <em>不汇总，省一次调用，由你自己看</em>
                </span>
              </button>
            </div>
          </div>

          <div className="tm-field">
            <span className="tm-label">本次预算上限</span>
            <div className="tm-budget-row">
              {BUDGET_PRESETS.map((preset) => (
                <button
                  key={preset.value}
                  className={`tm-budget ${draftBudget === preset.value ? 'on' : ''}`}
                  onClick={() => setDraftBudget(preset.value)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <p className="tm-field-note">
              超过这个数就停下。它是<strong>刹车不是配额</strong> —— 正常用完不会碰到。
            </p>
          </div>

          {/* 预估始终显示，且明确说是「预估」——
              夸大确定性的界面会让人基于错误预期做决定 */}
          {estimate && (
            <div className={`tm-estimate ${overBudget ? 'over' : ''}`}>
              <span className="tm-estimate-num">≈ {humanTokens(estimate.estimated)} token</span>
              <span className="tm-estimate-detail">
                {estimate.members} 个成员 · 上限 {humanTokens(estimate.budget)}
              </span>
              {overBudget && (
                <span className="tm-estimate-warn">
                  超出预算 —— 减几个成员，或调高上限
                </span>
              )}
            </div>
          )}

          <div className="tm-field">
            <label className="tm-label" htmlFor="tm-q">要让团队分析什么</label>
            <textarea
              id="tm-q"
              className="tm-textarea"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              rows={3}
              placeholder="写清背景与你要的产出。例如：这是对方的合作协议，帮我看三个最主要的风险点，并各给一个应对建议。"
            />
          </div>

          <div className="tm-foot">
            <button className="ghost-btn" onClick={() => void save()} disabled={busy}>
              {editing ? '保存修改' : '保存为新团队'}
            </button>
            <button className="send-btn" onClick={() => void run()} disabled={!canRun}>
              <IconSparkles size={14} />
              {running ? '分析中…' : `让 ${draftMembers.length} 个成员分析`}
            </button>
            {running && (
              <button className="ghost-btn" onClick={() => void api?.teamCancel?.(activeId)}>
                <IconStop size={13} />
                取消
              </button>
            )}
          </div>
          {!editing && draftMembers.length >= MIN_MEMBERS && (
            <p className="tm-foot-hint">运行前请先保存团队 —— 定义要落盘才能复现这次分析。</p>
          )}
        </section>
      </div>

      {/* ---------- 结果 ---------- */}
      {report && (
        <div className="tm-report">
          <div className="tm-report-head">
            <span className="tm-report-title">本次结果</span>
            <span className="tm-report-meta">
              成功 {report.succeeded} / {report.results.length} ·
              实际消耗 ≈ {humanTokens(report.tokensUsed)} token
            </span>
            {onOpenRuns && (
              <button className="ghost-btn sm" onClick={onOpenRuns} title="查看历次记录与消耗">
                执行记录
              </button>
            )}
          </div>

          {report.skipped > 0 && (
            <div className="tm-warn-inline">
              <IconAlert size={13} />
              <span>
                有 <strong>{report.skipped}</strong> 个成员<strong>没有跑</strong>：
                预算到顶了。也就是说这次的实际视角比你以为的少。
              </span>
            </div>
          )}
          {report.budgetReached && (
            <div className="tm-warn-inline">
              <IconAlert size={13} />
              <span>已触及本次 token 上限，后续步骤已停止。</span>
            </div>
          )}

          {report.summary?.ok && report.summary.text && (
            <div className="tm-summary">
              <div className="tm-summary-title">
                <IconCpu size={13} />
                主持者汇总
              </div>
              <pre className="tm-summary-text">{report.summary.text}</pre>
            </div>
          )}
          {report.summary && !report.summary.ok && (
            <div className="tm-warn-inline">
              <IconAlert size={13} />
              <span>汇总未成功（{report.summary.error}）—— 下面各成员的结论仍然有效。</span>
            </div>
          )}

          <div className="tm-results">
            {report.results.map((item) => (
              <div key={item.agentId} className={`tm-result ${item.ok ? '' : 'bad'}`}>
                <div className="tm-result-head">
                  <span className="tm-result-name">{item.name || item.agentId}</span>
                  <span className={`tm-result-badge ${item.ok ? 'ok' : 'bad'}`}>
                    {item.ok ? `≈${humanTokens(item.tokensUsed || 0)}` : item.skipped ? '未运行' : '未成功'}
                  </span>
                </div>
                {item.ok ? (
                  <pre className="tm-result-text">{item.text}</pre>
                ) : (
                  <p className="tm-result-error">{item.error}</p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
