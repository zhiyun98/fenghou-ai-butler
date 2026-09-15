import { useEffect, useState } from 'react'

type Envelope<T> = { data: T }
type Device = { id: string; name: string; status: string; lastSeenAt?: string }
type Member = { id: string; displayName: string; username: string; role: string; status: string }
type Audit = { id: string; action: string; actorType: string; result: string; occurredAt: string }

/** 设备推送通道（M-Stream）状态：界面据此说明「任务为什么这么快 / 这么慢才动」。 */
type StreamState = {
  configured: boolean
  enabled: boolean
  blocked: boolean
  lastEventAt: number
  lastEventName: string
  connection: { reachable: boolean; failureCount: number; nextRetryInMs: number } | null
}

/**
 * 主进程 platform:connection 的返回结构（与 app/main.cjs 保持一致）。
 * 导出去给 App.tsx 的接口声明复用 —— 这个结构同时被类型与运行时消费，
 * 写两份迟早会漂移（加 stream 字段时就漂过一次）。
 */
export type Connection = {
  reachable: boolean
  lastOkAt: number
  lastErrorAt: number
  lastError: string
  failureCount: number
  nextRetryInMs: number
  executing: boolean
  activeTasks: number
  stream: StreamState
  tuning: {
    heartbeatIntervalMs: number
    executorIntervalMs: number
    streamIdlePollMs: number
    streamIdleTimeoutMs: number
  }
}

/**
 * 把连接快照翻译成一句人话。
 *
 * 抽成纯函数是为了让「断线时到底说了什么」可读、可单独验证，
 * 而不是在 JSX 里堆一层套一层的三元表达式。
 */
export function describeConnection(c: Connection): { tone: 'ok' | 'warn'; text: string } {
  if (c.reachable) {
    const suffix = c.activeTasks > 0 ? ' · 正在执行 ' + c.activeTasks + ' 个任务' : ''
    return { tone: 'ok', text: '平台已连接' + suffix }
  }
  const seconds = Math.max(1, Math.ceil(c.nextRetryInMs / 1000))
  const reason = c.lastError ? '（' + c.lastError + '）' : ''
  return {
    tone: 'warn',
    text: '平台连接中断，第 ' + c.failureCount + ' 次重试将在 ' + seconds + ' 秒后开始' + reason,
  }
}

/**
 * 推送通道的一句话说明。
 * 它回答的是「任务为什么这么久才动」——走推送时下发即唤醒，
 * 退回轮询则要等一个兜底周期，用户有权知道现在是哪种。
 */
export function describeStream(stream: StreamState, tuning: Connection['tuning']): { tone: 'ok' | 'warn'; text: string } {
  const poll = Math.round(tuning.executorIntervalMs / 1000) + ' 秒轮询兜底'
  if (!stream.configured) return { tone: 'warn', text: '本机已关闭推送，按 ' + poll }
  if (stream.blocked) return { tone: 'warn', text: '服务端未开放推送，按 ' + poll }
  if (!stream.enabled) return { tone: 'warn', text: '推送未建立，按 ' + poll }
  if (stream.connection && !stream.connection.reachable) {
    const seconds = Math.max(1, Math.ceil(stream.connection.nextRetryInMs / 1000))
    return { tone: 'warn', text: '推送重连中（' + seconds + ' 秒后重试），期间按 ' + poll }
  }
  const last = stream.lastEventAt > 0
    ? ' · 近一次事件 ' + new Date(stream.lastEventAt).toLocaleTimeString('zh-CN', { hour12: false })
    : ''
  return { tone: 'ok', text: '推送通道已就绪，任务下发即时唤醒' + last }
}

