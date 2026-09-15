const { request } = require('../../api')
const { syncTabBar } = require('../../tabbar')
Page({
  data: { baseUrl: '', token: '', text: '', reply: '', busy: false, error: '', messages: [], statusText: '未配置连接', statusClass: 'offline' },
  onLoad() {
    let userId = wx.getStorageSync('fenghou_user_id')
    if (!userId) { userId = `miniapp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`; wx.setStorageSync('fenghou_user_id', userId) }
    const messages = wx.getStorageSync('fenghou_messages') || []
    const savedTitle = wx.getStorageSync('fenghou_session_title') || ''
    const baseUrl = wx.getStorageSync('fenghou_base_url') || ''; const token = wx.getStorageSync('fenghou_token') || ''
    this.setData({ baseUrl, token, statusText: baseUrl && token ? '已配置桌面端' : '未配置连接', statusClass: baseUrl && token ? 'configured' : 'offline', messages, sessions: messages.length ? [{ id: 'main', title: savedTitle || messages.find(m => m.role === 'user')?.content?.slice(0, 18) || '当前会话', preview: messages[messages.length - 1]?.content || '', time: '刚刚' }] : [], userId })
  },
  onShow() {
    // 自定义 tabBar 需要页面主动告知当前下标。放在 onShow 而不是 onLoad：
    // 从别的 tab 切回来时不会再走 onLoad，只在 onLoad 里同步会导致高亮停留在旧页。
    syncTabBar(this)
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
      if (r.ok) { const messages = [...this.data.messages, { role: 'user', content: prompt }, { role: 'assistant', content: r.reply || '已完成' }]; const title = this.data.sessions?.[0]?.title || prompt.slice(0, 18); wx.setStorageSync('fenghou_messages', messages); wx.setStorageSync('fenghou_session_title', title); this.setData({ reply: r.reply || '已完成', messages, sessions: [{ id: 'main', title, preview: r.reply || '已完成', time: '刚刚' }], text: '' }) }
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
