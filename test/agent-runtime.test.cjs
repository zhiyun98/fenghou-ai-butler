'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')

/**
 * 智能体运行时（注册表 + 内置实现）的测试。
 *
 * 这一份测试有两个目的：
 *   1. 守住「运行时接口」这个约定 —— 注册与解析的边界行为；
 *   2. **给 agent 循环补上第一个测试**。这段代码此前完全没有覆盖：它要联网、
 *      要一个真实模型，所以只能靠肉眼和真机验证。抽出运行时之后，依赖由外部注入，
 *      于是可以用一个假的 fetch 把整条链路（分片解析 → 工具往返 → 多轮收敛）
 *      完整跑起来。
 *
 * 两个本环境特有的坑：
 *   * 小程序/主进程文件是 CommonJS，而仓库根 package.json 是 "type": "module"，
 *     直接 require 会被当成 ESM，所以统一用 vm 按 CJS 语义加载；
 *   * **vm 里没有 Node 的全局量**（fetch / TextDecoder / console 都不在），
 *     必须显式注入 —— 否则会在「看起来毫不相关」的地方报未定义。
 *   * 跨 realm 的对象原型不同，deepEqual 会误判，所以对来自 vm 内部的值
 *     一律先 plain() 序列化再比较。
 */

const APP_DIR = path.join(__dirname, '..', 'app')
const REGISTRY_PATH = path.join(APP_DIR, 'agent-runtime', 'index.cjs')
const NATIVE_PATH = path.join(APP_DIR, 'agent-runtime', 'native.cjs')

/** 跨 vm realm 的对象不能直接 deepEqual（原型不同），先过一遍 JSON。 */
const plain = (value) => JSON.parse(JSON.stringify(value))

function loadInSandbox(filename, sandbox) {
  const scope = Object.assign({ module: { exports: {} }, console }, sandbox)
  scope.exports = scope.module.exports
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), scope, { filename })
  return scope.module.exports
}

/** 一个不带副作用的 console，避免回退用例往测试输出里刷 warn。 */
function quietConsole(sink = []) {
  return {
    log: (message) => sink.push(String(message)),
    warn: (message) => sink.push(String(message)),
    error: (message) => sink.push(String(message)),
  }
}

/* ============================== 假 SSE 响应 ============================== */

/**
 * 拼一段 SSE 响应体。
 * 元素是对象则序列化成 data 行；是字符串则原样当 data 内容 ——
 * 后者用来造「网关的非 JSON 心跳分片」这类真实存在的脏数据。
 */
function sseBytes(packets) {
  const body = packets
    .map((item) => `data: ${typeof item === 'string' ? item : JSON.stringify(item)}\n\n`)
    .join('') + 'data: [DONE]\n\n'
  return Buffer.from(body, 'utf8')
}

/**
 * 按固定大小切片返回的响应体。
 * 默认切 7 字节：工具名和参数都会被切在中间，逼出「跨片拼接」的正确性。
 */
function streamBody(bytes, slice = 7) {
  const chunks = []
  for (let i = 0; i < bytes.length; i += slice) {
    chunks.push(new Uint8Array(bytes.subarray(i, i + slice)))
  }
  let cursor = 0
  return {
    getReader: () => ({
      read: async () => (cursor < chunks.length ? { done: false, value: chunks[cursor++] } : { done: true }),
    }),
  }
}

/** 一段普通回复：逐字分片，模拟流式。 */
function textPackets(text, reasoning) {
  const packets = text.split('').map((char) => ({ choices: [{ delta: { content: char } }] }))
  if (reasoning) packets.unshift({ choices: [{ delta: { reasoning_content: reasoning } }] })
  return packets
}

/** 一次工具调用的分片：id / name / arguments 都被切开送过来。 */
function toolCallPackets(name, argumentsJson, id, index = 0) {
  const half = Math.ceil(argumentsJson.length / 2)
  return [
    { choices: [{ delta: { tool_calls: [{ index, id, function: { name: name.slice(0, 3) } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index, function: { name: name.slice(3), arguments: argumentsJson.slice(0, half) } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index, function: { arguments: argumentsJson.slice(half) } }] } }] },
  ]
}

