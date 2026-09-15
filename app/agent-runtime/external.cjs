/**
 * 外部智能体桥接运行时。
 *
 * OpenClaw / Hermes 的上游接口可能随版本变化，风候不直接耦合其内部协议，
 * 而是约定一个稳定的 OpenAI-compatible bridge：POST {endpoint}/chat/completions。
 * 外部基座可以部署在 Linux/WSL/容器中，由很薄的 bridge 转换其原生事件。
 */
function createExternalRuntime({ id, label, readSettings }) {
  if (!id || typeof readSettings !== 'function') throw new Error('外部运行时配置不完整')

  async function runCompletion(p) {
    const settings = readSettings()
    const config = settings.runtimeEndpoints && settings.runtimeEndpoints[id]
    const endpoint = String(config && config.endpoint || '').replace(/\/+$/, '')
    if (!endpoint) throw new Error(`${label} 尚未配置桥接地址，请到“能力中心”配置。`)

    const response = await fetch(endpoint + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: p.messages, model: p.model || config.model || 'default', stream: true }),
      signal: p.signal,
    })
    if (!response.ok) throw new Error(`${label} 桥接服务返回 HTTP ${response.status}`)
    if (!response.body || typeof response.body.getReader !== 'function') throw new Error(`${label} 桥接服务未返回事件流`)

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let full = ''
    const consume = (raw) => {
      const line = raw.trim()
      if (!line.startsWith('data:')) return false
      const data = line.slice(5).trim()
      if (data === '[DONE]') return true
      try {
        const packet = JSON.parse(data)
        const delta = packet.choices && packet.choices[0] && packet.choices[0].delta
        const content = delta && delta.content
        const reasoning = delta && (delta.reasoning_content || delta.reasoning)
        if (typeof content === 'string' && content) { full += content; if (p.onDelta) p.onDelta(content) }
        if (typeof reasoning === 'string' && reasoning && p.onReasoning) p.onReasoning(reasoning)
      } catch { /* 允许桥接服务发送注释或心跳 */ }
      return false
    }
    let done = false
    while (!done) {
      const part = await reader.read()
      if (part.done) break
      buffer += decoder.decode(part.value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''
      for (const line of lines) if (consume(line)) { done = true; break }
    }
    if (!done && buffer.trim()) consume(buffer)
    return full
  }

  return {
    id, label, kind: 'external',
    description: `通过风候标准桥接协议连接 ${label}，运行于独立 Linux/WSL/容器进程。`,
    capabilities: { tools: false, streaming: true, reasoning: true },
    runCompletion,
  }
}

module.exports = { createExternalRuntime }
