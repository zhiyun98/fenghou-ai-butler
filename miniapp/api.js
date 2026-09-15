// 微信的 require 用显式扩展名（与官方示例一致），少一层解析歧义。
const sse = require('./sse.js')

const request = (baseUrl, token, text, userId) => new Promise((resolve, reject) => {
  wx.request({
    url: `${baseUrl.replace(/\/$/, '')}/command`,
    method: 'POST',
    header: { 'content-type': 'application/json', 'x-fenghou-token': token, 'x-fenghou-user': userId || 'miniapp-user' },
    data: { text },
    timeout: 120000,
    // 保留 HTTP 状态码：调用方需要据此区分「业务失败」与「本地凭据已失效」。
    success: (res) => resolve({ ...(res.data && typeof res.data === 'object' ? res.data : {}), status: res.statusCode }),
    fail: reject,
  })
})

const storageGet = (key) => typeof wx.getStorageSync === 'function' ? wx.getStorageSync(key) : ''
const storageSet = (key, value) => { if (typeof wx.setStorageSync === 'function') wx.setStorageSync(key, value) }
let refreshPromise = null

const rawPlatformRequest = (serverUrl, accessToken, path, method = 'GET', data, extraHeaders = {}) => new Promise((resolve, reject) => {
  wx.request({ url: `${serverUrl.replace(/\/$/, '')}${path}`, method, data,
    header: { 'content-type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}), ...extraHeaders },
    timeout: 15000, success: resolve, fail: reject })
})

/** 401 时只发起一次 refresh，其他并发请求等待同一个结果，避免刷新令牌轮换后互相踢掉。 */
const refreshSession = (serverUrl) => {
  if (refreshPromise) return refreshPromise
  const refreshToken = storageGet('fenghou_refresh_token')
  if (!refreshToken) return Promise.reject(new Error('登录已过期，请重新登录'))
  refreshPromise = rawPlatformRequest(serverUrl, '', '/api/v1/auth/refresh', 'POST', { refreshToken }).then((res) => {
    const result = res.data || {}
    if (res.statusCode < 200 || res.statusCode >= 300 || result.code !== 'OK' || !result.data) throw new Error(result.message || '登录已过期，请重新登录')
    storageSet('fenghou_access_token', result.data.accessToken)
    storageSet('fenghou_refresh_token', result.data.refreshToken)
    return result.data.accessToken
  }).finally(() => { refreshPromise = null })
  return refreshPromise
}

const platformRequest = async (serverUrl, accessToken, path, method = 'GET', data, extraHeaders = {}) => {
  if (!serverUrl) throw new Error('请先配置风候服务端地址')
  const currentToken = storageGet('fenghou_access_token') || accessToken
  let response = await rawPlatformRequest(serverUrl, currentToken, path, method, data, extraHeaders)
  if (response.statusCode === 401 && path !== '/api/v1/auth/refresh') {
    const renewed = await refreshSession(serverUrl)
    response = await rawPlatformRequest(serverUrl, renewed, path, method, data, extraHeaders)
  }
  return response.data
}

const login = (serverUrl, code) => platformRequest(serverUrl, '', '/api/v1/miniapp/session', 'POST', { code })
const bindDevice = (serverUrl, accessToken, clientDeviceId, name) =>
  platformRequest(serverUrl, accessToken, '/api/v1/miniapp/devices', 'POST', { clientDeviceId, name })
const listDevices = (serverUrl, accessToken) => platformRequest(serverUrl, accessToken, '/api/v1/devices')
const listAgents = (serverUrl, accessToken) => platformRequest(serverUrl, accessToken, '/api/v1/agents')
const unbindDevice = (serverUrl, accessToken, deviceId) =>
  platformRequest(serverUrl, accessToken, `/api/v1/miniapp/devices/${encodeURIComponent(deviceId)}`, 'DELETE')
const createTask = (serverUrl, accessToken, payload, idempotencyKey) =>
  platformRequest(serverUrl, accessToken, '/api/v1/tasks', 'POST', payload, { 'Idempotency-Key': idempotencyKey })
const getTask = (serverUrl, accessToken, taskId) => platformRequest(serverUrl, accessToken, `/api/v1/tasks/${encodeURIComponent(taskId)}`)
const getTaskEvents = (serverUrl, accessToken, taskId) => platformRequest(serverUrl, accessToken, `/api/v1/tasks/${encodeURIComponent(taskId)}/events`)
const cancelTask = (serverUrl, accessToken, taskId) => platformRequest(serverUrl, accessToken, `/api/v1/tasks/${encodeURIComponent(taskId)}/cancel`, 'POST', {})
const waitTask = async (serverUrl, accessToken, taskId, onUpdate, options = {}) => {
  const interval = Math.max(500, options.interval || 1500)
  const timeout = Math.max(interval, options.timeout || 120000)
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const task = await getTask(serverUrl, accessToken, taskId)
    if (task.code !== 'OK') throw new Error(task.message || '任务查询失败')
    const events = await getTaskEvents(serverUrl, accessToken, taskId)
    onUpdate && onUpdate(task.data, events.code === 'OK' ? events.data : [])
    if (['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(task.data.status)) return task.data
    await new Promise(resolve => setTimeout(resolve, interval))
  }
  throw new Error('任务处理超时')
}

const TERMINAL_STATUS = ['SUCCEEDED', 'FAILED', 'CANCELLED']

const safeParse = (text) => {
  try { return JSON.parse(text) } catch (e) { return null }
}

/**
 * 订阅任务流（M-Stream）：服务端一有状态变化就推过来，取代按秒轮询。
 *
 * 返回 { supported, done, close }：
 *   - supported 为 false 表示当前基础库不支持分块接收（或请求没建起来）——
 *     调用方应当直接走 waitTask 轮询，行为与没有推送时完全一致。
 *   - done 是 Promise：任务进入终态时兑现为该任务对象；通道不可用/静默超时/被关闭时拒绝，
 *     调用方**必须**在拒绝后回落到 waitTask。这样最坏情况只是「和以前一样慢」，不会更差。
 *   - onUpdate(task, events) 的语义与 waitTask 一致，上层渲染逻辑可以直接复用。
 *
 * 注意微信的 request 超时（默认 60 秒）会掐断长连接，任务跑得久时 done 会被拒绝 ——
 * 这不是故障，回落轮询即可，所以调用方不要把它当错误展示给用户。
 */
const watchTask = (serverUrl, accessToken, taskId, onUpdate, options = {}) => {
  // 服务端心跳默认 20 秒，45 秒收不到任何字节（含心跳）才判定链路已死。
  const idleTimeout = Math.max(1000, Number(options.idleTimeout) || 45000)
  const decoder = sse.createUtf8Decoder()
  const parser = sse.createSseParser()
  let settled = false
  let idleTimer = null
  let events = []
  let lastTask = null
  let resolveDone = null
  let rejectDone = null
  const done = new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject })

  const requestTask = wx.request({
    url: `${serverUrl.replace(/\/$/, '')}/api/v1/tasks/${encodeURIComponent(taskId)}/stream`,
    method: 'GET',
    header: { accept: 'text/event-stream', Authorization: `Bearer ${accessToken}` },
    enableChunked: true,
    responseType: 'arraybuffer',
    success: () => settle(new Error('推送连接已结束')),
    fail: (error) => settle(new Error((error && error.errMsg) || '推送连接失败')),
  })

  function settle(error, task) {
    if (settled) return
    settled = true
    clearIdle()
    try { requestTask.abort() } catch (e) { /* 已结束 */ }
    if (error) rejectDone(error)
    else resolveDone(task)
  }

  function clearIdle() {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
  }

  function armIdle() {
    clearIdle()
    idleTimer = setTimeout(() => settle(new Error('推送通道静默超时')), idleTimeout)
  }

  function applyTask(task) {
    lastTask = task
    onUpdate && onUpdate(task, events)
    if (TERMINAL_STATUS.indexOf(task.status) !== -1) settle(null, task)
  }

  // 基础库没有分块接收能力：立刻把请求收掉并如实报告，别让调用方干等。
  if (!requestTask || typeof requestTask.onChunkReceived !== 'function') {
    try { requestTask && requestTask.abort && requestTask.abort() } catch (e) { /* 尚未建立 */ }
    settled = true
    clearIdle()
    return { supported: false, close: function () {} }
  }

  requestTask.onChunkReceived(function (res) {
    if (settled) return
    armIdle()
    const parsed = parser.push(decoder.push(res.data))
    for (let i = 0; i < parsed.length; i += 1) {
      const item = parsed[i]
      if (item.event === 'ping') continue
      const payload = safeParse(item.data)
      if (!payload) continue
      if (item.event === 'snapshot') {
        events = payload.events || []
        if (payload.task) applyTask(payload.task)
      } else if (item.event === 'status') {
        applyTask(payload)
      } else if (item.event === 'event') {
        events = events.concat([payload])
        onUpdate && onUpdate(lastTask || { status: 'RUNNING' }, events)
      }
    }
  })

  armIdle()
  return {
    supported: true,
    done,
    close: function () { settle(new Error('推送订阅已关闭')) },
  }
}

module.exports = { request, login, bindDevice, listDevices, listAgents, unbindDevice, createTask, getTask, getTaskEvents, cancelTask, waitTask, watchTask }
