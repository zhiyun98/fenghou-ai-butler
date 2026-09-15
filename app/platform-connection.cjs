'use strict'

/* ============================================================
 * 平台连接韧性（对应开发计划的 M-Reconnect）
 *
 * 只放纯逻辑，不依赖 electron，便于单测：
 *   1. readTuning()           —— 可调参数集中一处，且可用环境变量覆盖
 *   2. backoffDelay()         —— 阶梯退避取值
 *   3. createConnectionState()—— 连接状态机（可达性 / 失败计数 / 下次重试）
 *
 * 为什么单独立一个模块：跨网络场景下这些参数需要按现场调，
 * 散落在调度代码里的魔法数字既改不干净、也测不了。
 * ============================================================ */

/** 全部可调参数（唯一来源）。环境变量覆盖见 ENV_MAP。 */
const DEFAULTS = {
  /** 设备心跳：正常间隔 */
  heartbeatIntervalMs: 60_000,
  /** 心跳失败后的退避阶梯（毫秒，按序递增，末项即上限） */
  heartbeatBackoffMs: [30_000, 60_000, 120_000, 300_000],

  /** 任务执行器：空闲时的轮询间隔 */
  executorIntervalMs: 5_000,
  /** 执行器失败后的退避阶梯 */
  executorBackoffMs: [5_000, 15_000, 30_000, 60_000],

  /** 单次平台请求超时（传给 FenghouServerClient） */
  requestTimeoutMs: 5_000,

  /** 流式推送（M-Stream）。关掉即完全退回轮询 —— 服务端未开放该能力或现场排障时用。 */
  streamEnabled: true,
  /**
   * 流可用时的兜底轮询间隔。
   * 流负责「即时唤醒」，轮询只负责兜住漏推的事件，所以这里可以放得很长；
   * 流不可用时仍用 executorIntervalMs，行为与开启推送之前完全一致。
   */
  streamIdlePollMs: 60_000,
  /** 流静默超时：超过这么久没收到任何字节（含心跳）就判定链路已死，主动重连。 */
  streamIdleTimeoutMs: 90_000,
  /** 流的重连退避阶梯 */
  streamBackoffMs: [1_000, 2_000, 5_000, 15_000, 30_000],

  /** 连接恢复后是否对账在跑任务的租约 */
  reconcileOnRecover: true,
}

/** 环境变量 → 参数名。数值型参数。 */
const ENV_MAP = {
  FENGHOU_PLATFORM_HEARTBEAT_MS: 'heartbeatIntervalMs',
  FENGHOU_PLATFORM_EXECUTOR_MS: 'executorIntervalMs',
  FENGHOU_PLATFORM_REQUEST_TIMEOUT_MS: 'requestTimeoutMs',
  FENGHOU_PLATFORM_STREAM_IDLE_POLL_MS: 'streamIdlePollMs',
  FENGHOU_PLATFORM_STREAM_IDLE_TIMEOUT_MS: 'streamIdleTimeoutMs',
}

/** 环境变量 → 参数名。布尔型参数：0/false/off/no 视为关，其余非空值视为开。 */
const ENV_FLAGS = {
  FENGHOU_PLATFORM_STREAM: 'streamEnabled',
}

/** 正整数字符串 → number；非法返回 null（调用方回落到默认值） */
function positiveInt(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null
}

/** 布尔字符串 → boolean；空/未设置返回 null（调用方回落到默认值） */
function readFlag(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null
  return !/^(0|false|off|no|disable|disabled)$/i.test(String(value).trim())
}

/**
 * 读取可调参数：默认值 + 环境变量覆盖。
 * 非法/空值一律忽略并回落，不抛错 —— 配置错误不该让应用起不来。
 * 返回的是深拷贝，调用方改动不会污染 DEFAULTS。
 */
function readTuning(env = {}) {
  const tuning = {
    ...DEFAULTS,
    heartbeatBackoffMs: DEFAULTS.heartbeatBackoffMs.slice(),
    executorBackoffMs: DEFAULTS.executorBackoffMs.slice(),
    streamBackoffMs: DEFAULTS.streamBackoffMs.slice(),
  }
  for (const [key, field] of Object.entries(ENV_MAP)) {
    const n = positiveInt(env[key])
    if (n !== null) tuning[field] = n
  }
  for (const [key, field] of Object.entries(ENV_FLAGS)) {
    const flag = readFlag(env[key])
    if (flag !== null) tuning[field] = flag
  }
  return tuning
}

/**
 * 阶梯退避：第 attempt 次失败取阶梯第 attempt 项（从 1 开始计），
 * 超出长度则固定用末项 —— 上限由配置决定，不在这里再写一个数字。
 */
function backoffDelay(attempt, ladder) {
  if (!Array.isArray(ladder) || ladder.length === 0) return 0
  const index = Math.min(Math.max(Math.floor(attempt), 1), ladder.length) - 1
  return ladder[index]
}

/**
 * 连接状态机。
 *
 * 「可达」取乐观初值：还没失败过就不该在界面上吓唬用户。
 * 失败只影响调度节奏与界面提示，不阻断已在进行中的操作。
 */
function createConnectionState() {
  let reachable = true
  let lastOkAt = 0
  let lastErrorAt = 0
  let lastError = ''
  let failureCount = 0
  let nextRetryAt = 0
  let recovered = false

  return {
    /**
     * 一次平台调用成功。
     * 返回「是否刚从小失败中恢复」—— 调用方据此做一次对账；
     * 只在状态真正翻转时置位，避免界面反复提示。
     */
    markOk(at = Date.now()) {
      const wasFailing = failureCount > 0
      failureCount = 0
      nextRetryAt = 0
      lastOkAt = at
      reachable = true
      if (wasFailing) recovered = true
      return wasFailing
    },

    /**
     * 一次平台调用失败。
     * retryDelayMs 由调度方按自己的阶梯算出，这里只负责记录与算下次重试时刻；
     * 本模块不预设谁是「心跳」谁是「执行器」。
     */
    markFailure(error, retryDelayMs = 0, at = Date.now()) {
      failureCount += 1
      lastErrorAt = at
      lastError = String((error && error.message) || error || '未知错误')
      nextRetryAt = at + Math.max(0, Number(retryDelayMs) || 0)
      reachable = false
      return failureCount
    },

    get failureCount() {
      return failureCount
    },

    /**
     * 只更新「下次重试倒计时」，不动失败计数。
     *
     * 给调度方用：调度方按自己的阶梯算出本次退避时长，
     * 而失败计数已由 markFailure 记过，这里再记一次就会算重。
     * 已恢复（reachable）时忽略，避免状态被迟到的调用改回「重试中」。
     */
    setRetryDelay(retryDelayMs, at = Date.now()) {
      if (reachable) return
      nextRetryAt = at + Math.max(0, Number(retryDelayMs) || 0)
    },

    /** 取走「刚恢复」标记：只上报一次。 */
    takeRecovered() {
      const value = recovered
      recovered = false
      return value
    },

    /** 供 IPC 暴露给界面的快照。 */
    snapshot(now = Date.now()) {
      return {
        reachable,
        lastOkAt,
        lastErrorAt,
        lastError,
        failureCount,
        nextRetryInMs: reachable || !nextRetryAt ? 0 : Math.max(0, nextRetryAt - now),
      }
    },
  }
}

module.exports = {
  DEFAULTS,
  ENV_MAP,
  ENV_FLAGS,
  readTuning,
  readFlag,
  backoffDelay,
  createConnectionState,
}
