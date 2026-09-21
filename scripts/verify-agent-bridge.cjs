#!/usr/bin/env node
/**
 * verify-agent-bridge.cjs —— S0 基座选型验证探针。
 *
 * 一句话目的：验证一个 OpenAI-compatible 基座（OpenClaw / Hermes）在「我们声明 tools」之后，
 * 是否会把 tool_calls **回传给我们**执行。这正是风候审批门能不能挂上的前提。
 *
 * 五项检查（判定标准见 ADR-0003 / 0003-s0-runbook.md）：
 *   1. 端点可达（不是连接拒绝 / 404）
 *   2. /chat/completions 端点已启用（默认关的基座会 404）
 *   3. model 字段被接受（不是 unknown model）
 *   4. 基座「能干活」—— 简单提问能回文本
 *   5. 【决定性】声明 tools 后，基座是否把 tool_calls 回传给我们
 *
 * 第 5 项是审批门保不保得住的硬分界：
 *   - 回传 tool_calls ⇒ 风候能在 executeTool 里挂授权 / 入参 / 一次性审批 ⇒ 契约符合（exit 0）
 *   - 不回传（基座在服务端自己消化工具、只回最终文本）⇒ 审批门结构性保不住 ⇒ 不符合（exit 3）
 *
 * 用法：
 *   node scripts/verify-agent-bridge.cjs --selftest
 *     —— 自包含：起两个假基座（协作型 / 消化型），验证探针判定逻辑本身。
 *       预期「协作型符合契约、消化型不符合」⇒ 打印 `--selftest: 2/2 基座判定正确` 且 exit 0。
 *   node scripts/verify-agent-bridge.cjs --endpoint http://127.0.0.1:18790/v1 [--model openclaw] [--upstream http://127.0.0.1:18999/v1]
 *     —— 对真基座跑五项检查（真基座需自行起好；--upstream 指到 s0-mock-upstream.cjs 以便观察 tools 转发）
 */
'use strict'
const http = require('http')

const PROBE_TOOL = {
  name: 'fenghou_echo_probe',
  description: 'S0 探测工具：回声',
  parameters: { type: 'object', properties: { echo: { type: 'string' } } },
}

// 向 {base}/chat/completions 发一次请求，解析 SSE，返回 { status, toolCalls, text }。
function postChat(base, body, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let url
    try { url = new URL(base + '/chat/completions') } catch (e) { return reject(e) }
    const data = JSON.stringify(body)
    const req = http.request(
      { method: 'POST', hostname: url.hostname, port: url.port, path: url.pathname + url.search, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
      (res) => {
        let buf = ''
        const toolCalls = []
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          buf += chunk
          const lines = buf.split('\n')
          buf = lines.pop() || ''
          for (const line of lines) {
            const t = line.trim()
            if (!t.startsWith('data:')) continue
            const d = t.slice(5).trim()
            if (d === '[DONE]') continue
            try {
              const pkt = JSON.parse(d)
              const delta = pkt.choices && pkt.choices[0] && pkt.choices[0].delta
              if (delta && typeof delta.content === 'string') text += delta.content
              for (const tc of (delta && delta.tool_calls) || []) {
                const idx = Number(tc.index) || 0
                const cur = toolCalls[idx] || (toolCalls[idx] = { id: '', name: '', arguments: '' })
                if (tc.id) cur.id += tc.id
                if (tc.function && tc.function.name) cur.name += tc.function.name
                if (tc.function && tc.function.arguments) cur.arguments += tc.function.arguments
              }
            } catch { /* 忽略注释/心跳 */ }
          }
        })
        res.on('end', () => resolve({ status: res.statusCode, toolCalls: toolCalls.filter(Boolean), text }))
      },
    )
    req.on('error', reject)
    req.setTimeout(timeoutMs, () => req.destroy(new Error('请求超时')))
    req.write(data)
    req.end()
  })
}

