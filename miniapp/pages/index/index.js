const { request } = require('../../api')
Page({
  data: { baseUrl: '', token: '', text: '', reply: '', busy: false, error: '' },
  onLoad() {
    this.setData({ baseUrl: wx.getStorageSync('fenghou_base_url') || '', token: wx.getStorageSync('fenghou_token') || '' })
  },
  save(e) {
    const { baseUrl, token } = e.detail.value
    wx.setStorageSync('fenghou_base_url', baseUrl.trim()); wx.setStorageSync('fenghou_token', token.trim())
    this.setData({ baseUrl: baseUrl.trim(), token: token.trim() })
  },
  input(e) { this.setData({ text: e.detail.value }) },
  async send() {
    const { baseUrl, token, text } = this.data
    if (!baseUrl || !token || !text.trim() || this.data.busy) return
    this.setData({ busy: true, reply: '', error: '' })
    try { const r = await request(baseUrl, token, text.trim()); this.setData(r.ok ? { reply: r.reply || '已完成' } : { error: r.reason || '执行失败' }) }
    catch (e) { this.setData({ error: e.errMsg || '连接失败' }) }
    finally { this.setData({ busy: false }) }
  },
})
