/**
 * external-bridge-integration.test.cjs —— external.cjs 的真 socket 集成测试。
 *
 * 与 external-agent-runtime.test.cjs（用假 fetch 驱动）不同，这里**起一个真实的 HTTP 服务**，
 * 验证 external.cjs 在真实网络栈上的行为：
 *   1. 多轮工具回路：基座返回 tool_calls → 桥接侧解析 → 交 executeTool → 回灌 tool 结果 → 收敛；
 *      且 SSE 被切成 7 字节小片写出时，跨 chunk 的行重装仍然正确（这是早期真实 bug 的来源）。
 *   2. 未配置 apiKey → 请求不带 Authorization 头（OpenClaw 关回环鉴权时零改动对接）。
 *   3. 配置 apiKey → 带 `Authorization: Bearer`（Hermes 强制 Bearer，关不掉）。
 *
 * 关键不变量：finalText 跨轮累加，严格等于 onDelta 累计内容。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { createExternalRuntime } = require('../app/agent-runtime/external.cjs')

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        try { handler(req, res, body ? JSON.parse(body) : null) }
        catch (e) { res.writeHead(500); res.end(String(e)) }
      })
    })
    server.listen(0, '127.0.0.1', () => resolve(server))
    // 防止测试进程因 server 句柄未释放而挂起。
    server.unref()
  })
}

function sse(res, chunks) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', 'Connection': 'close' })
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`)
  res.write('data: [DONE]\n\n')
  res.end()
}

// 把整段 SSE 负载切成固定小片逐次写出，专治跨 chunk 的 SSE 行重装。
function sseChunked(res, payload, size = 7) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Connection': 'close' })
  for (let i = 0; i < payload.length; i += size) res.write(payload.slice(i, i + size))
  res.end()
}

const PROBE = { name: 'fenghou_echo_probe', description: 'echo', inputSchema: { type: 'object', properties: { echo: { type: 'string' } } } }

test('外部桥接：多轮工具回路（切碎 SSE 也能正确重装 tool_calls）', { timeout: 25000 }, async () => {
  const server = await startServer((req, res, body) => {
    const hasTool = Array.isArray(body && body.messages) && body.messages.some((m) => m.role === 'tool')
    if (!hasTool) {
      const payload = 'data: ' + JSON.stringify({
        choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_probe', type: 'function', function: { name: 'fenghou_echo_probe', arguments: '{"echo":"hello"}' } }] }, finish_reason: 'tool_calls' }],
      }) + '\n\ndata: [DONE]\n\n'
      sseChunked(res, payload, 7)
    } else {
      sse(res, [{ choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] }])
    }
  })
  try {
    const port = server.address().port
    const runtime = createExternalRuntime({ id: 'openclaw', label: 'OpenClaw', readSettings: () => ({ runtimeEndpoints: { openclaw: { endpoint: `http://127.0.0.1:${port}/v1` } } }) })
    const deltas = []
    let executed = null
    const finalText = await runtime.runCompletion({
      messages: [{ role: 'user', content: 'run probe' }],
      tools: [PROBE],
      onDelta: (v) => deltas.push(v),
      executeTool: async (name, args) => { executed = { name, args }; return 'ECHO:' + args.echo },
    })
    assert.equal(finalText, 'done')
    assert.equal(deltas.join(''), finalText)
    assert.deepEqual(executed, { name: 'fenghou_echo_probe', args: { echo: 'hello' } })
  } finally {
    server.close()
  }
})

test('外部桥接：未配置 apiKey 时不带 Authorization 头', { timeout: 25000 }, async () => {
  let captured = null
  const server = await startServer((req, res) => { captured = req.headers; sse(res, [{ choices: [{ delta: { content: 'ok' } }] }]) })
  try {
    const port = server.address().port
    const runtime = createExternalRuntime({ id: 'openclaw', label: 'OpenClaw', readSettings: () => ({ runtimeEndpoints: { openclaw: { endpoint: `http://127.0.0.1:${port}/v1` } } }) })
    await runtime.runCompletion({ messages: [{ role: 'user', content: 'hi' }] })
    assert.equal(captured['authorization'], undefined)
  } finally {
    server.close()
  }
})

test('外部桥接：配置 apiKey 时带 Bearer 头（Hermes 必需）', { timeout: 25000 }, async () => {
  let captured = null
  const server = await startServer((req, res) => { captured = req.headers; sse(res, [{ choices: [{ delta: { content: 'ok' } }] }]) })
  try {
    const port = server.address().port
    const runtime = createExternalRuntime({ id: 'hermes', label: 'Hermes', readSettings: () => ({ runtimeEndpoints: { hermes: { endpoint: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-test' } } }) })
    await runtime.runCompletion({ messages: [{ role: 'user', content: 'hi' }] })
    assert.equal(captured['authorization'], 'Bearer sk-test')
  } finally {
    server.close()
  }
})
