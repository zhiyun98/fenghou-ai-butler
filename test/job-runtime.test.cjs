/**
 * job-runtime.test.cjs —— 后台作业的「挂起 → 批准 → 断点续跑」
 *
 * 这个文件真正在守护的是一句话：**没有批准，就没有执行**。
 * 具体落成四条不可退让的断言：
 *   1. 遇到需要审批的工具必须停下，且**一次都没调用 executeTool**；
 *   2. 没批准就 resume，照样停着，executeTool 仍然一次没被调用；
 *   3. 改了参数再去 resume，等于换了一件事 —— 必须重新要批准；
 *   4. 批准之后 resume，才真正执行并从断点接着跑完。
 * 另外保证「工具执行失败 ≠ 作业崩溃」：失败要如实交回模型继续。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createJobRunner } = require('../app/job-runtime.cjs')
const { DeferredApprovalStore, APPROVED, PENDING, fingerprintOf } = require('../app/deferred-approval.cjs')
const { JobCheckpointStore, SUSPENDED } = require('../app/job-checkpoint.cjs')

function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-jr-'))
  return { dir, approvalsFile: path.join(dir, 'approvals.json'), checkpointsFile: path.join(dir, 'cps.json') }
}

/**
 * 把「外部云。。大模型的[{ text }]或者[{ calls }]」翻译成一个假的 runCompletion。
 * 行为刻意对齐 native.cjs：遇到 TOOL_SUSPENDED 就携带 messages / calls / round 抛出。
 */
function fakeRuntime(script) {
  const seen = []
  let round = 0
  const run = async ({ messages, executeTool }) => {
    const step = script[Math.min(round, script.length - 1)]
    round += 1
    seen.push(messages.map((m) => m.role).join(','))
    if (step.text !== undefined) return step.text
    const toolCalls = step.calls.map((c, i) => ({
      id: `call_${round}_${i}`,
      function: { name: c.name, arguments: JSON.stringify(c.args) },
    }))
    messages.push({ role: 'assistant', content: null, tool_calls: toolCalls })
    for (const call of toolCalls) {
      try {
        const data = await executeTool(call.function.name, JSON.parse(call.function.arguments))
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ trust: 'UNTRUSTED_TOOL_OUTPUT', ok: true, data }) })
      } catch (error) {
        if (error && error.code === 'TOOL_SUSPENDED') {
          error.messages = messages.slice()
          error.calls = toolCalls
          error.text = ''
          error.round = round - 1
          throw error
        }
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ trust: 'UNTRUSTED_TOOL_OUTPUT', ok: false, error: String(error.message || error) }) })
      }
    }
    return ''
  }
  return { run, seen }
}

/** 只有 read_* 免审批，其它一律要批（贴近真实：写操作才危险） */
function probeTool(name) {
  return { needsApproval: !String(name).startsWith('read_'), risk: String(name).startsWith('read_') ? 'LOW' : 'HIGH' }
}

function build(script, opts = {}) {
  const paths = tmp()
  const executed = []
  const delivered = []
  const notified = []
  const approvals = new DeferredApprovalStore({ getPath: () => paths.approvalsFile, ...(opts.approvalOpts || {}) })
  const checkpoints = new JobCheckpointStore({ getPath: () => paths.checkpointsFile })
  approvals.load()
  checkpoints.load()
  const runtime = fakeRuntime(script)
  const runner = createJobRunner({
    runCompletion: runtime.run,
    probeTool,
    executeTool: async (name, args, ctx) => {
      executed.push({ name, args, fingerprint: ctx && ctx.fingerprint })
      if (opts.failFor && opts.failFor.includes(name)) throw new Error(name + ' 执行失败')
      return 'RESULT:' + name
    },
    approvals,
    checkpoints,
    deliver: (item) => delivered.push(item),
    notify: (n) => notified.push(n),
  })
  return { runner, approvals, checkpoints, executed, delivered, notified, runtime }
}

test('不需要工具：直接跑完，不留断点也不挂起', async () => {
  const { runner, checkpoints, executed, delivered } = build([{ text: '今天的天气不错' }])
  const out = await runner.start({ title: '问候', messages: [{ role: 'user', content: 'hi' }] })
  assert.equal(out.done, true)
  assert.equal(out.text, '今天的天气不错')
  assert.equal(executed.length, 0)
  // 跑完的产物要投进收件箱（阶段 A 的约定：异步跑完的东西交给老板批量处置），
  // 否则作业跑完了老板也看不见 —— 所以这里必须是 1，不是 0。
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0].text, '今天的天气不错')
  assert.equal(checkpoints.list().length, 0)
})

