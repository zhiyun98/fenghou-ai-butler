const { request } = require('../../api')
Page({
  data: { baseUrl: '', token: '', text: '', reply: '', busy: false, error: '', messages: [] },
  onLoad() {
    let userId = wx.getStorageSync('fenghou_user_id')
    if (!userId) { userId = `miniapp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`; wx.setStorageSync('fenghou_user_id', userId) }
    this.setData({ baseUrl: wx.getStorageSync('fenghou_base_url') || '', token: wx.getStorageSync('fenghou_token') || '', messages: wx.getStorageSync('fenghou_messages') || [], userId })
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
    try {
      const prompt = text.trim(); const r = await request(baseUrl, token, prompt, this.data.userId)
      if (r.ok) { const messages = [...this.data.messages, { role: 'user', content: prompt }, { role: 'assistant', content: r.reply || '已完成' }]; wx.setStorageSync('fenghou_messages', messages); this.setData({ reply: r.reply || '已完成', messages, text: '' }) }
      else this.setData({ error: r.reason || '执行失败' })
    }
    catch (e) { this.setData({ error: e.errMsg || '连接失败' }) }
    finally { this.setData({ busy: false }) }
  },
  clearMessages() { wx.removeStorageSync('fenghou_messages'); this.setData({ messages: [], reply: '', error: '' }) },
  newChat() { wx.navigateTo({ url: '/pages/chat/chat' }) },
  openSession() { wx.navigateTo({ url: '/pages/chat/chat?id=main' }) },
  onPullDownRefresh() { this.onLoad(); wx.stopPullDownRefresh() },
})