/**
 * 造一个假的 fetch：按脚本依次响应，并记录每次请求。
 *
 * 脚本项：
 *   { packets }            → 正常流式响应
 *   { status, text }       → HTTP 错误响应
 *   { reject: Error }      → 网络层错误（连不上、超时）
 */
function createFetch(script) {
  const calls = []
  const queue = script.slice()
  async function fetchImpl(url, options) {
    calls.push({ url, body: JSON.parse(options.body), headers: options.headers || {}, signal: options.signal })
    const item = queue.shift()
    if (!item) throw new Error('测试里没有预备更多响应')
    if (item.reject) throw item.reject
    if (item.status) return { ok: false, status: item.status, text: async () => item.text || '' }
    return { ok: true, status: 200, body: streamBody(sseBytes(item.packets)) }
  }
  return { fetchImpl, calls, remaining: () => queue.length }
}

/** 装配一个内置运行时，注入全部依赖。 */
function createRuntime(script, options = {}) {
  const settings = Object.assign(
    {
      provider: 'deepseek',
      baseUrl: 'https://api.example.com/',
      model: 'test-model',
      temperature: 0.3,
      maxTokens: 256,
      runtime: 'native',
    },
    options.settings,
  )
  const { fetchImpl, calls } = createFetch(script)
  const runtime = loadInSandbox(NATIVE_PATH, { fetch: fetchImpl, TextDecoder }).createNativeRuntime({
    readSettings: () => settings,
    readApiKey: () => (options.apiKey === undefined ? 'sk-test' : options.apiKey),
    presets: { deepseek: { label: 'DeepSeek', requiresKey: true } },
    humanizeHttpError: (status, body) => `接口返回 ${status}：${body}`.trim(),
  })
  return { runtime, calls, settings }
}

const USER_ONLY = [{ role: 'user', content: '你好' }]

const READ_TOOL = {
  name: 'workspace.read',
  description: '读取文件',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
}

/* ============================== 注册表 ============================== */

/** 造一个最小可用的运行时实现。 */
function fakeRuntime(id, extra = {}) {
  return Object.assign({ id, label: id.toUpperCase(), runCompletion: async () => `reply:${id}` }, extra)
}

test('注册表：注册后可解析、可列举', () => {
  const registry = loadInSandbox(REGISTRY_PATH, { console: quietConsole() })
  registry.register(fakeRuntime('alpha'))
  registry.register(fakeRuntime('beta'))

  assert.equal(registry.has('alpha'), true)
  assert.equal(registry.has('nope'), false)
  assert.deepEqual(plain(registry.ids()), ['alpha', 'beta'])
  assert.equal(registry.resolve('beta').id, 'beta')

  const list = plain(registry.list())
  assert.equal(list.length, 2)
  // 清单要能被 JSON 序列化后送给界面，所以不能把函数带出去
  assert.equal(typeof list[0].runCompletion, 'undefined')
  assert.equal(typeof list[0].label, 'string')
})

test('注册表：capabilities 只认显式 true，缺省即不支持', () => {
  const registry = loadInSandbox(REGISTRY_PATH, { console: quietConsole() })
  const entry = registry.register(fakeRuntime('plain'))
  assert.deepEqual(plain(entry.capabilities), { tools: false, streaming: false, reasoning: false })

  const full = registry.register(
    fakeRuntime('full', { capabilities: { tools: true, streaming: true, reasoning: true } }),
  )
  assert.equal(full.capabilities.tools, true)
})

test('注册表：缺 id 或缺 runCompletion 的实现在注册时就拒绝', () => {
  const registry = loadInSandbox(REGISTRY_PATH, { console: quietConsole() })
  assert.throws(() => registry.register(null), /必须是一个对象/)
  assert.throws(() => registry.register({ runCompletion: async () => '' }), /必须声明 id/)
  assert.throws(() => registry.register({ id: 'x' }), /缺少 runCompletion/)
  assert.equal(registry.ids().length, 0, '校验失败的实现不该留下痕迹')
})

