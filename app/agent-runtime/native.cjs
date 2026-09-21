/**
 * 内置运行时：直连 OpenAI 兼容的 /chat/completions。
 *
 * 这是风候当前唯一真正在跑的智能体实现，承载「模型调用 + 多轮工具循环」。
 * 它原本直接写在 main.cjs 里，靠模块级变量读设置、拿 Key、拼错误文案；
 * 抽到这里之后这些依赖一律由 main.cjs **注入**进来，好处有两个：
 *   ① 设置的读取入口仍然只有一处（不会出现「两份配置、谁说了算说不清」）；
 *   ② 这个文件不再依赖 Electron，可以在 Node 里用一个假的 fetch 完整跑起来，
 *      于是 agent 循环第一次有了测试（见 test/agent-runtime.test.cjs）。
 *
 * 关于工具调用的一条硬约定：executeTool 由调用方提供，本运行时只负责把模型
 * 「想调什么」解析出来并转交，不判断「能不能调」。授权、入参校验、一次性审批
 * 都在风候这一侧完成 —— 这是产品级约束，不能下放给运行时。
 */

/**
 * @param {{
 *   readSettings: () => object,
 *   readApiKey: () => string,
 *   presets: Record<string, object>,
 *   humanizeHttpError: (status: number, body: string) => string,
 * }} deps
 */
function createNativeRuntime(deps) {
  const { readSettings, readApiKey, presets, humanizeHttpError } = deps || {}
  for (const [name, value] of Object.entries({ readSettings, readApiKey, presets, humanizeHttpError })) {
    if (value === undefined || value === null) throw new Error(`内置运行时缺少依赖：${name}`)
  }

  /**
   * 调用模型，流式回调增量，返回完整回复。
   *
   * 抽成独立函数是为了被三条链路复用：
   *   1. 本机界面（streamChat → 经 IPC 把增量推给渲染层）
   *   2. 执行中心的任务（执行完把结果提交回平台）
   *   3. 远端通道（累积完整结果后异步推送，因为企微要求 3 分钟内回复）
   *
   * @param {{messages: Array, onDelta?: Function, onReasoning?: Function, signal?: AbortSignal, tools?: Array, executeTool?: Function, maxToolRounds?: number}} p
   * @returns {Promise<string>} 完整回复文本
   */
  async function runCompletion(p) {
    const s = readSettings()
    const preset = presets[s.provider]
    const apiKey = readApiKey()

    if (preset && preset.requiresKey && !apiKey) {
      throw new Error('尚未配置 API Key。请先到「设置」里填写。')
    }

    const url = s.baseUrl.replace(/\/+$/, '') + '/chat/completions'
    const messages = [...p.messages]
    const toolDefinitions = Array.isArray(p.tools) ? p.tools : []
    const maxRounds = Math.max(1, Math.min(Number(p.maxToolRounds) || 5, 8))
    let finalText = ''

    for (let round = 0; round < maxRounds; round += 1) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}) },
        body: JSON.stringify({
          model: p.model || s.model, messages, stream: true, temperature: s.temperature, max_tokens: s.maxTokens,
          ...(toolDefinitions.length ? { tools: toolDefinitions.map((tool) => ({ type: 'function', function: {
            name: tool.name, description: tool.description, parameters: tool.inputSchema,
          } })), tool_choice: 'auto' } : {}),
        }),
        signal: p.signal,
      })
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        throw new Error(humanizeHttpError(res.status, body))
      }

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
          const reasoning = delta && (delta.reasoning_content || delta.reasoning || delta.thinking)
          if (text) { roundText += text; if (p.onDelta) p.onDelta(text) }
          if (typeof reasoning === 'string' && reasoning) {
            if (p.onReasoning) p.onReasoning(reasoning)
          }
          for (const part of (delta && delta.tool_calls) || []) {
            const index = Number(part.index) || 0
            const current = calls.get(index) || { id: '', name: '', arguments: '' }
            if (part.id) current.id += part.id
            if (part.function && part.function.name) current.name += part.function.name
            if (part.function && part.function.arguments) current.arguments += part.function.arguments
            calls.set(index, current)
          }
        } catch { /* 忽略第三方网关的非 JSON 心跳分片 */ }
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
      finalText += roundText
      if (calls.size === 0) return finalText
      if (typeof p.executeTool !== 'function') throw new Error('模型请求了工具，但当前执行链路没有工具处理器')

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
          // 🔴 挂起信号必须穿透，不能当成普通的工具失败。
          // 默认行为（把错误如实交回模型）在异步作业里会坏事：模型收到「工具失败」
          // 会换个方式继续往下跑，于是作业绕过了「等老板批准」这一步。
          // 挂起的语义是「**原地停下、保存上下文、等批准后再从这里接着跑**」，
          // 所以直接往外抛，由调用方（job-runtime）保存断点。
          if (error && error.code === 'TOOL_SUSPENDED') {
            error.messages = messages.slice()
            error.calls = toolCalls
            error.text = finalText
            error.round = round
            throw error
          }
          // 普通失败要如实交回模型，让它换个方式或向用户说明 ——
          // 吞掉就变成「什么都没发生」，用户看到的是模型在胡说。
          result = { trust: 'UNTRUSTED_TOOL_OUTPUT', ok: false, error: String(error && error.message || error) }
        }
        const content = JSON.stringify(result)
        messages.push({ role: 'tool', tool_call_id: call.id, content: content.length > 100_000 ? content.slice(0, 100_000) : content })
      }
    }
    throw new Error('工具调用轮次超过安全上限')
  }

  return {
    id: 'native',
    label: '风候内置（直连模型）',
    kind: 'builtin',
    description: '直接调用 OpenAI 兼容接口，工具调用与审批在风候本机完成。',
    capabilities: { tools: true, streaming: true, reasoning: true },
    runCompletion,
  }
}

module.exports = { createNativeRuntime }
