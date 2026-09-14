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

module.exports = { request }

const platformRequest = (baseUrl, path, token, data, method = 'POST') => new Promise((resolve, reject) => {
  wx.request({ url: `${baseUrl.replace(/\/$/, '')}${path}`, method, header: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, data, timeout: 15000, success: r => resolve(r.data), fail: reject })
})

const login = (baseUrl) => new Promise((resolve, reject) => {
  wx.login({ success: ({ code }) => platformRequest(baseUrl, '/api/v1/miniapp/session', '', { code }).then(resolve).catch(reject), fail: reject })
})

module.exports.platformRequest = platformRequest
module.exports.login = login

// 微信登录换取风候会话（服务端实现后启用）
const login = (baseUrl, code) => new Promise((resolve, reject) => {
  wx.request({ url: `${baseUrl.replace(/\/$/, '')}/api/v1/miniapp/session`, method: 'POST', data: { code }, success: r => resolve(r.data), fail: reject })
})
module.exports.login = login
