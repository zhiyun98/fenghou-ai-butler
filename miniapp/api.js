const request = (baseUrl, token, text, userId) => new Promise((resolve, reject) => {
  wx.request({
    url: `${baseUrl.replace(/\/$/, '')}/command`,
    method: 'POST',
    header: { 'content-type': 'application/json', 'x-fenghou-token': token, 'x-fenghou-user': userId || 'miniapp-user' },
    data: { text },
    timeout: 120000,
    success: (res) => resolve(res.data),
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

module.exports = { request, login, bindDevice, listDevices, unbindDevice, createTask, getTask, getTaskEvents, cancelTask }
