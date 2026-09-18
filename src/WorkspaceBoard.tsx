import { useEffect, useMemo, useState } from 'react'

/**
 * 工作空间 · 空间动态看板（阶段一第 4 项基础版）
 *
 * 只读聚合：把已有的任务 / 审批 / 智能体 / 设备数据压成一屏，
 * 回答四个问题 —— 谁在跑、产出什么、有什么在等我、什么失败了。
 * 这里不做任何写操作：审批与执行仍然只能在会话与任务中心里进行。
 */

type Envelope<T> = { data: T }

type Agent = { id: string; name: string; status: string }
type Device = { id: string; name: string; status: string }
type Task = {
  id: string
  agentId: string
  deviceId?: string
  status: string
  input: { prompt?: string }
  result?: { text?: string }
  errorCode?: string
  createdAt: string
  completedAt?: string
}
type Approval = {
  id: string
  taskId: string
  actionType: string
  riskLevel: string
  description: string
  createdAt: string
}

const STATUS: Record<string, string> = {
  QUEUED: '待领取',
  DISPATCHED: '已派发',
  RUNNING: '执行中',
  SUCCEEDED: '已完成',
  FAILED: '失败',
  CANCELLED: '已取消',
}

const RISK: Record<string, string> = { MEDIUM: '中危', HIGH: '高危', CRITICAL: '严重' }

function timeAgo(iso?: string) {
  if (!iso) return ''
  const at = new Date(iso).getTime()
  if (!Number.isFinite(at)) return ''
  const minutes = Math.round((Date.now() - at) / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  return `${Math.round(hours / 24)} 天前`
}

/** 任务的一句话摘要：有结果就摘结果，没有就摘原始指令。 */
function brief(task: Task) {
  const raw = task.result?.text || task.input?.prompt || ''
  const text = raw.replace(/\s+/g, ' ').trim()
  return text.length > 88 ? text.slice(0, 88) + '…' : text
}

export function WorkspaceBoard({ onManage }: { onManage: () => void }) {
  const api = window.fenghou
  const [tasks, setTasks] = useState<Task[]>([])
  const [agents, setAgents] = useState<Agent[]>([])
  const [devices, setDevices] = useState<Device[]>([])
  const [approvals, setApprovals] = useState<Approval[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  const reload = async () => {
    if (!api) {
      setError('平台通道不可用：请用桌面应用运行（npm run app）。')
      setLoading(false)
      return
    }
    const [taskResult, agentResult, deviceResult, approvalResult] = await Promise.all([
      api.platformTasks(100),
      api.platformAgents(),
      api.platformDevices(),
      api.platformApprovals('PENDING', 50),
    ]) as [Envelope<Task[]>, Envelope<Agent[]>, Envelope<Device[]>, Envelope<Approval[]>]
    setTasks(taskResult.data || [])
    setAgents(agentResult.data || [])
    setDevices(deviceResult.data || [])
    setApprovals(approvalResult.data || [])
    setError('')
    setLoading(false)
  }

  useEffect(() => {
    void reload().catch((e) => {
      setError(e instanceof Error ? e.message : String(e))
      setLoading(false)
    })
    // 任务状态变化不推给这一页，用轮询兜住；10 秒足够跟手，也不至于刷接口。
    const timer = window.setInterval(() => void reload().catch(() => {}), 10_000)
    return () => window.clearInterval(timer)
  }, [])

  const agentName = useMemo(() => new Map(agents.map((a) => [a.id, a.name])), [agents])
  const deviceName = useMemo(() => new Map(devices.map((d) => [d.id, d.name])), [devices])

  const running = tasks.filter((t) => t.status === 'RUNNING' || t.status === 'DISPATCHED')
  const succeeded = tasks.filter((t) => t.status === 'SUCCEEDED')
  const failed = tasks.filter((t) => t.status === 'FAILED')

  const stats = [
    { label: '正在执行', value: running.length, tone: 'run' },
    { label: '待我审批', value: approvals.length, tone: 'wait' },
    { label: '最近完成', value: succeeded.length, tone: 'ok' },
    { label: '失败', value: failed.length, tone: 'err' },
  ]

  return (
    <section className="workspace-page ws-board">
      <div className="workspace-page-head">
        <div>
          <h2>工作空间</h2>
          <p>空间动态：谁在跑任务、产出了什么、有什么在等你</p>
        </div>
        <div className="ws-board-actions">
          <button className="ghost-btn sm" onClick={() => void reload().catch(() => {})}>刷新</button>
          <button className="ghost-btn sm" onClick={onManage}>成员与设备</button>
        </div>
      </div>

      {error && <div className="banner warn-banner"><span>{error}</span></div>}

      <div className="ws-stats">
        {stats.map((item) => (
          <div key={item.label} className={`ws-stat ${item.tone}`}>
            <strong>{item.value}</strong>
            <span>{item.label}</span>
          </div>
        ))}
      </div>

      {loading && <p className="ws-empty">正在读取空间动态…</p>}

      {!loading && (
        <>
          <section className="ws-section">
            <h3>待我审批</h3>
            {approvals.length === 0 ? (
              <p className="ws-empty">没有等待你确认的动作。</p>
            ) : (
              <div className="ws-list">
                {approvals.map((item) => (
                  <div key={item.id} className="ws-row">
                    <div className="ws-main">
                      <strong>{item.actionType}</strong>
                      <span>{item.description}</span>
                    </div>
                    <div className="ws-meta">
                      <span className={`ws-tag risk-${item.riskLevel.toLowerCase()}`}>
                        {RISK[item.riskLevel] || item.riskLevel}
                      </span>
                      <small>{timeAgo(item.createdAt)}</small>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="ws-section">
            <h3>正在执行</h3>
            {running.length === 0 ? (
              <p className="ws-empty">当前没有在跑的任务。</p>
            ) : (
              <div className="ws-list">
                {running.map((task) => (
                  <div key={task.id} className="ws-row">
                    <div className="ws-main">
                      <strong>{agentName.get(task.agentId) || '未知智能体'}</strong>
                      <span>{brief(task) || '（无指令摘要）'}</span>
                    </div>
                    <div className="ws-meta">
                      <span className="ws-tag">{deviceName.get(task.deviceId || '') || '未指定设备'}</span>
                      <span className="ws-tag">{STATUS[task.status] || task.status}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="ws-section">
            <h3>最近产出</h3>
            {succeeded.length === 0 ? (
              <p className="ws-empty">还没有已完成的产出。</p>
            ) : (
              <div className="ws-list">
                {succeeded.slice(0, 6).map((task) => (
                  <div key={task.id} className="ws-row">
                    <div className="ws-main">
                      <strong>{agentName.get(task.agentId) || '未知智能体'}</strong>
                      <span>{brief(task) || '（无结果摘要）'}</span>
                    </div>
                    <div className="ws-meta">
                      <small>{timeAgo(task.completedAt || task.createdAt)}</small>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="ws-section">
            <h3>失败</h3>
            {failed.length === 0 ? (
              <p className="ws-empty">最近没有失败的任务。</p>
            ) : (
              <div className="ws-list">
                {failed.slice(0, 6).map((task) => (
                  <div key={task.id} className="ws-row">
                    <div className="ws-main">
                      <strong>{task.errorCode || '执行失败'}</strong>
                      <span>{brief(task) || '（无摘要）'}</span>
                    </div>
                    <div className="ws-meta">
                      <span className="ws-tag">{agentName.get(task.agentId) || '未知智能体'}</span>
                      <small>{timeAgo(task.completedAt || task.createdAt)}</small>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </section>
  )
}