export function PlatformPanel({ onClose }: { onClose: () => void }) {
  const api = window.fenghou
  const [devices, setDevices] = useState<Device[]>([])
  const [members, setMembers] = useState<Member[]>([])
  const [audits, setAudits] = useState<Audit[]>([])
  const [invite, setInvite] = useState('')
  const [error, setError] = useState('')
  const [role, setRole] = useState('MEMBER')
  const [connection, setConnection] = useState<Connection | null>(null)

  const reload = async () => {
    if (!api) return
    setError('')
    try {
      const [d, m, me] = await Promise.all([api.platformDevices(), api.platformMembers(), api.platformMe()]) as [Envelope<Device[]>, Envelope<Member[]>, Envelope<{ role: string }>]
      setDevices(d.data || [])
      setMembers(m.data || [])
      setRole(me.data.role)
      try {
        const a = await api.platformAuditEvents(30, 0) as Envelope<Audit[]>
        setAudits(a.data || [])
      } catch { setAudits([]) }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }

  useEffect(() => { void reload() }, [])

  // 连接状态每秒刷新：重试倒计时要走字，而失败计数与可达性变化很快，
  // 只在打开面板时取一次会让人以为界面卡住了。
  useEffect(() => {
    if (!api?.platformConnection) return
    let alive = true
    const pull = async () => {
      try {
        const next = await api.platformConnection()
        if (alive) setConnection(next)
      } catch {
        /* 面板可能在拉取途中被关闭；会话失效另有提示路径，这里不重复打扰 */
      }
    }
    void pull()
    const timer = setInterval(() => void pull(), 1000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [api])

  const createInvite = async () => {
    try {
      const result = await api?.platformCreateInvitation('MEMBER') as Envelope<{ code: string }> | undefined
      setInvite(result?.data.code || '')
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }

  const changeRole = async (member: Member) => {
    try {
      await api?.platformChangeMemberRole(member.id, member.role === 'ADMIN' ? 'MEMBER' : 'ADMIN')
      await reload()
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }

  const removeMember = async (member: Member) => {
    if (!window.confirm(`确认将 ${member.displayName} 移出当前空间？`)) return
    try { await api?.platformRemoveMember(member.id); await reload() }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }

  const revokeDevice = async (device: Device) => {
    if (!window.confirm(`确认注销设备 ${device.name}？`)) return
    try { await api?.platformRevokeDevice(device.id); await reload() }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }

  const connInfo = connection ? describeConnection(connection) : null
  const streamInfo = connection ? describeStream(connection.stream, connection.tuning) : null

  return <div className="overlay" onClick={onClose}>
    <section className="panel platform-panel" onClick={(e) => e.stopPropagation()}>
      <div className="panel-head"><div><h2>平台管理</h2><p>当前空间的成员、执行节点与审计</p></div><button className="icon-btn" onClick={onClose}>×</button></div>
      {connInfo && connection && (
        <div className={`conn-state ${connInfo.tone}`}>
          <span className="conn-dot" />
          <span>{connInfo.text}</span>
          {connection.lastOkAt > 0 && (
            <small>上次成功 {new Date(connection.lastOkAt).toLocaleTimeString('zh-CN', { hour12: false })}</small>
          )}
        </div>
      )}
      {streamInfo && (
        <div className={`conn-state ${streamInfo.tone}`}>
          <span className="conn-dot" />
          <span>{streamInfo.text}</span>
        </div>
      )}
      <div className="platform-actions"><button className="send-btn sm" onClick={() => void createInvite()}>生成成员邀请</button><button className="ghost-btn sm" onClick={() => void reload()}>刷新</button></div>
      {invite && <div className="test-result ok">一次性邀请码：<code>{invite}</code></div>}
      {error && <div className="test-result err">{error}</div>}
      <h3>执行节点</h3>
      <div className="platform-list">{devices.map((d) => <div className="platform-row" key={d.id}><span>{d.name}</span><span><b>{d.status === 'ONLINE' ? '在线' : d.status === 'REVOKED' ? '已注销' : '离线'}</b>{role === 'OWNER' && d.status !== 'REVOKED' && <button className="link-btn danger" onClick={() => void revokeDevice(d)}>注销</button>}</span></div>)}</div>
      <h3>空间成员</h3>
      <div className="platform-list">{members.map((m) => <div className="platform-row" key={m.id}><span>{m.displayName} <small>@{m.username}</small></span><span><b>{m.role}</b>{role === 'OWNER' && m.role !== 'OWNER' && <><button className="link-btn" onClick={() => void changeRole(m)}>{m.role === 'ADMIN' ? '降为成员' : '设为管理员'}</button><button className="link-btn danger" onClick={() => void removeMember(m)}>移除</button></>}</span></div>)}</div>
      <h3>最近审计</h3>
      <div className="platform-list">{audits.map((a) => <div className="platform-row" key={a.id}><span>{a.action}</span><small>{new Date(a.occurredAt).toLocaleString()}</small></div>)}</div>
    </section>
  </div>
}
