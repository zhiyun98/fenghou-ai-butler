const { syncTabBar } = require('../../tabbar')

Page({
  data: {
    baseUrl: '',
    online: false,
    checking: false,
    statusText: '未配置连接',
    statusTone: 'offline',
    statusDetail: '配置桌面端地址和令牌后即可连接',
    lastChecked: '',
  },

  onShow() {
    syncTabBar(this)
    this.loadConnection()
  },

  loadConnection() {
    const baseUrl = wx.getStorageSync('fenghou_base_url') || ''
    const token = wx.getStorageSync('fenghou_token') || ''
    this.setData({ baseUrl, online: false, checking: false })
    if (!baseUrl || !token) {
      this.setData({ statusText: '未配置连接', statusTone: 'offline', statusDetail: '配置桌面端地址和令牌后即可连接', lastChecked: '' })
      return
    }
    this.checkConnection()
  },

  checkConnection() {
    const baseUrl = (this.data.baseUrl || wx.getStorageSync('fenghou_base_url') || '').replace(/\/$/, '')
    const token = wx.getStorageSync('fenghou_token') || ''
    if (!baseUrl || !token) {
      this.setData({ statusText: '未配置连接', statusTone: 'offline', statusDetail: '配置桌面端地址和令牌后即可连接' })
      return
    }
    this.setData({ checking: true, statusText: '检测中…', statusTone: 'checking', statusDetail: '正在确认桌面端是否在线' })
    wx.request({
      url: baseUrl,
      method: 'GET',
      header: { 'x-fenghou-token': token },
      timeout: 8000,
      complete: () => {
        const checkedAt = this.formatTime(new Date())
        this.setData({ checking: false, lastChecked: checkedAt })
      },
      success: (res) => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          this.setData({ online: true, statusText: '在线', statusTone: 'online', statusDetail: '桌面端可接收并执行手机指令' })
        } else {
          this.setData({ online: false, statusText: '连接异常', statusTone: 'offline', statusDetail: `桌面端返回状态 ${res.statusCode}，请检查地址和通道` })
        }
      },
      fail: () => {
        this.setData({ online: false, statusText: '未连接', statusTone: 'offline', statusDetail: '无法访问桌面端，请确认电脑已开机并允许远控通道' })
      },
    })
  },

  formatTime(date) {
    const pad = (value) => String(value).padStart(2, '0')
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  },

  goMine() {
    wx.switchTab({ url: '/pages/mine/mine' })
  },

  unbind() {
    wx.showModal({
      title: '解绑设备',
      content: '解绑后手机将不能向此桌面端发送指令，历史会话不会删除。',
      success: (res) => {
        if (!res.confirm) return
        wx.removeStorageSync('fenghou_token')
        wx.removeStorageSync('fenghou_device_id')
        this.setData({ online: false, statusText: '未配置连接', statusTone: 'offline', statusDetail: '设备已解绑，请重新配置后使用' })
      },
    })
  },
})
