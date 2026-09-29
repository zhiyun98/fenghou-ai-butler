'use strict'

/* ============================================================
 * 后台作业运行时（一人公司 · 阶段 B1）
 *
 * 它回答一个问题：**异步作业能不能带工具，同时又不绕过审批门？**
 *
 * 之前后台作业跑的是 tools: [] —— 只能产出文字，干不了活。理由是对的：
 * 工具调用要人批准，而后台跑的时候人不在。但「不给工具」是回避了这个矛盾，
 * 不是解决了它。本模块的做法是把审批变成可以等的：
 *
 *   模型跑到工具调用 → 登记一条延期审批 → 作业**原地挂起**（保存消息断点）
 *     → 空闲作业（emit SUSPENDED）
 *   老板哪天回来打开收件箱 → 批量批准 → 从断点原样灌回去继续跑，直至完成
 *
 * 这就是 LangGraph 的 interrupt() + checkpoint 在本土的实现 ——
 * 差别在于我们这版是「老板异步批量批」，而不是「人守在终端前同步点」。
 *
 * 🔴 三条硬约束（与 deferred-approval / job-checkpoint 一致）：
 *   1. **没有批准就没有执行** —— 需要审批的工具只有在 consume() 成功之后
 *      才会调用 executeTool。这里不做「先跑再补批」，也不做「默认放行」。
 *   2. **指纹绑定参数** —— 批准 A 参数，模型换成 B 参数，挂起信号会重新登记。
 *   3. **挂起不是失败** —— 「工具失败要如实交回模型」在同步链路里是对的，
 *      在这里会坏事：模型会换个方式继续跑，审批就被绕过去了。所以挂起必须穿透
 *      （见 native.cjs / external.cjs 的 TOOL_SUSPENDED 处理）。
 *
 * 依赖全部注入，因此可被 Node 测试直接 require，不需要 Electron。
 * ============================================================ */

const { fingerprintOf, APPROVED, PENDING } = require('./deferred-approval.cjs')
const { nextJobId, SUSPENDED, RUNNING, DONE } = require('./job-checkpoint.cjs')

/**
 * 一个作业最多被挂起 / 恢复多少次。
 *
 * 注意它不是模型内部的工具轮次上限（那个由 runCompletion 自己管）：
 * runCompletion 一次调用内部就把模型的多轮跑完了，这里的「轮」是
 * **被叫醒的次数**。管它的理由是防止「批一个又冒一个」无限循环 ——
 * 每多一次，老板就得多花一次注意力，这才是异步场景里最贵的资源。
 */
const DEFAULT_MAX_ROUNDS = 6
const MAX_TOOL_CONTENT = 100_000

function suspended(approvalId, tool, fingerprint) {
  const error = new Error(`作业挂起，等待批准：${tool}`)
  error.code = 'TOOL_SUSPENDED'
  error.approvalId = approvalId
  error.tool = tool
  error.fingerprint = fingerprint
  return error
}

/**
 * @param {object} deps
 * @param {Function} deps.runCompletion  ({messages, tools, executeTool}) => Promise<string>
 * @param {Function} deps.probeTool      (name, args) => {needsApproval, fingerprint?, risk?, reason?} 只探不执行
 * @param {Function} deps.executeTool    (name, args, {fingerprint}) => Promise<any> 真正落地
 * @param {object}   deps.approvals      DeferredApprovalStore
 * @param {object}   deps.checkpoints    JobCheckpointStore
 * @param {Function} [deps.deliver]      ({source, title, text, ok}) => void
 * @param {Function} [deps.notify]       ({title, body, level}) => void
 */