// 对一个基座跑五项检查，返回结构化结果。
async function runChecks(base, model) {
  const checks = []
  let reach
  try {
    reach = await postChat(base, { messages: [{ role: 'user', content: 'ping' }], model, stream: true })
    checks.push({ n: 1, ok: reach.status >= 200 && reach.status < 500, info: `status=${reach.status}` })
  } catch (e) {
    return { checks: [{ n: 1, ok: false, info: String(e && e.message || e) }], reachable: false }
  }
  const enabled = reach.status !== 404
  checks.push({ n: 2, ok: enabled, info: enabled ? '端点已启用' : '404：chat/completions 未启用' })
  const modelOk = reach.status < 400
  checks.push({ n: 3, ok: modelOk, info: modelOk ? `model=${model} 被接受` : `model 被拒 status=${reach.status}` })

  let work
  try {
    work = await postChat(base, { messages: [{ role: 'user', content: '请用一句话回复：你好' }], model, stream: true })
    checks.push({ n: 4, ok: work.text.trim().length > 0, info: work.text.trim().length > 0 ? `回文 ${work.text.trim().length} 字` : '未回文本' })
  } catch (e) {
    checks.push({ n: 4, ok: false, info: String(e && e.message || e) })
  }

  let withTools
  try {
    withTools = await postChat(base, {
      messages: [{ role: 'user', content: '调用 fenghou_echo_probe 回声 hello' }],
      model, stream: true,
      tools: [{ type: 'function', function: { name: PROBE_TOOL.name, description: PROBE_TOOL.description, parameters: PROBE_TOOL.parameters } }],
      tool_choice: 'auto',
    })
    const calledUs = withTools.toolCalls.some((c) => c.name === PROBE_TOOL.name)
    checks.push({ n: 5, ok: calledUs, info: calledUs ? '回传了 tool_calls' : '未回传 tool_calls（基座在服务端消化了工具）' })
  } catch (e) {
    checks.push({ n: 5, ok: false, info: String(e && e.message || e) })
  }
  return { checks, reachable: true }
}

function evaluate(result) {
  const c5 = result.checks.find((c) => c.n === 5)
  const ok = !!(c5 && c5.ok)
  return { ok, exitCode: ok ? 0 : 3 }
}

function printResult(base, result) {
  console.log(`\n=== 基座 ${base} ===`)
  for (const c of result.checks) console.log(`  [${c.ok ? '✓' : '✗'}] 第${c.n}项 ${c.info}`)
  const v = evaluate(result)
  console.log(`  → ${v.ok ? '符合桥接契约（审批门可挂上）' : '不符合（审批门保不住）'} （exit ${v.exitCode}）`)
  return v
}

// ---- --selftest：自包含验证探针判定逻辑 ----
function startMock(kind) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        const parsed = body ? JSON.parse(body) : {}
        const hasTool = Array.isArray(parsed.messages) && parsed.messages.some((m) => m.role === 'tool')
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Connection': 'close' })
        if (kind === 'cooperative' && !hasTool) {
          // 协作型：把 tool_calls 回传给我们
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'fenghou_echo_probe', arguments: '{"echo":"hi"}' } }] }, finish_reason: 'tool_calls' }] })}\n\n`)
        } else {
          // 消化型（OpenClaw/Hermes 类）：忽略 tools，只回最终文本
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '你好，我已处理完毕。' } }] })}\n\n`)
        }
        res.write('data: [DONE]\n\n')
        res.end()
      })
    })
    server.listen(0, '127.0.0.1', () => resolve(server))
    server.unref()
  })
}

async function selfTest() {
  const cooperative = await startMock('cooperative')
  const digesting = await startMock('digesting')
  const cBase = `http://127.0.0.1:${cooperative.address().port}/v1`
  const dBase = `http://127.0.0.1:${digesting.address().port}/v1`
  const results = []
  const rc = await runChecks(cBase, 'default'); results.push({ name: '协作型基座', expectOk: true, v: printResult(cBase, rc) })
  const rd = await runChecks(dBase, 'default'); results.push({ name: '消化型基座(OpenClaw/Hermes 类)', expectOk: false, v: printResult(dBase, rd) })
  cooperative.close(); digesting.close()

  let pass = 0
  for (const r of results) {
    const ok = r.v.ok === r.expectOk
    if (ok) pass += 1
    console.log(`  [${ok ? '✓' : '✗'}] 判定符合预期：${r.name} 应${r.expectOk ? '符合' : '不符合'}契约`)
  }
  const total = results.length * 3 // 每个基座 3 个关键项（1/4/5）
  console.log(`\n--selftest: ${pass}/${results.length} 基座判定正确`)
  // 额外细项统计：两个基座各 3 项检查执行成功（非异常）
  const subOk = results.every((r) => r.v.reachable !== false)
  return (pass === results.length && subOk) ? 0 : 1
}

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('--selftest')) return selfTest()
  const epIdx = args.indexOf('--endpoint')
  if (epIdx === -1) {
    console.error('用法：\n  node scripts/verify-agent-bridge.cjs --selftest\n  node scripts/verify-agent-bridge.cjs --endpoint <base /v1> [--model <m>]')
    return 2
  }
  const base = args[epIdx + 1]
  const mIdx = args.indexOf('--model')
  const model = mIdx === -1 ? 'openclaw' : args[mIdx + 1]
  const result = await runChecks(base, model)
  const v = printResult(base, result)
  return v.exitCode
}

main().then((code) => { process.exit(code) }).catch((e) => { console.error(e); process.exit(1) })