test('注册表：同 id 重复注册按后者覆盖，不留下两个同名实现', () => {
  const registry = loadInSandbox(REGISTRY_PATH, { console: quietConsole() })
  registry.register(fakeRuntime('x', { label: '第一版' }))
  registry.register(fakeRuntime('x', { label: '第二版' }))
  assert.equal(registry.ids().length, 1)
  assert.equal(registry.resolve('x').label, '第二版')
})

test('注册表：未知 id 回退到内置实现并留下 warn，而不是让应用起不来', () => {
  const sink = []
  const registry = loadInSandbox(REGISTRY_PATH, { console: quietConsole(sink) })
  registry.register(fakeRuntime('native'))
  registry.register(fakeRuntime('base'))

  // settings.json 是可以被手改的，里面留一个早已删除的 id 属于可预料状况
  assert.equal(registry.resolve('已经被删掉的运行时').id, 'native')
  assert.equal(registry.resolve('').id, 'native', '空值视为未选择')
  assert.equal(registry.resolve(undefined).id, 'native')
  // 只有「明确写了一个不存在的 id」才算回退。空值本来就指向默认运行时，
  // 不是异常，不该往日志里刷噪声 —— 否则真正需要排查的那条会被淹没。
  assert.equal(sink.filter((line) => /回退/.test(line)).length, 1)
})

test('注册表：连内置实现都没有时显式失败，不要静默装作正常', () => {
  const registry = loadInSandbox(REGISTRY_PATH, { console: quietConsole() })
  assert.throws(() => registry.resolve('whatever'), /也不可用/)
})

test('注册表：DEFAULT_RUNTIME_ID 就是内置实现的 id —— 两处一旦不一致，回退会失效', () => {
  const registry = loadInSandbox(REGISTRY_PATH, { console: quietConsole() })
  const native = loadInSandbox(NATIVE_PATH, { fetch: async () => { throw new Error('不该发起请求') }, TextDecoder })
  const runtime = native.createNativeRuntime({
    readSettings: () => ({}),
    readApiKey: () => '',
    presets: {},
    humanizeHttpError: () => '',
  })
  assert.equal(runtime.id, registry.DEFAULT_RUNTIME_ID)
})

/* ============================== 内置实现 ============================== */

test('内置实现：声明自己是内置类型，并如实标注能力', () => {
  const { runtime } = createRuntime([])
  assert.equal(runtime.kind, 'builtin')
  assert.deepEqual(plain(runtime.capabilities), { tools: true, streaming: true, reasoning: true })
})

test('单轮对话：拼接流式增量、返回完整文本、请求体字段正确', async () => {
  const { runtime, calls } = createRuntime([{ packets: textPackets('你好世界') }])
  const deltas = []
  const text = await runtime.runCompletion({ messages: USER_ONLY, onDelta: (t) => deltas.push(t) })

  assert.equal(text, '你好世界')
  assert.equal(deltas.join(''), '你好世界', '增量应逐字到达且顺序正确')
  assert.equal(calls.length, 1)

  const request = calls[0]
  assert.equal(request.url, 'https://api.example.com/chat/completions', 'baseUrl 末尾斜杠要被吃掉')
  assert.equal(request.body.model, 'test-model')
  assert.equal(request.body.stream, true)
  assert.equal(request.body.temperature, 0.3)
  assert.equal(request.body.max_tokens, 256)
  assert.equal(request.body.messages.length, 1)
  assert.equal(request.headers.Authorization, 'Bearer sk-test')
})

test('单次请求可覆盖模型，且不会改写全局模型设置', async () => {
  const { runtime, calls, settings } = createRuntime([{ packets: textPackets('好') }])
  await runtime.runCompletion({ messages: USER_ONLY, model: 'conversation-model' })
  assert.equal(calls[0].body.model, 'conversation-model')
  assert.equal(settings.model, 'test-model')
})

