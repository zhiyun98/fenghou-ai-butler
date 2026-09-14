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

// 微信登录换取风候会话（服务端实现后启用）
const login = (baseUrl, code) => new Promise((resolve, reject) => {
  wx.request({ url: `${baseUrl.replace(/\/$/, '')}/api/v1/miniapp/session`, method: 'POST', data: { code }, success: r => resolve(r.data), fail: reject })
})
module.exports.login = login
