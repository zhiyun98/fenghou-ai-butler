'use strict'

/* ============================================================
 * 服务端推送（SSE）客户端 —— 对应开发计划的 M-Stream
 *
 * 为什么自己写而不是装包：
 *   1. 只用到很小一部分能力（读事件、重连、心跳超时），装包就得跟着它的重连策略走；
 *   2. 重连退避必须与 platform-connection.cjs 的阶梯共用，否则两套节奏会互相打架；
 *   3. 不新增依赖 —— 打包体积与第三方许可清单都不用动。
 *
 * 拆成独立文件是为了让解析器保持纯函数，能脱离 electron 与网络单测。
 * ============================================================ */

const http = require('node:http')
const https = require('node:https')
const { URL } = require('node:url')
const { backoffDelay, createConnectionState } = require('./platform-connection.cjs')

/**
 * 事件分隔符。
 * 这里刻意**不**预先把 \r\n 归一化成 \n：一个分片可能正好落在 \r 与 \n 之间，
 * 归一化会把「上一块的 \r」与「下一块的 \n」拼成假的空行，凭空切出一个残缺事件。
 */
const SEPARATORS = ['\r\n\r\n', '\n\n']

function findSeparator(buffer) {
  let best = null
  for (const separator of SEPARATORS) {
    const at = buffer.indexOf(separator)
    if (at !== -1 && (best === null || at < best.at)) best = { at, length: separator.length }
  }
  return best
}

/** 解析一个事件块；只有注释或字段不完整时返回 null（例如代理插入的保活注释行）。 */
function parseBlock(raw) {
  let event = 'message'
  let id = null
  const data = []
  for (const line of raw.split('\n')) {
    const clean = line.endsWith('\r') ? line.slice(0, -1) : line
    if (clean === '' || clean.startsWith(':')) continue
    const colon = clean.indexOf(':')
    const field = colon === -1 ? clean : clean.slice(0, colon)
    let value = colon === -1 ? '' : clean.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') event = value
    else if (field === 'data') data.push(value)
    else if (field === 'id') id = value
  }
  if (data.length === 0) return null
  return { event, id, data: data.join('\n') }
}

/** 增量解析器：喂入任意切分的文本分片，吐出完整事件。 */
function createSseParser() {
  let buffer = ''
  return {
    push(chunk) {
      buffer += chunk
      const events = []
      let found
      while ((found = findSeparator(buffer))) {
        const raw = buffer.slice(0, found.at)
        buffer = buffer.slice(found.at + found.length)
        const event = parseBlock(raw)
        if (event) events.push(event)
      }
      return events
    },
    reset() {
      buffer = ''
    },
  }
}

class SseClient {
  constructor(options = {}) {
    this.url = options.url
    this.headers = options.headers || {}
    this.tuning = options.tuning || {}
    this.onEvent = options.onEvent || (() => {})
    this.onStateChange = options.onStateChange || (() => {})
    /** 服务端明确拒绝时回调（带状态码）：调用方据此长期退回轮询，而不是无休止重连。 */
    this.onRejected = options.onRejected || (() => {})

    this.state = createConnectionState()
    this.parser = createSseParser()
    this.request = null
    this.token = null
    this.retryTimer = null
    this.idleTimer = null
    this.attempt = 0
    this.receivedAnything = false
    this.stopped = true
  }

  start() {
    if (!this.stopped) return
    this.stopped = false
    this.connect()
  }

  stop() {
    this.stopped = true
    this.clearRetryTimer()
    this.discardConnection()
    this.parser.reset()
  }

  snapshot() {
    return { ...this.state.snapshot(), attempt: this.attempt, connected: Boolean(this.request) }
  }

  connect() {
    if (this.stopped) return
    let target
    try {
      target = new URL(this.url)
    } catch (invalid) {
      this.fail(new Error(`推送地址无效：${this.url}`))
      return
    }
    const secure = target.protocol === 'https:'
    const transport = secure ? https : http
    // 每次连接发一个令牌：旧连接迟到的回调（destroy 触发的 aborted、服务端半关后的 end）
    // 一律靠它作废，否则一次断线会被记成两次失败、还会漏出多余的重连定时器。
    const token = {}
    this.token = token
    const request = transport.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (secure ? 443 : 80),
      path: `${target.pathname}${target.search}`,
      method: 'GET',
      headers: { accept: 'text/event-stream', 'cache-control': 'no-cache', ...this.headers },
    })
    this.request = request
    request.on('response', (response) => {
      if (!this.isCurrent(token)) {
        response.resume()
        return
      }
      this.onResponse(response, token)
    })
    request.on('error', (error) => {
      if (!this.isCurrent(token)) return
      this.fail(error)
    })
    request.end()
  }

  isCurrent(token) {
    return this.token === token
  }

  onResponse(response, token) {
    this.armIdleTimer()
    if (response.statusCode !== 200) {
      // 先把响应体丢掉再重连，否则 socket 会挂在那里不释放。
      response.resume()
      const error = new Error(`推送端点返回 ${response.statusCode}`)
      error.status = response.statusCode
      this.onRejected(response.statusCode)
      this.fail(error)
      return
    }
    this.receivedAnything = false
    response.setEncoding('utf8')
    response.on('data', (chunk) => {
      if (!this.isCurrent(token)) return
      this.armIdleTimer()
      for (const event of this.parser.push(chunk)) {
        // 收到真实数据才把退避阶梯清零：否则「连上就被立刻切断」会退化成不停重连。
        if (!this.receivedAnything) {
          this.receivedAnything = true
          this.attempt = 0
        }
        if (this.state.markOk()) this.emitState()
        this.onEvent(event)
      }
    })
    response.on('end', () => {
      if (!this.isCurrent(token)) return
      this.fail(new Error('推送连接被服务端关闭'))
    })
    response.on('error', (error) => {
      if (!this.isCurrent(token)) return
      this.fail(error)
    })
  }

  fail(error) {
    this.discardConnection()
    if (this.stopped) return
    // 同一次断线可能从多条路径报进来（静默超时、aborted、end）。
    // 已经排好重连就直接返回，避免重复计次并漏出多余的定时器。
    if (this.retryTimer) return
    this.attempt += 1
    const delay = backoffDelay(this.attempt, this.tuning.streamBackoffMs)
    this.state.markFailure(error, delay)
    this.emitState()
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.parser.reset()
      this.connect()
    }, delay)
    this.retryTimer.unref?.()
  }

  /** 作废当前连接：令牌置空让迟到回调失效，再销毁请求并释放 socket。 */
  discardConnection() {
    this.token = null
    this.clearIdleTimer()
    const request = this.request
    this.request = null
    if (!request) return
    // destroy() 会再抛一次 'aborted'。留一个空监听是必须的 ——
    // 否则没有 error 监听者的 ClientRequest 会把它当未捕获错误直接抛出进程。
    request.on('error', () => {})
    request.destroy()
  }

  armIdleTimer() {
    this.clearIdleTimer()
    const timeout = Number(this.tuning.streamIdleTimeoutMs) || 0
    if (timeout <= 0) return
    // 静默超时：心跳正常时永远不会触发；一旦链路被中间设备悄悄掐断，靠它主动重连。
    this.idleTimer = setTimeout(() => this.fail(new Error('推送通道静默超时')), timeout)
    this.idleTimer.unref?.()
  }

  clearIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  clearRetryTimer() {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
  }

  emitState() {
    this.onStateChange(this.snapshot())
  }
}

module.exports = { SseClient, createSseParser, parseBlock, findSeparator, SEPARATORS }