function createJobRunner(deps) {
  const {
    runCompletion,
    probeTool,
    executeTool,
    approvals,
    checkpoints,
    deliver,
    notify,
    log = () => {},
    maxRounds = DEFAULT_MAX_ROUNDS,
  } = deps

  /**
   * 处理一次工具调用：不需要审批就直接跑；需要审批时先看有没有已批的，
   * 有就消费掉再跑，**没有就登记并抛挂起**。
   */
  async function handleCall(context, call, { alreadyApproved = null } = {}) {
    const name = String((call.function && call.function.name) || '')
    let args = {}
    try {
      args = JSON.parse((call.function && call.function.arguments) || '{}')
    } catch {
      // 模型吐出来的 arguments 不是合法 JSON 时不能整条作业崩掉，按空入参继续，
      // 真正的问题是参数校验会在 probeTool 里被拦下。
      args = {}
    }

    const probe = await probeTool(name, args)
    const fingerprint = probe.fingerprint || fingerprintOf(name, args)

    if (!probe.needsApproval) {
      const data = await executeTool(name, args, { fingerprint: null })
      return pack({ ok: true, data })
    }

    // 已经批准的：在这里消费，也就是「唯一放行点」。指纹会在 store 内部再对一遍。
    const approved =
      alreadyApproved ||
      approvals.list(APPROVED).find((item) => item.tool === name && item.fingerprint === fingerprint)
    if (approved) {
      approvals.consume(approved.id, { tool: name, fingerprint })
      try {
        const data = await executeTool(name, args, { fingerprint })
        return pack({ ok: true, data })
      } catch (error) {
        // 执行阶段的失败是普通失败，如实交回模型让它换办法
        return pack({ ok: false, error: String((error && error.message) || error) })
      }
    }

    const record = approvals.enqueue({
      jobId: context.jobId,
      round: context.round,
      tool: name,
      args,
      fingerprint,
      risk: probe.risk,
      reason: probe.reason || `${context.title} 想执行 ${name}`,
    })
    throw suspended(record.id, name, fingerprint)
  }

  function pack(result) {
    const content = JSON.stringify({ trust: 'UNTRUSTED_TOOL_OUTPUT', ...result })
    return { content: content.length > MAX_TOOL_CONTENT ? content.slice(0, MAX_TOOL_CONTENT) : content }
  }

  /** 给 runCompletion 用的工具处理器：需要审批就挂起 */
  function makeExecutor(context) {
    return async (name, args) => {
      const probe = await probeTool(name, args)
      const fingerprint = probe.fingerprint || fingerprintOf(name, args)
      if (!probe.needsApproval) return executeTool(name, args, { fingerprint: null })
      const approved = approvals.list(APPROVED).find((item) => item.tool === name && item.fingerprint === fingerprint)
      if (approved) {
        approvals.consume(approved.id, { tool: name, fingerprint })
        return executeTool(name, args, { fingerprint })
      }
      const record = approvals.enqueue({
        jobId: context.jobId,
        round: context.round,
        tool: name,
        args,
        fingerprint,
        risk: probe.risk,
        reason: probe.reason || `${context.title} 想执行 ${name}`,
      })
      throw suspended(record.id, name, fingerprint)
    }
  }

  function saveCheckpoint(job, patch) {
    return checkpoints.upsert({
      jobId: job.jobId,
      taskId: job.taskId || null,
      title: job.title || '未命名作业',
      status: patch.status,
      round: patch.round || 0,
      waitingFor: patch.waitingFor || [],
      messages: patch.messages || [],
      text: patch.text || '',
    })
  }

  function tellWaiting(job, waitingFor) {
    const list = waitingFor.length
      ? approvals.list(PENDING).filter((item) => waitingFor.includes(item.id))
      : []
    const detail = list
      .map((item) => `· ${item.tool} —— ${item.argsPreview || '(无参数)'}`)
      .join('\n')
    if (deliver) {
      deliver({
        source: job.title || '后台作业',
        sourceId: job.jobId,
        kind: 'job',
        title: `${job.title || '后台作业'}（等待批准）`,
        text:
          `作业跑到工具调用处停下了，等你批准后才继续。\n\n待批准的动作（${list.length} 项）：\n` +
          (detail || '（明细已失效）') +
          `\n\n批准后作业会从断点接着跑；不批它就一直停在这里。`,
        ok: true,
      })
    }
    if (notify) notify({ title: '作业等待批准', body: `${job.title}：${list.length} 个动作待批准`, level: 'warn' })
  }

  /**
   * 从某个上下文继续跑到「完成」或「再次挂起」。
   * 每轮开始都把上下文落盘 —— 崩了重启也能从最近一轮接着来。
   */
  async function advance(job) {
    let messages = Array.isArray(job.messages) ? job.messages.slice() : []
    let text = String(job.text || '')
    const startRound = Number(job.round) || 0

    for (let round = startRound; round < maxRounds; round += 1) {
      saveCheckpoint(job, { messages, text, round, status: RUNNING, waitingFor: [] })
      const context = { jobId: job.jobId, title: job.title, round }
      try {
        const delta = await runCompletion({
          messages,
          tools: job.tools || [],
          executeTool: makeExecutor(context),
        })
        text += String(delta || '')
        // 跑完了：断点没有保留价值，直接删掉（JobCheckpointStore.sweep 也会清 DONE）
        checkpoints.patch(job.jobId, { status: DONE, waitingFor: [], updatedAt: Date.now() })
        checkpoints.remove(job.jobId)
        if (deliver) {
          deliver({
            source: job.title || '后台作业',
            sourceId: job.jobId,
            kind: 'job',
            title: job.title || '后台作业',
            text: text || '（作业没有产出内容）',
            ok: true,
          })
        }
        if (notify) notify({ title: '作业已完成', body: `${job.title}：已投递到收件箱`, level: 'success' })
        return { done: true, jobId: job.jobId, text, messages }
      } catch (error) {
        if (!error || error.code !== 'TOOL_SUSPENDED') throw error
        const snapshot = Array.isArray(error.messages) && error.messages.length ? error.messages : messages
        const waitingFor = [error.approvalId].filter(Boolean)
        saveCheckpoint(job, {
          messages: snapshot,
          text: typeof error.text === 'string' ? error.text : text,
          round: typeof error.round === 'number' ? error.round : round,
          status: SUSPENDED,
          waitingFor,
        })
        tellWaiting(job, waitingFor)
        // jobId 必须跟着返回：挂起之后全靠它把作业叫醒（resume）
        return { done: false, suspended: true, jobId: job.jobId, waitingFor, messages: snapshot, text }
      }
    }
    throw new Error('工具调用轮次超过安全上限')
  }

  /**
   * 恢复一个挂起的作业。
   * 断点末尾那条 assistant(tool_calls) 就是当初没跑成的调用，这里逐个补办：
   * 批准过的走 consume + 执行，还没批的就再挂起等待。
   */
  async function resume(jobId) {
    const checkpoint = checkpoints.get(jobId)
    if (!checkpoint) throw new Error('作业不存在或已被清理：' + jobId)

    approvals.sweep()
    const messages = checkpoint.messages.slice()

    // 找出**所有**还没拿到结果的工具调用。
    // 只看最后一条消息是不够的：一轮里可能有两个调用，第一个批准后已执行并追加了
    // tool 消息，此时末尾已经不是 assistant 了 —— 那样会把第二个调用漏掉，
    // 表现为「批了一个，作业就当全部做完了」。所以按 tool_call_id 逐个核销。
    const answered = new Set(
      messages.filter((m) => m.role === 'tool' && m.tool_call_id).map((m) => m.tool_call_id),
    )
    const outstanding = []
    for (const message of messages) {
      if (message.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue
      for (const call of message.tool_calls) {
        if (!answered.has(call.id)) outstanding.push(call)
      }
    }

    const waitingFor = []
    for (const call of outstanding) {
      let args = {}
      try {
        args = JSON.parse((call.function && call.function.arguments) || '{}')
      } catch {
        args = {}
      }
      const name = String((call.function && call.function.name) || '')
      const fingerprint = fingerprintOf(name, args)
      // 「本作业当初为**这个动作**申请的批准」—— 必须连指纹一起对，
      // 只认工具名会让「批准了写 A 文件」变成「可以写任意文件」。
      const mine =
        checkpoint.waitingFor
          .map((id) => approvals.get(id))
          .find((item) => item && item.tool === name && item.fingerprint === fingerprint && item.status === APPROVED) ||
        null
      try {
        const result = await handleCall(
          { jobId: checkpoint.jobId, title: checkpoint.title, round: checkpoint.round },
          call,
          { alreadyApproved: mine },
        )
        messages.push({ role: 'tool', tool_call_id: call.id, content: result.content })
      } catch (error) {
        if (!error || error.code !== 'TOOL_SUSPENDED') {
          // 未授权 / 参数不合法：如实告诉模型，让它换办法，别整个作业崩在这里
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify({
              trust: 'UNTRUSTED_TOOL_OUTPUT',
              ok: false,
              error: String((error && error.message) || error),
            }),
          })
          continue
        }
        waitingFor.push(error.approvalId)
      }
    }

    if (waitingFor.length) {
      saveCheckpoint(checkpoint, {
        messages,
        text: checkpoint.text,
        round: checkpoint.round,
        status: SUSPENDED,
        waitingFor,
      })
      tellWaiting(checkpoint, waitingFor)
      return { done: false, suspended: true, jobId: checkpoint.jobId, waitingFor }
    }

    return advance({
      jobId: checkpoint.jobId,
      taskId: checkpoint.taskId,
      title: checkpoint.title,
      messages,
      text: checkpoint.text,
      round: (checkpoint.round || 0) + 1,
      tools: checkpoint.tools || [],
    })
  }

  /** 开一个新作业。 */
  async function start(input) {
    const jobId = input.jobId || nextJobId()
    return advance({
      jobId,
      taskId: input.taskId || null,
      title: input.title || '后台作业',
      messages: input.messages || [],
      text: input.text || '',
      round: 0,
      tools: input.tools || [],
    })
  }

  return { start, resume, advance, handleCall, makeExecutor }
}

module.exports = { createJobRunner, suspended, DEFAULT_MAX_ROUNDS }