test('没有工具时请求体不带 tools 字段 —— 免得模型被诱导去调不存在的东西', async () => {
  const { runtime, calls } = createRuntime([{ packets: textPackets('ok') }])
  await runtime.runCompletion({ messages: USER_ONLY, tools: [] })
  assert.equal('tools' in calls[0].body, false)
  assert.equal('tool_choice' in calls[0].body, false)
})

test('把调用方的 AbortSignal 透传到底层请求，取消与超时才会真的生效', async () => {
  const controller = new AbortController()
  const { runtime, calls } = createRuntime([{ packets: textPackets('ok') }])
  await runtime.runCompletion({ messages: USER_ONLY, signal: controller.signal })
  assert.equal(calls[0].signal, controller.signal)
})

test('思考过程用 onReasoning 单独回传，不混进正文', async () => {
  const { runtime } = createRuntime([{ packets: textPackets('答案是 42', '先算一下') }])
  const reasons = []
  const text = await runtime.runCompletion({ messages: USER_ONLY, onReasoning: (t) => reasons.push(t) })
  assert.equal(reasons.join(''), '先算一下')
  assert.equal(text, '答案是 42', '思考内容不该出现在回复正文里')
})

test('网关的非 JSON 心跳分片被忽略，不影响正文', async () => {
  const { runtime } = createRuntime([
    { packets: [': keep-alive', '不是 JSON 的心跳', { choices: [{ delta: { content: '好' } }] }] },
  ])
  assert.equal(await runtime.runCompletion({ messages: USER_ONLY }), '好')
})

test('工具调用：跨分片拼出完整的 name 与 arguments，并以不可信标记回灌后再问一轮', async () => {
  const { runtime, calls } = createRuntime([
    { packets: toolCallPackets('workspace.read', '{"path":"a.md"}', 'call_abc') },
    { packets: textPackets('读到了 3 行') },
  ])

  const invoked = []
  const text = await runtime.runCompletion({
    messages: USER_ONLY,
    tools: [READ_TOOL],
    executeTool: async (name, args) => {
      invoked.push({ name, args })
      return { lines: 3 }
    },
  })

  assert.equal(text, '读到了 3 行')
  assert.equal(invoked.length, 1)
  assert.equal(invoked[0].name, 'workspace.read')
  assert.deepEqual(plain(invoked[0].args), { path: 'a.md' }, '被切碎的 arguments 必须能拼回合法 JSON')
  assert.equal(calls.length, 2)

  // 第一轮：带上工具定义
  assert.equal(calls[0].body.tools[0].type, 'function')
  assert.equal(calls[0].body.tools[0].function.name, 'workspace.read')
  assert.deepEqual(calls[0].body.tools[0].function.parameters, READ_TOOL.inputSchema)
  assert.equal(calls[0].body.tool_choice, 'auto')

  // 第二轮：上下文里要有 assistant 的 tool_calls 与对应的 tool 结果
  const second = calls[1].body.messages
  const assistant = second.find((m) => m.role === 'assistant' && m.tool_calls)
  assert.ok(assistant, '缺少 assistant.tool_calls，模型无法把结果与调用对应起来')
  assert.equal(assistant.tool_calls[0].id, 'call_abc')
  assert.equal(assistant.tool_calls[0].function.name, 'workspace.read')

  const toolMessage = second.find((m) => m.role === 'tool')
  assert.equal(toolMessage.tool_call_id, 'call_abc')
  const payload = JSON.parse(toolMessage.content)
  assert.equal(payload.trust, 'UNTRUSTED_TOOL_OUTPUT', '工具输出必须带不可信标记')
  assert.equal(payload.ok, true)
  assert.deepEqual(payload.data, { lines: 3 })
})

