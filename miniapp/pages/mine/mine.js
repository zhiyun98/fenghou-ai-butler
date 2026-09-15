const { syncTabBar } = require('../../tabbar')

Page({
  data: {
    baseUrl: '',
    token: '',
    platformUrl: '',
    saved: false,
    testing: false,
    testStatus: 'idle',
    testMessage: '',
    showToken: false,
  },

  onShow() {
    syncTabBar(this)
    this.setData({
      baseUrl: wx.getStorageSync('fenghou_base_url') || '',
      token: wx.getStorageSync('fenghou_token') || '',
      platformUrl: wx.getStorageSync('fenghou_platform_url') || '',
      testStatus: 'idle',
      testMessage: '',
    })
  },

  inputUrl(e) { this.setData({ baseUrl: e.detail.value }) },
  inputToken(e) { this.setData({ token: e.detail.value }) },
  inputPlatform(e) { this.setData({ platformUrl: e.detail.value }) },

  normalizeUrl(value) {
    return String(value || '').trim().replace(/\/$/, '')
  },

  save() {
    const baseUrl = this.normalizeUrl(this.data.baseUrl)
    const token = String(this.data.token || '').trim()
    const platformUrl = this.normalizeUrl(this.data.platformUrl)
    if (!baseUrl) {
      wx.showToast({ title: '请填写桌面通道地址', icon: 'none' })
      return
    }
    if (!/^https?:\/\/[^\s/]+/i.test(baseUrl)) {
      wx.showToast({ title: '地址需以 http:// 或 https:// 开头', icon: 'none' })
      return
    }
    if (!token) {
      wx.showToast({ title: '请填写访问令牌', icon: 'none' })
      return
    }
    wx.setStorageSync('fenghou_base_url', baseUrl)
    wx.setStorageSync('fenghou_token', token)
    wx.setStorageSync('fenghou_platform_url', platformUrl)
    this.setData({ baseUrl, token, platformUrl, saved: true, testStatus: 'idle', testMessage: '' })
    setTimeout(() => this.setData({ saved: false }), 1800)
  },

  toggleToken() { this.setData({ showToken: !this.data.showToken }) },

  testConnection() {
    const baseUrl = this.normalizeUrl(this.data.baseUrl || wx.getStorageSync('fenghou_base_url'))
    const token = String(this.data.token || wx.getStorageSync('fenghou_token') || '').trim()
    if (!baseUrl || !token) {
      wx.showToast({ title: '先填写并保存连接配置', icon: 'none' })
      return
    }
    this.setData({ testing: true, testStatus: 'checking', testMessage: '正在连接桌面端…' })
    wx.request({
      url: baseUrl,
      method: 'GET',
      header: { 'x-fenghou-token': token },
      timeout: 8000,
      success: (res) => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          this.setData({ testStatus: 'success', testMessage: '连接成功，桌面端已准备就绪' })
        } else {
          this.setData({ testStatus: 'error', testMessage: `连接返回状态 ${res.statusCode}，请检查地址` })
        }
      },
      fail: () => this.setData({ testStatus: 'error', testMessage: '连接失败，请确认桌面端在线且已开放远控通道' }),
      complete: () => this.setData({ testing: false }),
    })
  },

  clearLocalData() {
    wx.showModal({
      title: '清除本地记录',
      content: '将清除本机保存的会话和标题，连接配置会保留。',
      success: (res) => {
        if (!res.confirm) return
        wx.removeStorageSync('fenghou_messages')
        wx.removeStorageSync('fenghou_session_title')
        wx.showToast({ title: '已清除', icon: 'success' })
      },
    })
  },

  logout() {
    wx.showModal({
      title: '退出登录',
      content: '退出后需要重新进行微信授权，连接配置不会删除。',
      success: (res) => {
        if (!res.confirm) return
        wx.removeStorageSync('fenghou_access_token')
        wx.removeStorageSync('fenghou_refresh_token')
        wx.removeStorageSync('fenghou_user_id')
        wx.removeStorageSync('fenghou_device_id')
        wx.removeStorageSync('fenghou_agent_id')
        wx.reLaunch({ url: '/pages/login/login' })
      },
    })
  },
})