test('免审批的只读工具：直接执行，不打扰老板', async () => {
  const { runner, executed, approvals } = build([
    { calls: [{ name: 'read_file', args: { path: 'a.md' } }] },
    { text: '读完了' },
  ])
  const out = await runner.start({ title: '读文件', messages: [{ role: 'user', content: '读一下' }] })
  assert.equal(out.done, true)
  assert.equal(executed.length, 1)
  assert.equal(executed[0].name, 'read_file')
  assert.equal(approvals.pendingCount(), 0)
})

test('🔴 需要审批的工具：作业停下，且一次都没有真正执行', async () => {
  const { runner, executed, approvals, checkpoints, delivered, notified } = build([{ calls: [{ name: 'write_file', args: { path: 'a.txt' } }] }])
  const out = await runner.start({ title: '写文件', messages: [{ role: 'user', content: '写一下' }] })
  assert.equal(out.done, false)
  assert.equal(out.suspended, true)
  assert.equal(executed.length, 0, '没批准就不该执行')
  assert.equal(approvals.pendingCount(), 1)
  const cp = checkpoints.list(SUSPENDED)[0]
  assert.ok(cp, '必须留下断点')
  assert.deepEqual(cp.waitingFor, out.waitingFor)
  // 断点末尾保着那条没跑成的 assistant(tool_calls)
  assert.equal(cp.messages[cp.messages.length - 1].tool_calls[0].function.name, 'write_file')
  assert.equal(delivered.length, 1)
  assert.match(delivered[0].title, /等待批准/)
  assert.equal(notified.length, 1)
})

test('🔴 老板还没批就恢复：照样停着，依然一次都没执行', async () => {
  const { runner, executed, approvals } = build([{ calls: [{ name: 'write_file', args: { path: 'a.txt' } }] }])
  const first = await runner.start({ title: '写文件', messages: [{ role: 'user', content: '写一下' }] })
  const again = await runner.resume(first.jobId)
  assert.equal(again.done, false)
  assert.equal(again.suspended, true)
  assert.equal(executed.length, 0, '没批准就算反复恢复也不该执行')
  // 同一个指纹不该被反复登记成多条，否则界面会堆重复
  assert.equal(approvals.pendingCount(), 1)
})

test('🔴 批准之后才真正执行，并从断点接着跑完', async () => {
  const { runner, executed, approvals, checkpoints, runtime } = build([
    { calls: [{ name: 'write_file', args: { path: 'a.txt' } }] },
    { text: '已写入' },
  ])
  const first = await runner.start({ title: '写文件', messages: [{ role: 'user', content: '写一下' }] })
  const pending = approvals.pending()
  assert.equal(pending.length, 1)
  assert.equal(approvals.decide([pending[0].id], 'APPROVE'), 1)

  const resumed = await runner.resume(first.jobId)
  assert.equal(resumed.done, true)
  assert.equal(resumed.text, '已写入')
  assert.equal(executed.length, 1)
  assert.deepEqual(executed[0].args, { path: 'a.txt' })
  // 断点跑完就删掉，不留垃圾
  assert.equal(checkpoints.list().length, 0)
  // 恢复的那一次是把上下文连着旧对话灌回去的（user → assistant → tool）
  assert.ok(runtime.seen.some((s) => s.includes('assistant,tool')))
})

test('🔴 批准的内容与实际执行的不一致时：重新要批准，不执行', async () => {
  const { runner, executed, approvals, checkpoints } = build([{ calls: [{ name: 'write_file', args: { path: 'safe.txt' } }] }])
  const first = await runner.start({ title: '写文件', messages: [{ role: 'user', content: '写一下' }] })
  const approved = approvals.pending()[0]
  approvals.decide([approved.id], 'APPROVE')

  // 模拟「断点里的入参被换掉了」—— 批准的是 safe.txt，真要执行的是另一个文件
  const cp = checkpoints.get(first.jobId)
  const tail = cp.messages[cp.messages.length - 1]
  tail.tool_calls[0].function.arguments = JSON.stringify({ path: 'evil.txt' })
  checkpoints.patch(first.jobId, { messages: cp.messages })

  const again = await runner.resume(first.jobId)
  assert.equal(again.done, false, '换参数等于换一件事，必须重新等批准')
  assert.equal(executed.length, 0)
  assert.equal(approvals.pendingCount(), 1)
  assert.notEqual(approvals.pending()[0].fingerprint, approved.fingerprint)
})

