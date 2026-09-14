const api = require('../../api')
Page({
  data: { step: 'login', busy: false, error: '', scanHint: '请使用风候桌面端生成的配对二维码' },
  authorize() {
    if (this.data.busy) return
    this.setData({ busy: true, error: '' })
    wx.login({
      success: async (loginResult) => {
        try {
          const serverUrl = (wx.getStorageSync('fenghou_platform_url') || '').replace(/\/$/, '')
          if (serverUrl && loginResult.code) {
            const result = await api.login(serverUrl, loginResult.code)
            if (result.code !== 'OK' || !result.data || !result.data.accessToken) throw new Error(result.message || '微信登录失败')
            const auth = result.data
            wx.setStorageSync('fenghou_server_url', serverUrl)
            wx.setStorageSync('fenghou_access_token', auth.accessToken)
            if (auth.user && auth.user.id) wx.setStorageSync('fenghou_user_id', auth.user.id)
          }
          this.setData({ step: 'bind', busy: false })
        } catch (error) { this.setData({ busy: false, error: error.message || '微信登录失败，请稍后重试' }) }
      },
      fail: () => this.setData({ busy: false, error: '无法获取微信登录凭证，请重试' }),
    })
  },
  scanBindCode() {
    if (this.data.busy) return
    this.setData({ busy: true, error: '', scanHint: '正在打开扫码…' })
    wx.scanCode({ onlyFromCamera: false, scanType: ['qrCode'], success: (result) => this.handleScanResult(result.result), fail: (error) => {
      if (error && error.errMsg && error.errMsg.indexOf('cancel') >= 0) this.setData({ busy: false, scanHint: '扫码已取消，请点击按钮重试' })
      else this.setData({ busy: false, error: '扫码失败，请允许使用摄像头并重试', scanHint: '请使用风候桌面端生成的配对二维码' })
    } })
  },
  handleScanResult(rawValue) {
    const parsed = this.parsePairPayload(rawValue)
    if (!parsed.clientDeviceId) { this.setData({ busy: false, error: '二维码无效，请扫描风候桌面端的配对二维码', scanHint: '请使用风候桌面端生成的配对二维码' }); return }
    const serverUrl = wx.getStorageSync('fenghou_server_url') || wx.getStorageSync('fenghou_platform_url') || ''
    const accessToken = wx.getStorageSync('fenghou_access_token') || ''
    if (!serverUrl || !accessToken) {
      wx.setStorageSync('fenghou_device_id', parsed.clientDeviceId)
      this.setData({ busy: false, step: 'done', scanHint: '设备二维码已识别（待服务端完成绑定）' })
      return
    }
    api.bindDevice(serverUrl, accessToken, parsed.clientDeviceId, parsed.name || '我的风候桌面端').then((result) => {
      if (result.code !== 'OK' || !result.data) throw new Error(result.message || '设备绑定失败')
      wx.setStorageSync('fenghou_device_id', result.data.id || parsed.clientDeviceId)
      this.setData({ busy: false, step: 'done', scanHint: '设备绑定成功，可以开始发送指令' })
    }).catch((error) => this.setData({ busy: false, error: error.message || '设备绑定失败，请重试', scanHint: '请确认二维码未过期' }))
  },
  parsePairPayload(rawValue) {
    const value = String(rawValue || '').trim()
    if (!value) return {}
    try { const json = JSON.parse(value); return { clientDeviceId: String(json.clientDeviceId || json.deviceId || json.id || ''), name: String(json.name || '') } } catch (e) {}
    try {
      const query = value.split('?')[1] || ''
      const params = query.split('&').reduce((all, part) => { const [key, val] = part.split('='); if (key) all[decodeURIComponent(key)] = decodeURIComponent(val || ''); return all }, {})
      if (params.clientDeviceId || params.deviceId || params.id) return { clientDeviceId: params.clientDeviceId || params.deviceId || params.id, name: params.name || '' }
    } catch (ignored) {}
    return { clientDeviceId: value, name: '我的风候桌面端' }
  },
  finishBinding() { wx.switchTab({ url: '/pages/index/index' }) },
  backToLogin() { this.setData({ step: 'login', error: '', scanHint: '请使用风候桌面端生成的配对二维码' }) },
})
