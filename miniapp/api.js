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

const platformRequest = (serverUrl, accessToken, path, method = 'GET', data) => new Promise((resolve, reject) => {
  if (!serverUrl) { reject(new Error('请先配置风候服务端地址')); return }
  wx.request({
    url: `${serverUrl.replace(/\/$/, '')}${path}`,
    method,
    data,
    header: { 'content-type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
    timeout: 15000,
    success: (res) => resolve(res.data),
    fail: reject,
  })
})

const login = (serverUrl, code) => platformRequest(serverUrl, '', '/api/v1/miniapp/session', 'POST', { code })
const bindDevice = (serverUrl, accessToken, clientDeviceId, name) =>
  platformRequest(serverUrl, accessToken, '/api/v1/miniapp/devices', 'POST', { clientDeviceId, name })
const listDevices = (serverUrl, accessToken) => platformRequest(serverUrl, accessToken, '/api/v1/devices')
const listAgents = (serverUrl, accessToken) => platformRequest(serverUrl, accessToken, '/api/v1/agents')
const unbindDevice = (serverUrl, accessToken, deviceId) =>
  platformRequest(serverUrl, accessToken, `/api/v1/miniapp/devices/${encodeURIComponent(deviceId)}`, 'DELETE')
const createTask = (serverUrl, accessToken, payload, idempotencyKey) => new Promise((resolve, reject) => {
  wx.request({
    url: `${serverUrl.replace(/\/$/, '')}/api/v1/tasks`, method: 'POST', data: payload,
    header: { 'content-type': 'application/json', Authorization: `Bearer ${accessToken}`, 'Idempotency-Key': idempotencyKey },
    timeout: 15000, success: r => resolve(r.data), fail: reject,
  })
})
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

module.exports = { request, login, bindDevice, listDevices, listAgents, unbindDevice, createTask, getTask, getTaskEvents, cancelTask, waitTask }
