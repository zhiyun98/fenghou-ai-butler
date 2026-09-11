import { useEffect, useMemo, useState } from 'react'

type Envelope<T> = { data: T }
type Agent = { id: string; name: string; status: string; currentVersion?: number }
type Device = { id: string; name: string; status: string }
type Task = {
  id: string
  agentId: string
  deviceId?: string
  agentVersion: number
  status: string
  input: { prompt?: string }
  result?: { text?: string; message?: string }
  errorCode?: string
  createdAt: string
  startedAt?: string
  completedAt?: string
}
type Approval = {
  id: string
  taskId: string
  deviceId: string
  actionType: string
  riskLevel: 'MEDIUM' | 'HIGH' | 'CRITICAL'
  description: string
  arguments: unknown
  status: string
  expiresAt: string
  createdAt: string
}
type TaskEvent = { id: string; eventType: string; summary: string; details?: unknown; occurredAt: string }

const STATUS: Record<string, string> = {
  QUEUED: '待领取', DISPATCHED: '已派发', RUNNING: '执行中',
  SUCCEEDED: '已完成', FAILED: '失败', CANCELLED: '已取消',
}

export function TaskCenterPanel({ onClose }: { onClose: () => void }) {
  const api = window.fenghou
  const [tasks, setTasks] = useState<Task[]>([])
  const [agents, setAgents] = useState<Agent[]>([])
  const [devices, setDevices] = useState<Device[]>([])
  const [approvals, setApprovals] = useState<Approval[]>([])
  const [expandedTask, setExpandedTask] = useState('')
  const [taskEvents, setTaskEvents] = useState<Record<string, TaskEvent[]>>({})
  const [agentId, setAgentId] = useState('')
  const [deviceId, setDeviceId] = useState('')
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [executing, setExecuting] = useState(false)
  const [autoExecute, setAutoExecute] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const agentNames = useMemo(() => new Map(agents.map((a) => [a.id, a.name])), [agents])

  const reload = async () => {
    if (!api) return
    const [taskResult, agentResult, deviceResult, approvalResult, executorResult] = await Promise.all([
      api.platformTasks(100), api.platformAgents(), api.platformDevices(), api.platformApprovals('PENDING', 50), api.platformExecutorStatus(),
    ]) as [Envelope<Task[]>, Envelope<Agent[]>, Envelope<Device[]>, Envelope<Approval[]>, { enabled: boolean; executing: boolean }]
    const nextAgents = (agentResult.data || []).filter((a) => a.status === 'PUBLISHED')
    const nextDevices = (deviceResult.data || []).filter((d) => d.status !== 'REVOKED')
    setTasks(taskResult.data || [])
    setAgents(nextAgents)
    setDevices(nextDevices)
    setApprovals(approvalResult.data || [])
    setAutoExecute(executorResult.enabled)
    setExecuting(executorResult.executing)
    setAgentId((current) => current || nextAgents[0]?.id || '')
    setDeviceId((current) => current || nextDevices[0]?.id || '')
  }

  const toggleEvents = async (taskId: string) => {
    if (!api) return
    if (expandedTask === taskId) { setExpandedTask(''); return }
    setExpandedTask(taskId)
    try {
      const result = await api.platformTaskEvents(taskId, 100) as Envelope<TaskEvent[]>
      setTaskEvents((current) => ({ ...current, [taskId]: result.data || [] }))
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }

  useEffect(() => {
    void reload().catch((e) => setError(e instanceof Error ? e.message : String(e)))
    const timer = window.setInterval(() => void reload().catch(() => {}), 10_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!api || !expandedTask) return
    const refreshEvents = async () => {
      const result = await api.platformTaskEvents(expandedTask, 100) as Envelope<TaskEvent[]>
      setTaskEvents((current) => ({ ...current, [expandedTask]: result.data || [] }))
    }
    void refreshEvents().catch(() => {})
    const timer = window.setInterval(() => void refreshEvents().catch(() => {}), 3_000)
    return () => window.clearInterval(timer)
  }, [api, expandedTask])

  const create = async () => {
    if (!api || !agentId || !deviceId || !prompt.trim() || busy) return
    setBusy(true); setError(''); setNotice('')
    try {
      await api.platformCreateTask({ agentId, deviceId, input: { prompt: prompt.trim() } })
      setPrompt(''); setNotice('任务已创建，等待本机领取。'); await reload()
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(false) }
  }

  const executeNext = async () => {
    if (!api || executing) return
    setExecuting(true); setError(''); setNotice('任务执行中；如出现高风险动作，请在下方审批。')
    try {
      const result = await api.platformExecuteNextTask() as { claimed?: boolean; task?: Task }
      setNotice(result.claimed ? '任务执行完成，结果已回传服务端。' : '当前没有分配给本机的待执行任务。')
      await reload()
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); await reload().catch(() => {}) }
    finally { setExecuting(false) }
  }

  const toggleAutoExecute = async () => {
    if (!api || busy) return
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await api.platformSetExecutorEnabled(!autoExecute) as { enabled: boolean }
      setAutoExecute(result.enabled)
      setNotice(result.enabled ? '自动执行已开启，本机将定时领取任务。' : '自动执行已关闭；正在执行的任务不会被强制中断。')
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(false) }
  }

  const cancel = async (task: Task) => {
    if (!api || !window.confirm('确认取消这项尚未执行的任务？')) return
    try { await api.platformCancelTask(task.id); await reload() }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }

  const retry = async (task: Task) => {
    if (!api || busy || !window.confirm('确认重新执行这项失败任务？')) return
    setBusy(true); setError(''); setNotice('')
    try { await api.platformRetryTask(task.id); setNotice('任务已重新入队。'); await reload() }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(false) }
  }

  const decide = async (approval: Approval, decision: 'APPROVE' | 'REJECT') => {
    if (!api || busy) return
    const verb = decision === 'APPROVE' ? '批准' : '拒绝'
    if (!window.confirm(`确认${verb}“${approval.description}”？\n风险等级：${approval.riskLevel}`)) return
    setBusy(true); setError(''); setNotice('')
    try {
      await api.platformDecideApproval(approval.id, decision, `由桌面执行中心${verb}`)
      setNotice(`动作申请已${verb}。`); await reload()
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(false) }
  }

  return <div className="overlay" onClick={onClose}>
    <section className="panel platform-panel task-center-panel" onClick={(e) => e.stopPropagation()}>
      <div className="panel-head"><div><h2>执行中心</h2><p>创建任务、在本机确认执行并查看云端结果</p></div><button className="icon-btn" onClick={onClose}>×</button></div>
      <div className="task-create">
        <select value={agentId} onChange={(e) => setAgentId(e.target.value)} aria-label="执行智能体">
          <option value="">选择已发布智能体</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name} · v{a.currentVersion}</option>)}
        </select>
        <select value={deviceId} onChange={(e) => setDeviceId(e.target.value)} aria-label="执行设备">
          <option value="">选择执行设备</option>{devices.map((d) => <option key={d.id} value={d.id}>{d.name} · {d.status === 'ONLINE' ? '在线' : '离线'}</option>)}
        </select>
        <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="输入要交给智能体执行的任务…" maxLength={8000} />
        <div className="platform-actions">
          <button className="send-btn sm" disabled={busy || !agentId || !deviceId || !prompt.trim()} onClick={() => void create()}>创建任务</button>
          <button className="ghost-btn sm" disabled={executing} onClick={() => void executeNext()}>{executing ? '执行中，等待结果…' : '领取并执行下一项'}</button>
          <button className="ghost-btn sm" disabled={busy} onClick={() => void reload()}>刷新</button>
          <label className="executor-toggle"><input type="checkbox" checked={autoExecute} disabled={busy} onChange={() => void toggleAutoExecute()} />自动领取</label>
        </div>
      </div>
      <p className="task-safety">任务只能使用智能体已授权的工具；读取类工具可直接执行，写入等高风险动作必须在下方逐次审批，当前不开放命令执行。</p>
      {notice && <div className="test-result ok">{notice}</div>}
      {error && <div className="test-result err">{error}</div>}
      <h3>待审批动作 <small>（{approvals.length}）</small></h3>
      <div className="platform-list approval-list">{approvals.length === 0 ? <div className="task-empty">暂无待审批动作</div> : approvals.map((approval) => <div className="approval-card" key={approval.id}>
        <div className="task-card-head"><strong>{approval.actionType}</strong><b className={`risk-badge ${approval.riskLevel.toLowerCase()}`}>{approval.riskLevel}</b></div>
        <p>{approval.description}</p>
        <details><summary>查看动作参数</summary><pre>{JSON.stringify(approval.arguments, null, 2)}</pre></details>
        <div className="task-meta"><span>有效至 {new Date(approval.expiresAt).toLocaleTimeString()}</span><span><button className="link-btn danger" disabled={busy} onClick={() => void decide(approval, 'REJECT')}>拒绝</button><button className="link-btn" disabled={busy} onClick={() => void decide(approval, 'APPROVE')}>批准</button></span></div>
      </div>)}</div>
      <h3>任务记录</h3>
      <div className="platform-list task-list">{tasks.length === 0 ? <div className="task-empty">暂无任务</div> : tasks.map((task) => <div className="task-card" key={task.id}>
        <div className="task-card-head"><strong>{agentNames.get(task.agentId) || '智能体'} · v{task.agentVersion}</strong><b className={`task-status ${task.status.toLowerCase()}`}>{STATUS[task.status] || task.status}</b></div>
        <p>{task.input?.prompt || '无任务说明'}</p>
        {task.result?.text && <div className="task-result">{task.result.text}</div>}
        {task.errorCode && <div className="task-error">{task.errorCode}：{task.result?.message || '执行失败'}</div>}
        <div className="task-meta"><span>{new Date(task.createdAt).toLocaleString()}</span><span><button className="link-btn" onClick={() => void toggleEvents(task.id)}>{expandedTask === task.id ? '收起过程' : '执行过程'}</button>{task.status === 'FAILED' && <button className="link-btn" disabled={busy} onClick={() => void retry(task)}>重新执行</button>}{['QUEUED', 'DISPATCHED', 'RUNNING'].includes(task.status) && <button className="link-btn danger" disabled={busy} onClick={() => void cancel(task)}>{task.status === 'RUNNING' ? '终止执行' : '取消'}</button>}</span></div>
        {expandedTask === task.id && <div className="task-timeline">{(taskEvents[task.id] || []).length === 0
          ? <div className="task-empty">暂无执行事件</div>
          : (taskEvents[task.id] || []).map((event) => <div className="task-event" key={event.id}>
            <i /><div><strong>{event.summary}</strong><span>{new Date(event.occurredAt).toLocaleTimeString()}</span></div>
          </div>)}</div>}
      </div>)}</div>
    </section>
  </div>
}
