/**
 * 外部智能体桥接运行时（OpenClaw / Hermes 等「远程执行器」）。
 *
 * 风候不直接耦合基座内部协议，而是约定一个稳定的 OpenAI-compatible bridge：
 *   POST {endpoint}/chat/completions（SSE + data: [DONE]）。
 * 基座可部署在 Linux / WSL / 容器里，由很薄的 bridge 转换其原生事件。
 *
 * 工具回路：当调用方传入 `tools` 时，本运行时**按 OpenAI 协议声明 tools + tool_choice:auto**，
 * 并实现了「解析 tool_calls → 交 executeTool → 多轮收敛」的完整回路 —— 与 native.cjs 同构。
 * 这样，**凡是会把 tool_calls 回传给我们执行的基座**，其工具调用都会回到风候的授权 / 入参校验 /
 * 一次性审批门（见 test/external-bridge-integration.test.cjs 真 socket 验证）。
 *
 * ⚠️ 关键边界（2026-09-18 实测，见 ADR-0003「关键更正」）：
 * OpenClaw 与 Hermes 的 /v1/chat/completions 是「远程执行器」—— 它们把我们的 tools 转发给上游、
 * 却在自己的 agent 循环里服务端执行，**从不把 tool_calls 回传给我们**。因此对上述两基座，本回路
 * 永不触发，工具在基座侧带终端权限执行、风候看不到调用，审批门结构性保不住。这属于基座侧设计，
 * 不是 bridge 的缺陷；bridge 侧（本文件）的回路本身已可本地验证、全绿。
 * 接这两基座须改用「隔离运行 + UI 标注工具在风候审批门外」的信任模型（ADR-0003 选项 2）。
 *
 * 关于 executeTool 的一条硬约定（与 native 一致）：由调用方提供，本运行时只负责把模型
 * 「想调什么」解析出来并转交，不判断「能不能调」。授权、入参校验、一次性审批都在风候这一侧。
 */
function createExternalRuntime({ id, label, readSettings }) {
  if (!id || typeof readSettings !== 'function') throw new Error('外部运行时配置不完整')

  async function runCompletion(p) {
    const settings = readSettings()
    const config = settings.runtimeEndpoints && settings.runtimeEndpoints[id]
    const endpoint = String(config && config.endpoint || '').replace(/\/+$/, '')
    if (!endpoint) throw new Error(`${label} 尚未配置桥接地址，请到“能力中心”配置。`)

    const apiKey = config && config.apiKey
    const model = p.model || (config && config.model) || 'default'
    const headers = { 'Content-Type': 'application/json' }
    // Hermes 强制 Bearer（API_SERVER_KEY，关不掉）；OpenClaw 关回环鉴权时零改动对接 ——
    // 填了 apiKey 就带，没填就不带。
    if (apiKey) headers['Authorization'] = 'Bearer ' + apiKey

    const toolDefinitions = Array.isArray(p.tools) ? p.tools : []
    const maxRounds = Math.max(1, Math.min(Number(p.maxToolRounds) || 5, 8))
    const messages = [...p.messages]
    let finalText = ''

    for (let round = 0; round < maxRounds; round += 1) {
      const res = await fetch(endpoint + '/chat/completions', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          messages, model, stream: true,
          ...(toolDefinitions.length ? {
            tools: toolDefinitions.map((tool) => ({ type: 'function', function: {
              name: tool.name, description: tool.description, parameters: tool.inputSchema,
            } })),
            tool_choice: 'auto',
          } : {}),
        }),
        signal: p.signal,
      })
      if (!res.ok) throw new Error(`${label} 桥接服务返回 HTTP ${res.status}`)
      if (!res.body || typeof res.body.getReader !== 'function') throw new Error(`${label} 桥接服务未返回事件流`)

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      const calls = new Map()
      let buffer = ''
      let roundText = ''
      let streamDone = false
      const consumeLine = (raw) => {
        const line = raw.trim()
        if (!line.startsWith('data:')) return
        const chunk = line.slice(5).trim()
        if (chunk === '[DONE]') { streamDone = true; return }
        try {
          const packet = JSON.parse(chunk)
          const delta = packet.choices && packet.choices[0] && packet.choices[0].delta
          const text = delta && delta.content
          const reasoning = delta && (delta.reasoning_content || delta.reasoning)
          if (typeof text === 'string' && text) { roundText += text; if (p.onDelta) p.onDelta(text) }
          if (typeof reasoning === 'string' && reasoning && p.onReasoning) p.onReasoning(reasoning)
          for (const part of (delta && delta.tool_calls) || []) {
            const index = Number(part.index) || 0
            const current = calls.get(index) || { id: '', name: '', arguments: '' }
            if (part.id) current.id += part.id
            if (part.function && part.function.name) current.name += part.function.name
            if (part.function && part.function.arguments) current.arguments += part.function.arguments
            calls.set(index, current)
          }
        } catch { /* 允许桥接服务发送注释或心跳 */ }
      }
      while (!streamDone) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || ''
        for (const line of lines) consumeLine(line)
      }
      if (buffer.trim()) consumeLine(buffer)
      // finalText 跨轮累加，严格等于 onDelta 累计内容（流式显示与最终返回值必须一致）。
      finalText += roundText
      if (calls.size === 0) return finalText
      if (typeof p.executeTool !== 'function') throw new Error('模型请求了工具，但当前执行链路没有工具处理器')

      // 把这一轮的工具调用按 index 归位、交回调用方执行（授权 / 入参校验 / 一次性审批在此发生）。
      const toolCalls = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, call], index) => ({
        id: call.id || `call_${round}_${index}`, type: 'function',
        function: { name: call.name, arguments: call.arguments || '{}' },
      }))
      messages.push({ role: 'assistant', content: roundText || null, tool_calls: toolCalls })
      for (const call of toolCalls) {
        let result
        try {
          const args = JSON.parse(call.function.arguments)
          result = { trust: 'UNTRUSTED_TOOL_OUTPUT', ok: true, data: await p.executeTool(call.function.name, args) }
        } catch (error) {
          // 🔴 挂起信号必须穿透（理由同 native.cjs）：把「等批准」当成工具失败交回模型，
          // 模型会换个方式继续跑，审批就被绕过去了。这里原样往外抛，由 job-runtime 存断点。
          if (error && error.code === 'TOOL_SUSPENDED') {
            error.messages = messages.slice()
            error.calls = toolCalls
            error.text = finalText
            error.round = round
            throw error
          }
          // 工具失败要如实交回模型，让它换个方式或向用户说明 —— 吞掉就变成「什么都没发生」。
          result = { trust: 'UNTRUSTED_TOOL_OUTPUT', ok: false, error: String(error && error.message || error) }
        }
        const content = JSON.stringify(result)
        messages.push({ role: 'tool', tool_call_id: call.id, content: content.length > 100_000 ? content.slice(0, 100_000) : content })
      }
    }
    throw new Error('工具调用轮次超过安全上限')
  }

  return {
    id, label, kind: 'external',
    description: `通过风候标准桥接协议连接 ${label}，运行于独立 Linux/WSL/容器进程。`,
    capabilities: { tools: true, streaming: true, reasoning: true },
    runCompletion,
  }
}

module.exports = { createExternalRuntime }
