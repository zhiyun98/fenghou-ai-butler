/**
 * 智能体运行时注册表。
 *
 * 为什么要有这一层：
 *   风候的「模型调用 + 工具执行循环」原本是一个具体实现（直连 OpenAI 兼容接口）。
 *   将来可能换成外部基座（OpenClaw / Hermes Agent 之类）跑在本机、由我们委托调用。
 *   与其到时候把主进程大改一遍，不如先把**接口**定下来 —— 主进程只认识接口，
 *   具体实现放进来注册即可。
 *
 * 运行时接口（唯一必须实现的方法）：
 *
 *   runCompletion({
 *     messages,        // 对话消息数组（含 system / user / assistant / tool）
 *     onDelta,         // 流式增量回调（可选）
 *     onReasoning,     // 思考过程增量回调（可选）
 *     signal,          // AbortSignal，用于取消与超时（可选）
 *     tools,           // 可调用工具定义（可选，来自 tool-registry）
 *     executeTool,     // (name, args) => Promise<any>，由调用方提供（可选）
 *     maxToolRounds,   // 工具轮次上限（可选）
 *   }) => Promise<string>   // 完整的回复文本
 *
 * 两条不可退让的边界（写在这里，因为换实现时最容易被绕过）：
 *   1. **executeTool 由调用方提供**。运行时只负责「模型说要调什么」，不负责「能不能调」。
 *      授权、入参校验、一次性审批都在风候这一侧完成 —— 外部基座自带的权限模型
 *      替代不了审计与指纹绑定的语义。
 *      ⚠️ 注意（2026-09-18 实测）：这条边界只在「基座把 tool_calls 回传给我们、由我们调 executeTool」
 *      时成立。OpenClaw / Hermes 的 /v1/chat/completions 是「远程执行器」，不回传 tool_calls、
 *      工具在基座侧执行，审批门对该类基座**结构上挂不上**。详见 ADR-0003「关键更正」与
 *      docs/architecture/0003-s0-runbook.md §13/§14。native 运行时不受此影响。
 *   2. **运行时不碰会话存储**。谁写会话由调用方决定（ADR-0001：会话内容客户端为权威）。
 */

/** 未显式选择运行时用这个。 */
const DEFAULT_RUNTIME_ID = 'native'

/** 接口里必须实现的方法。缺任何一个都说明实现不完整，注册时直接拒绝。 */
const REQUIRED_METHODS = ['runCompletion']

/** id → 运行时条目 */
const registry = new Map()

/**
 * 把运行时实现的描述字段收敛成一份冻结的条目。
 *
 * 冻结是为了防止使用方顺手改掉 label / capabilities —— 那些字段是给界面看的，
 * 被就地改写会让「界面上显示的」和「实际跑的」悄悄分叉。
 */
function normalize(runtime) {
  if (!runtime || typeof runtime !== 'object') throw new TypeError('运行时必须是一个对象')

  const id = String(runtime.id || '').trim()
  if (!id) throw new Error('运行时必须声明 id')

  for (const method of REQUIRED_METHODS) {
    if (typeof runtime[method] !== 'function') throw new Error(`运行时 ${id} 缺少 ${method}()`)
  }

  const capabilities = runtime.capabilities && typeof runtime.capabilities === 'object'
    ? runtime.capabilities
    : {}

  return Object.freeze({
    id,
    label: String(runtime.label || id),
    kind: String(runtime.kind || 'builtin'),
    description: String(runtime.description || ''),
    capabilities: Object.freeze({
      // 三项都是「界面需要据此决定怎么渲染」的能力，不是装饰。
      tools: capabilities.tools === true,        // 支持工具调用（多轮往返）
      streaming: capabilities.streaming === true, // 支持流式增量
      reasoning: capabilities.reasoning === true, // 能单独回传思考过程
    }),
    runCompletion: runtime.runCompletion,
  })
}

/**
 * 注册一个运行时。同 id 重复注册按「后者覆盖」处理 ——
 * 开发期反复接线比抛出重复错误更实用，且不会留下两个同名实现并存的状态。
 */
function register(runtime) {
  const entry = normalize(runtime)
  registry.set(entry.id, entry)
  return entry
}

/** 是否已注册某个 id。 */
function has(id) {
  return registry.has(String(id || '').trim())
}

/** 已注册的所有 id，按注册顺序。 */
function ids() {
  return [...registry.keys()]
}

/** 给界面看的清单（可序列化，不含函数）。 */
function list() {
  return [...registry.values()].map((entry) => ({
    id: entry.id,
    label: entry.label,
    kind: entry.kind,
    description: entry.description,
    capabilities: { ...entry.capabilities },
  }))
}

/**
 * 按 id 取运行时。
 *
 * 取不到时**回退到内置实现**而不是抛错：settings.json 是可以被手改的，
 * 里面留一个早已删除的运行时 id 属于可预料的状况。此时让用户「开不了应用」
 * 是最差的选择 —— 回退 + 一条 warn 日志，功能可用且留下了排查线索。
 */
function resolve(id) {
  const key = String(id || '').trim() || DEFAULT_RUNTIME_ID
  const found = registry.get(key)
  if (found) return found

  const fallback = registry.get(DEFAULT_RUNTIME_ID)
  if (!fallback) {
    // 连内置实现都没有：这是接线错误，必须显式失败，不要静默装作没事。
    throw new Error(`运行时 ${key} 未注册，且内置运行时 ${DEFAULT_RUNTIME_ID} 也不可用`)
  }
  console.warn(`[运行时] 未找到「${key}」，已回退到「${DEFAULT_RUNTIME_ID}」`)
  return fallback
}

/** 仅供测试与热重载使用。 */
function reset() {
  registry.clear()
}

module.exports = { DEFAULT_RUNTIME_ID, REQUIRED_METHODS, register, has, ids, list, resolve, reset }