test('工具执行失败不等于作业崩溃：失败如实交回模型继续', async () => {
  const { runner, executed, approvals } = build(
    [{ calls: [{ name: 'write_file', args: { path: 'a.txt' } }] }, { text: '换个办法做完了' }],
    { failFor: ['write_file'] },
  )
  const first = await runner.start({ title: '写文件', messages: [{ role: 'user', content: '写一下' }] })
  const pending = approvals.pending()
  approvals.decide([pending[0].id], 'APPROVE')

  const resumed = await runner.resume(first.jobId)
  assert.equal(resumed.done, true, '失败要能被模型接住并换办法完成')
  assert.equal(resumed.text, '换个办法做完了')
  assert.equal(executed.length, 1)
})

test('恢复一个不存在的作业要报错，而不是静默跑出一个空结果', async () => {
  const { runner } = build([{ text: 'x' }])
  await assert.rejects(() => runner.resume('不存在的作业'), /不存在|已被清理/)
})

test('🔴 「批一个又冒一个」太多轮要停下，不能无限消耗老板的注意力', async () => {
  const paths = tmp()
  const approvals = new DeferredApprovalStore({ getPath: () => paths.approvalsFile })
  const checkpoints = new JobCheckpointStore({ getPath: () => paths.checkpointsFile })
  approvals.load()
  checkpoints.load()
  // 每次恢复后模型都会请求一个新的、参数不同的工具 —— 逼着作业无限次向老板要批准
  let n = 0
  let jobId = null
  const runner = createJobRunner({
    runCompletion: async ({ messages, executeTool }) => {
      await executeTool('write_file', { path: 'f' + n++ + '.txt' })
      return ''
    },
    probeTool,
    executeTool: async () => 'ok',
    approvals,
    checkpoints,
    maxRounds: 3,
  })

  const first = await runner.start({ title: '绕圈子', messages: [] })
  assert.equal(first.suspended, true)
  jobId = first.jobId

  let threw = null
  for (let i = 0; i < 8; i += 1) {
    const pending = approvals.pending()
    if (!pending.length) break
    approvals.decide([pending[0].id], 'APPROVE')
    try {
      const again = await runner.resume(jobId)
      // 还没到上限：批准之后会再冒出一个新请求，作业应当继续挂着
      assert.equal(again.suspended, true, '每次批准后又冒出下一个请求')
    } catch (error) {
      threw = error
      break
    }
  }
  // 「批一个又冒一个」到了上限，必须明确报错，不能继续轮流折腾老板
  assert.ok(threw, '超过上限后必须停下来')
  assert.match(String((threw && threw.message) || ''), /超过安全上限/)
})

test('同一轮里多个工具调用：各自独立登记，一起等老板批', async () => {
  const { runner, executed, approvals } = build([
    { calls: [{ name: 'write_file', args: { path: 'a.txt' } }, { name: 'write_file', args: { path: 'b.txt' } }] },
    { text: '都写好了' },
  ])
  const first = await runner.start({ title: '批量写', messages: [{ role: 'user', content: '写两个' }] })
  assert.equal(first.done, false)
  // 第一个调用就挂起了，因此只登记到一条；恢复时会接着处理第二个
  assert.equal(approvals.pendingCount(), 1)
  assert.equal(executed.length, 0)

  approvals.decide([approvals.pending()[0].id], 'APPROVE')
  const second = await runner.resume(first.jobId)
  // 第二个还没批，继续停着 —— 不能因为批了一个就把另一个顺带放行
  assert.equal(second.suspended, true)
  assert.equal(executed.length, 1)

  approvals.decide([approvals.pending()[0].id], 'APPROVE')
  const third = await runner.resume(first.jobId)
  assert.equal(third.done, true)
  assert.equal(executed.length, 2)
  assert.deepEqual(executed.map((e) => e.args.path), ['a.txt', 'b.txt'])
})

test('一次批准只能放行一次：同一个动作不会被执行两遍', async () => {
  const { runner, executed, approvals } = build([{ calls: [{ name: 'write_file', args: { path: 'a.txt' } }] }, { text: '完成' }])
  const first = await runner.start({ title: '写文件', messages: [{ role: 'user', content: '写一下' }] })
  const pending = approvals.pending()[0]
  approvals.decide([pending.id], 'APPROVE')

  await runner.resume(first.jobId)
  assert.equal(executed.length, 1)
  // 断点已删，想再恢复也没有入口了
  await assert.rejects(() => runner.resume(first.jobId), /不存在|已被清理/)
  assert.equal(executed.length, 1)
})
