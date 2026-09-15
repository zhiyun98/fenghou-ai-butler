import { useEffect, useState } from 'react'

export type PlatformAgent = { id: string; name: string; description: string; status: string; currentVersion?: number }
export type AgentChoice = { id: string; name: string; description: string; kind: 'builtin' | 'platform'; ready: boolean }
type Envelope<T> = { data: T }
type ToolDefinition = { name: string; description: string; risk: string; requiresApproval: boolean }

export function AgentPanel({ onClose, onChanged, builtins = [], currentAgentId, onSelect }: { onClose: () => void; onChanged: (items: PlatformAgent[]) => void; builtins?: AgentChoice[]; currentAgentId?: string; onSelect?: (item: AgentChoice) => void }) {
  const api = window.fenghou
  const [items, setItems] = useState<PlatformAgent[]>([])
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [systemPrompt, setSystemPrompt] = useState('你是一个可靠、务实的 AI 智能体。')
  const [tools, setTools] = useState<string[]>(['workspace.read'])
  const [toolCatalog, setToolCatalog] = useState<ToolDefinition[]>([])
  const [knowledge, setKnowledge] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const reload = async () => {
    const result = await api?.platformAgents() as Envelope<PlatformAgent[]> | undefined
    const next = result?.data || []
    setItems(next); onChanged(next)
  }
  useEffect(() => {
    void reload().catch((e) => setError(String(e)))
    api?.platformToolCatalog().then((result) => {
      const value = result as { tools?: ToolDefinition[] }
      setToolCatalog(value.tools || [])
    }).catch((e) => setError(String(e)))
  }, [])

  const create = async () => {
    if (!name.trim() || busy) return
    setBusy(true); setError('')
    try {
      await api?.platformCreateAgent({
        name: name.trim(), description: description.trim(), systemPrompt,
        modelConfig: { provider: 'default', model: 'default' },
        toolGrants: tools,
        knowledgeBindings: knowledge.split(',').map((v) => v.trim()).filter(Boolean),
      })
      setName(''); setDescription(''); await reload()
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(false) }
  }

  const publish = async (id: string) => { try { await api?.platformPublishAgent(id); await reload() } catch (e) { setError(String(e)) } }
  const archive = async (item: PlatformAgent) => {
    if (!window.confirm(`确认归档智能体“${item.name}”？`)) return
    try { await api?.platformArchiveAgent(item.id); await reload() } catch (e) { setError(String(e)) }
  }

  return <div className="overlay" onClick={onClose}>
    <section className="panel agent-panel" onClick={(e) => e.stopPropagation()}>
      <div className="panel-head"><div><h2>我的智能体</h2><p>创建、授权并发布可复用的智能体</p></div><button className="icon-btn" onClick={onClose}>×</button></div>
      <div className="agent-picker-grid">
        {builtins.map((item) => <button key={item.id} className={`agent-choice-card ${currentAgentId === item.id ? 'active' : ''} ${item.ready ? '' : 'off'}`} disabled={!item.ready} onClick={() => onSelect?.(item)}><b>{item.name}</b><span>{item.description}</span><em>{currentAgentId === item.id ? '使用中' : item.ready ? '使用此智能体' : '尚未启用'}</em></button>)}
        {items.filter((item) => item.status === 'PUBLISHED').map((item) => <button key={item.id} className={`agent-choice-card ${currentAgentId === item.id ? 'active' : ''}`} onClick={() => onSelect?.({ id: item.id, name: item.name, description: item.description, kind: 'platform', ready: true })}><b>{item.name}</b><span>{item.description || '平台智能体'}</span><em>{currentAgentId === item.id ? '使用中' : '使用此智能体'}</em></button>)}
      </div>
      <div className="agent-form">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="智能体名称" maxLength={120} />
        <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="用途说明" maxLength={500} />
        <textarea value={systemPrompt} onChange={(e) => setSystemPrompt(e.target.value)} placeholder="系统提示词" />
        <div className="agent-tool-picker">
          <strong>工具授权</strong>
          {toolCatalog.map((tool) => <label key={tool.name}>
            <input type="checkbox" checked={tools.includes(tool.name)} onChange={(e) => setTools((current) => e.target.checked ? [...new Set([...current, tool.name])] : current.filter((name) => name !== tool.name))} />
            <span><b>{tool.name}</b><small>{tool.description} · {tool.risk === 'READ' ? '只读' : `需审批 ${tool.risk}`}</small></span>
          </label>)}
        </div>
        <input value={knowledge} onChange={(e) => setKnowledge(e.target.value)} placeholder="知识库授权 ID，逗号分隔" />
        <button className="send-btn sm" disabled={busy || !name.trim()} onClick={() => void create()}>{busy ? '创建中…' : '创建草稿'}</button>
      </div>
      {error && <div className="test-result err">{error}</div>}
      <div className="platform-list agent-assets">{items.map((item) => <div className="platform-row" key={item.id}>
        <span><strong>{item.name}</strong><small>{item.description || '暂无说明'}</small></span>
        <span><b>{item.status === 'PUBLISHED' ? `已发布 v${item.currentVersion}` : '草稿'}</b>{item.status !== 'PUBLISHED' && <button className="link-btn" onClick={() => void publish(item.id)}>发布</button>}<button className="link-btn danger" onClick={() => void archive(item)}>归档</button></span>
      </div>)}</div>
    </section>
  </div>
}
