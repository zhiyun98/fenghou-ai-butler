const api = require('../../api')
Page({
  data: { step: 'login', bindMode: 'scan', busy: false, error: '', scanHint: '请使用风候桌面端生成的配对二维码', manualBaseUrl: '', manualCode: '', alreadyBound: false },

  /**
   * 是否已经完成过一次设备绑定。
   * 判断依据是本地同时存有桌面通道地址与访问令牌 —— 这正是后续 /command 请求所需的凭据，
   * 有了它就说明「绑定已经完成」，不需要再扫码/输码。
   */
  hasBinding() {
    return Boolean(wx.getStorageSync('fenghou_base_url') && wx.getStorageSync('fenghou_token'))
  },

  /**
   * 绑定是一次性动作：进入页面时先记录一次绑定状态，
   * 之后每次打开只需微信授权登录即可进入，不再要求重新绑定。
   */
  onLoad() {
    this.setData({ alreadyBound: this.hasBinding() })
  },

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
            wx.setStorageSync('fenghou_refresh_token', auth.refreshToken)
            if (auth.user && auth.user.id) wx.setStorageSync('fenghou_user_id', auth.user.id)
          }
          // 绑定是一次性的：已经绑定过就直接进入，不再要求重新扫码/输码。
          if (this.hasBinding()) {
            this.setData({ step: 'done', busy: false, alreadyBound: true, scanHint: '设备已绑定，可直接进入会话' })
            return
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
  chooseBindMode(e) {
    this.setData({ bindMode: e.currentTarget.dataset.mode, error: '' })
  },
  inputManualUrl(e) { this.setData({ manualBaseUrl: e.detail.value }) },
  inputManualCode(e) { this.setData({ manualCode: e.detail.value.replace(/\s/g, '') }) },
  submitManualBind() {
    if (this.data.busy) return
    const baseUrl = String(this.data.manualBaseUrl || '').trim().replace(/\/$/, '')
    const pairCode = String(this.data.manualCode || '').trim()
    if (!/^https?:\/\/[^\s/]+(?::\d+)?$/i.test(baseUrl)) { this.setData({ error: '请输入完整桌面端地址，例如 http://192.168.0.66:8791' }); return }
    if (!/^[A-Za-z0-9_-]{8,32}$/.test(pairCode)) { this.setData({ error: '请输入桌面端显示的一次性授权码' }); return }
    this.setData({ busy: true, error: '', scanHint: '正在验证授权码…' })
    this.bindDesktopPair({ baseUrl, pairCode })
  },
  handleScanResult(rawValue) {
    const parsed = this.parsePairPayload(rawValue)
    if (parsed.pairCode && parsed.baseUrl) { this.bindDesktopPair(parsed); return }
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
  bindDesktopPair(parsed) {
    const userId = wx.getStorageSync('fenghou_user_id') || `miniapp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const clientId = wx.getStorageSync('fenghou_client_device_id') || `miniapp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    wx.setStorageSync('fenghou_user_id', userId); wx.setStorageSync('fenghou_client_device_id', clientId)
    wx.request({ url: `${parsed.baseUrl}/pair`, method: 'POST', header: { 'content-type': 'application/json' }, data: { code: parsed.pairCode, clientId, userId }, timeout: 10000,
      success: (response) => { const result = response.data || {}; if (response.statusCode < 200 || response.statusCode >= 300 || !result.ok) { this.setData({ busy: false, error: result.reason || '设备绑定失败，请确认二维码未过期', scanHint: '请重新生成二维码后扫码' }); return } if (!result.token) { this.setData({ busy: false, error: '设备已绑定，但未收到访问令牌，请重新生成二维码', scanHint: '请检查桌面端版本并重试' }); return } wx.setStorageSync('fenghou_base_url', parsed.baseUrl); wx.setStorageSync('fenghou_token', result.token); wx.setStorageSync('fenghou_device_id', clientId); this.setData({ busy: false, step: 'done', scanHint: '设备绑定成功，可以开始发送指令' }) },
      fail: () => this.setData({ busy: false, error: '无法连接桌面端，请确认手机与电脑在同一网络', scanHint: '请检查电脑 IP 和远控通道状态' }),
    })
  },
  parsePairPayload(rawValue) {
    const value = String(rawValue || '').trim()
    if (!value) return {}
    try { const json = JSON.parse(value); return { baseUrl: String(json.baseUrl || json.url || '').replace(/\/$/, ''), pairCode: String(json.pair || json.code || ''), clientDeviceId: String(json.clientDeviceId || json.deviceId || json.id || ''), name: String(json.name || '') } } catch (e) {}
    try {
      const baseMatch = value.match(/^(https?:\/\/[^/?#]+)/i); const baseUrl = baseMatch ? baseMatch[1].replace(/\/$/, '') : ''; const query = value.split('?')[1] || ''
      const params = query.split('&').reduce((all, part) => { const [key, val] = part.split('='); if (key) all[decodeURIComponent(key)] = decodeURIComponent(val || ''); return all }, {})
      if (params.pair || params.code) return { baseUrl: params.baseUrl || baseUrl, pairCode: params.pair || params.code, name: params.name || '' }
      if (params.clientDeviceId || params.deviceId || params.id) return { clientDeviceId: params.clientDeviceId || params.deviceId || params.id, name: params.name || '' }
    } catch (ignored) {}
    return {}
  },
  finishBinding() { wx.switchTab({ url: '/pages/index/index' }) },
  backToLogin() { this.setData({ step: 'login', bindMode: 'scan', error: '', scanHint: '请使用风候桌面端生成的配对二维码' }) },
})
