import { useEffect, useState } from 'react'

type Envelope<T> = { data: T }
type Device = { id: string; name: string; status: string; lastSeenAt?: string }
type Member = { id: string; displayName: string; username: string; role: string; status: string }
type Audit = { id: string; action: string; actorType: string; result: string; occurredAt: string }

/** 主进程 platform:connection 的返回结构（与 app/main.cjs 保持一致） */
type Connection = {
  reachable: boolean
  lastOkAt: number
  lastErrorAt: number
  lastError: string
  failureCount: number
  nextRetryInMs: number
  executing: boolean
  activeTasks: number
  tuning: { heartbeatIntervalMs: number; executorIntervalMs: number }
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