test('多个工具调用按 index 归位，不受到达顺序影响', async () => {
  const { runtime, calls } = createRuntime([
    { packets: [
      ...toolCallPackets('workspace.list', '{"dir":"a"}', 'call_1', 1),
      ...toolCallPackets('workspace.read', '{"path":"b"}', 'call_0', 0),
    ] },
    { packets: textPackets('done') },
  ])

  const order = []
  await runtime.runCompletion({
    messages: USER_ONLY,
    tools: [READ_TOOL],
    executeTool: async (name) => {
      order.push(name)
      return {}
    },
  })

  assert.deepEqual(order, ['workspace.read', 'workspace.list'], 'index 0 必须先于 index 1 执行')
  const assistant = calls[1].body.messages.find((m) => m.role === 'assistant' && m.tool_calls)
  assert.deepEqual(assistant.tool_calls.map((c) => c.id), ['call_0', 'call_1'])
})

test('工具执行失败时如实回灌给模型，不打断整轮', async () => {
  const { runtime, calls } = createRuntime([
    { packets: toolCallPackets('workspace.read', '{"path":"/etc/passwd"}', 'call_x') },
    { packets: textPackets('换个方式试试') },
  ])

  const text = await runtime.runCompletion({
    messages: USER_ONLY,
    tools: [READ_TOOL],
    executeTool: async () => {
      throw new Error('路径超出已授权目录')
    },
  })

  assert.equal(text, '换个方式试试', '工具失败不该让整轮对话失败')
  const payload = JSON.parse(calls[1].body.messages.find((m) => m.role === 'tool').content)
  assert.equal(payload.ok, false)
  assert.match(payload.error, /路径超出已授权目录/)
  assert.equal(payload.trust, 'UNTRUSTED_TOOL_OUTPUT')
})

test('工具返回内容超过上限时截断，避免把上下文撑爆', async () => {
  const { runtime, calls } = createRuntime([
    { packets: toolCallPackets('workspace.read', '{}', 'call_big') },
    { packets: textPackets('ok') },
  ])
  await runtime.runCompletion({
    messages: USER_ONLY,
    tools: [READ_TOOL],
    executeTool: async () => ({ blob: 'x'.repeat(200_000) }),
  })
  const content = calls[1].body.messages.find((m) => m.role === 'tool').content
  assert.equal(content.length, 100_000)
})

test('模型要求调用工具但没有执行处理器时明确报错，而不是静默丢掉', async () => {
  const { runtime } = createRuntime([{ packets: toolCallPackets('workspace.read', '{}', 'call_y') }])
  await assert.rejects(
    () => runtime.runCompletion({ messages: USER_ONLY, tools: [READ_TOOL] }),
    /没有工具处理器/,
  )
})

test('模型反复要求调用工具时，到轮次上限就停下并报错，不会无限循环', async () => {
  const script = Array.from({ length: 3 }, () => ({ packets: toolCallPackets('workspace.list', '{}', 'call_loop') }))
  const { runtime, calls } = createRuntime(script)

  await assert.rejects(
    () => runtime.runCompletion({ messages: USER_ONLY, tools: [READ_TOOL], maxToolRounds: 3, executeTool: async () => ({}) }),
    /轮次超过安全上限/,
  )
  assert.equal(calls.length, 3, '轮次上限应真的生效')
})

test('需要 Key 的服务商未配置 Key 时，给出可操作提示且不发请求', async () => {
  const { runtime, calls } = createRuntime([], { apiKey: '' })
  await assert.rejects(() => runtime.runCompletion({ messages: USER_ONLY }), /尚未配置 API Key/)
  assert.equal(calls.length, 0)
})

test('HTTP 非 2xx 时把状态码与响应体交给 humanizeHttpError 处理', async () => {
  const { runtime } = createRuntime([{ status: 401, text: 'invalid api key' }])
  await assert.rejects(() => runtime.runCompletion({ messages: USER_ONLY }), /接口返回 401：invalid api key/)
})

test('依赖缺失时在装配阶段就报错，而不是等第一次对话才炸', () => {
  const native = loadInSandbox(NATIVE_PATH, { TextDecoder })
  assert.throws(() => native.createNativeRuntime({}), /缺少依赖：readSettings/)
  assert.throws(
    () => native.createNativeRuntime({ readSettings: () => ({}), readApiKey: () => '', presets: {} }),
    /缺少依赖：humanizeHttpError/,
  )
})
