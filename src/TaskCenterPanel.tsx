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

const STATUS: Record<string, string> = {
  QUEUED: '待领取', DISPATCHED: '已派发', RUNNING: '执行中',
  SUCCEEDED: '已完成', FAILED: '失败', CANCELLED: '已取消',
}

export function TaskCenterPanel({ onClose }: { onClose: () => void }) {
  const api = window.fenghou
  const [tasks, setTasks] = useState<Task[]>([])
  const [agents, setAgents] = useState<Agent[]>([])
  const [devices, setDevices] = useState<Device[]>([])
  const [agentId, setAgentId] = useState('')
  const [deviceId, setDeviceId] = useState('')
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const agentNames = useMemo(() => new Map(agents.map((a) => [a.id, a.name])), [agents])

  const reload = async () => {
    if (!api) return
    const [taskResult, agentResult, deviceResult] = await Promise.all([
      api.platformTasks(100), api.platformAgents(), api.platformDevices(),
    ]) as [Envelope<Task[]>, Envelope<Agent[]>, Envelope<Device[]>]
    const nextAgents = (agentResult.data || []).filter((a) => a.status === 'PUBLISHED')
    const nextDevices = (deviceResult.data || []).filter((d) => d.status !== 'REVOKED')
    setTasks(taskResult.data || [])
    setAgents(nextAgents)
    setDevices(nextDevices)
    setAgentId((current) => current || nextAgents[0]?.id || '')
    setDeviceId((current) => current || nextDevices[0]?.id || '')
  }

  useEffect(() => {
    void reload().catch((e) => setError(e instanceof Error ? e.message : String(e)))
    const timer = window.setInterval(() => void reload().catch(() => {}), 10_000)
    return () => window.clearInterval(timer)
  }, [])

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
    if (!api || busy) return
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await api.platformExecuteNextTask() as { claimed?: boolean; task?: Task }
      setNotice(result.claimed ? '任务执行完成，结果已回传服务端。' : '当前没有分配给本机的待执行任务。')
      await reload()
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); await reload().catch(() => {}) }
    finally { setBusy(false) }
  }

  const cancel = async (task: Task) => {
    if (!api || !window.confirm('确认取消这项尚未执行的任务？')) return
    try { await api.platformCancelTask(task.id); await reload() }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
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
          <button className="ghost-btn sm" disabled={busy} onClick={() => void executeNext()}>{busy ? '处理中…' : '领取并执行下一项'}</button>
          <button className="ghost-btn sm" disabled={busy} onClick={() => void reload()}>刷新</button>
        </div>
      </div>
      <p className="task-safety">当前云端任务只允许模型推理，不会自动读取文件、写入磁盘或执行命令。</p>
      {notice && <div className="test-result ok">{notice}</div>}
      {error && <div className="test-result err">{error}</div>}
      <div className="platform-list task-list">{tasks.length === 0 ? <div className="task-empty">暂无任务</div> : tasks.map((task) => <div className="task-card" key={task.id}>
        <div className="task-card-head"><strong>{agentNames.get(task.agentId) || '智能体'} · v{task.agentVersion}</strong><b className={`task-status ${task.status.toLowerCase()}`}>{STATUS[task.status] || task.status}</b></div>
        <p>{task.input?.prompt || '无任务说明'}</p>
        {task.result?.text && <div className="task-result">{task.result.text}</div>}
        {task.errorCode && <div className="task-error">{task.errorCode}：{task.result?.message || '执行失败'}</div>}
        <div className="task-meta"><span>{new Date(task.createdAt).toLocaleString()}</span>{['QUEUED', 'DISPATCHED'].includes(task.status) && <button className="link-btn danger" onClick={() => void cancel(task)}>取消</button>}</div>
      </div>)}</div>
    </section>
  </div>
}
