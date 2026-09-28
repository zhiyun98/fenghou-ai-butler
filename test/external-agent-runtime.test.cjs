const test = require('node:test')
const assert = require('node:assert/strict')
const { createExternalRuntime } = require('../app/agent-runtime/external.cjs')
const { runTeam: runAgentTeam } = require('../app/agent-runtime/orchestrator.cjs')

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

/* 编排核心已从占位实现升级为正式版（见 test/teams.test.cjs 的完整覆盖）：
   返回的是**报告对象**而不是扁平数组，成员输出字段是 `text`，
   并带成本预估与预算信息。这里只保留「并行收集成功与失败」这一条覆盖点，
   断言改到新契约上 —— 覆盖面不变，形状跟着实现走。 */
test('多智能体编排并行收集成功与失败结果', async () => {
  const members = [{ id: 'planner', name: '规划' }, { id: 'reviewer', name: '评审' }]
  const report = await runAgentTeam({
    members,
    input: '方案',
    strategy: 'none',
    runMember: async ({ member }) => {
      if (member.id === 'reviewer') throw new Error('不可用')
      return { text: '规划完成' }
    },
  })
  assert.equal(report.ok, true, '有一个成员成功，整场就不算全败')
  assert.equal(report.succeeded, 1)
  assert.equal(report.failed, 1)
  const [planner, reviewer] = report.results
  assert.deepEqual(
    { agentId: planner.agentId, ok: planner.ok, text: planner.text },
    { agentId: 'planner', ok: true, text: '规划完成' },
  )
  assert.deepEqual(
    { agentId: reviewer.agentId, ok: reviewer.ok, error: reviewer.error },
    { agentId: 'reviewer', ok: false, error: '不可用' },
  )
})

test('联合会话限制成员数量', async () => {
  await assert.rejects(
    () => runAgentTeam({ members: [{ id: 'only' }], input: '', strategy: 'none', runMember: async () => ({ text: '' }) }),
    /至少需要/,
  )
})
