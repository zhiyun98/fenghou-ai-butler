const test = require('node:test')
const assert = require('node:assert/strict')
const { createExternalRuntime } = require('../app/agent-runtime/external.cjs')
const { runAgentTeam } = require('../app/agent-runtime/orchestrator.cjs')

function response(text) {
  const bytes = Buffer.from(`data: {"choices":[{"delta":{"content":"${text}"}}]}\n\ndata: [DONE]\n\n`)
  let sent = false
  return { ok: true, status: 200, body: { getReader: () => ({ read: async () => sent ? { done: true } : (sent = true, { done: false, value: bytes }) }) } }
}

test('外部运行时按标准桥接协议流式返回内容', async () => {
  const originalFetch = global.fetch
  let request
  global.fetch = async (url, options) => { request = { url, body: JSON.parse(options.body) }; return response('完成') }
  try {
    const runtime = createExternalRuntime({ id: 'hermes', label: 'Hermes', readSettings: () => ({ runtimeEndpoints: { hermes: { endpoint: 'http://127.0.0.1:9000/v1', model: 'h-model' } } }) })
    const chunks = []
    assert.equal(await runtime.runCompletion({ messages: [{ role: 'user', content: '任务' }], onDelta: (value) => chunks.push(value) }), '完成')
    assert.equal(request.url, 'http://127.0.0.1:9000/v1/chat/completions')
    assert.equal(request.body.model, 'h-model')
    assert.deepEqual(chunks, ['完成'])
  } finally { global.fetch = originalFetch }
})

test('外部运行时未配置地址时给出可操作提示', async () => {
  const runtime = createExternalRuntime({ id: 'openclaw', label: 'OpenClaw', readSettings: () => ({ runtimeEndpoints: {} }) })
  await assert.rejects(() => runtime.runCompletion({ messages: [] }), /能力中心/)
})

test('多智能体编排并行收集成功与失败结果', async () => {
  const members = [{ id: 'planner' }, { id: 'reviewer' }]
  const results = await runAgentTeam({ members, input: '方案', runMember: async ({ member }) => {
    if (member.id === 'reviewer') throw new Error('不可用')
    return '规划完成'
  } })
  assert.deepEqual(results, [
    { agentId: 'planner', ok: true, output: '规划完成' },
    { agentId: 'reviewer', ok: false, error: '不可用' },
  ])
})

test('联合会话限制成员数量', async () => {
  await assert.rejects(() => runAgentTeam({ members: [{ id: 'only' }], input: '', runMember: async () => '' }), /至少需要两个/)
})
