import { useEffect, useState } from 'react'

type Envelope<T> = { data: T }
type Device = { id: string; name: string; status: string; lastSeenAt?: string }
type Member = { id: string; displayName: string; username: string; role: string; status: string }
type Audit = { id: string; action: string; actorType: string; result: string; occurredAt: string }

export function PlatformPanel({ onClose }: { onClose: () => void }) {
  const api = window.fenghou
  const [devices, setDevices] = useState<Device[]>([])
  const [members, setMembers] = useState<Member[]>([])
  const [audits, setAudits] = useState<Audit[]>([])
  const [invite, setInvite] = useState('')
  const [error, setError] = useState('')

  const reload = async () => {
    if (!api) return
    setError('')
    try {
      const [d, m] = await Promise.all([api.platformDevices(), api.platformMembers()]) as [Envelope<Device[]>, Envelope<Member[]>]
      setDevices(d.data || [])
      setMembers(m.data || [])
      try {
        const a = await api.platformAuditEvents(30, 0) as Envelope<Audit[]>
        setAudits(a.data || [])
      } catch { setAudits([]) }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }

  useEffect(() => { void reload() }, [])

  const createInvite = async () => {
    try {
      const result = await api?.platformCreateInvitation('MEMBER') as Envelope<{ code: string }> | undefined
      setInvite(result?.data.code || '')
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }

  return <div className="overlay" onClick={onClose}>
    <section className="panel platform-panel" onClick={(e) => e.stopPropagation()}>
      <div className="panel-head"><div><h2>平台管理</h2><p>当前空间的成员、执行节点与审计</p></div><button className="icon-btn" onClick={onClose}>×</button></div>
      <div className="platform-actions"><button className="send-btn sm" onClick={() => void createInvite()}>生成成员邀请</button><button className="ghost-btn sm" onClick={() => void reload()}>刷新</button></div>
      {invite && <div className="test-result ok">一次性邀请码：<code>{invite}</code></div>}
      {error && <div className="test-result err">{error}</div>}
      <h3>执行节点</h3>
      <div className="platform-list">{devices.map((d) => <div className="platform-row" key={d.id}><span>{d.name}</span><b>{d.status === 'ONLINE' ? '在线' : '离线'}</b></div>)}</div>
      <h3>空间成员</h3>
      <div className="platform-list">{members.map((m) => <div className="platform-row" key={m.id}><span>{m.displayName} <small>@{m.username}</small></span><b>{m.role}</b></div>)}</div>
      <h3>最近审计</h3>
      <div className="platform-list">{audits.map((a) => <div className="platform-row" key={a.id}><span>{a.action}</span><small>{new Date(a.occurredAt).toLocaleString()}</small></div>)}</div>
    </section>
  </div>
}
