const request = (baseUrl, token, text) => new Promise((resolve, reject) => {
  wx.request({
    url: `${baseUrl.replace(/\/$/, '')}/command`,
    method: 'POST',
    header: { 'content-type': 'application/json', 'x-fenghou-token': token },
    data: { text },
    timeout: 120000,
    success: (res) => resolve(res.data),
    fail: reject,
  })
})

module.exports = { request }
