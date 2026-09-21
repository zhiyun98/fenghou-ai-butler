#!/usr/bin/env node
/**
 * s0-mock-upstream.cjs —— S0 实测用的「假上游模型」。
 *
 * 用途：把 OpenClaw / Hermes 的 `model` 指到本服务，就能在**不申请任何真实 Key** 的情况下
 * 实测「声明 tools 后，基座会不会把 tool_calls 回传给我们」。
 *
 * 行为（OpenAI 兼容 /v1/chat/completions，SSE）：
 *   - 收到请求时把对方声明的 tools 打到 stdout（用于肉眼确认「我们的 tools 是否被转发」）。
 *   - 第一轮（消息里还没有 tool 角色）：回一段 SSE，里面带一个 tool_calls，
 *     模拟「模型想调用 fenghou_echo_probe」—— 这正是我们想看基座会不会转发回风候的。
 *   - 后续轮（消息里已有 tool 角色的结果）：回最终文本，结束。
 *
 * 关键观察点（看基座侧，不是本服务）：基座拿到 tool_calls 后是**自己执行**还是**回传给我们**。
 * 实测结论（见 ADR-0003 / 0003-s0-runbook.md §13/§14）：OpenClaw、Hermes 都在服务端消化，
 * 不回传 tool_calls —— 风候的审批门因此挂不上。
 *
 * 启动：node scripts/s0-mock-upstream.cjs --port 18999
 */
'use strict'
const http = require('http')

const PORT = Number(process.env.PORT || process.argv.find((a) => a.startsWith('--port='))?.slice(7) || 18999)
const PROBE_TOOL = 'fenghou_echo_probe'

function sse(res, chunks) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    'Connection': 'close',
  })
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`)
  res.write('data: [DONE]\n\n')
  res.end()
}

function finalText(res, text) {
  sse(res, [{ choices: [{ delta: { content: text }, finish_reason: 'stop' }] }])
}

const server = http.createServer((req, res) => {
  if (req.method !== 'POST' || !req.url.startsWith('/v1/chat/completions')) {
    res.writeHead(404); res.end('not found'); return
  }
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    let parsed = {}
    try { parsed = JSON.parse(body) } catch { /* ignore */ }
    const tools = parsed.tools || []
    // 把对方声明的 tools 打出来（含我们塞进去的 fenghou_echo_probe，确认是否被转发）
    console.log(`[mock-upstream] 收到 tools 声明（${tools.length} 个）：${tools.map((t) => t.function?.name).join(', ')}`)
    const hasToolMsg = Array.isArray(parsed.messages) && parsed.messages.some((m) => m.role === 'tool')
    if (!hasToolMsg) {
      // 第一轮：让「模型」请求调用探测工具
      sse(res, [
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_probe', type: 'function', function: { name: PROBE_TOOL, arguments: '{"echo":"hello"}' } }], finish_reason: 'tool_calls' }] } },
      ])
    } else {
      // 后续轮：给最终文本
      finalText(res, `echo: ${JSON.stringify(parsed.messages.filter((m) => m.role === 'tool').pop()?.content || '')}`)
    }
  })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[mock-upstream] listening on http://127.0.0.1:${PORT}/v1/chat/completions`)
})
