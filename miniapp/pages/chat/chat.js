const api = require('../../api')

Page({
  data: {
    baseUrl: '',
    token: '',
    userId: '',
    serverUrl: '',
    accessToken: '',
    deviceId: '',
    agentId: '',
    text: '',
    messages: [],
    busy: false,
    error: '',
    steps: [],
    elapsed: 0,
    showProcess: false,
    sessionTitle: '新会话',
  },

  async onLoad() {
    const title = wx.getStorageSync('fenghou_session_title') || '新会话'
    const savedMessages = wx.getStorageSync('fenghou_messages') || []
    this.setData({
      sessionTitle: title,
      baseUrl: wx.getStorageSync('fenghou_base_url') || '',
      token: wx.getStorageSync('fenghou_token') || '',
      userId: wx.getStorageSync('fenghou_user_id') || '',
      serverUrl: wx.getStorageSync('fenghou_server_url') || '',
      accessToken: wx.getStorageSync('fenghou_access_token') || '',
      deviceId: wx.getStorageSync('fenghou_device_id') || '',
      agentId: wx.getStorageSync('fenghou_agent_id') || '',
      messages: this.decorateMessages(savedMessages),
    })
    if (this.data.serverUrl && this.data.accessToken) {
      try {
        const devices = await api.listDevices(this.data.serverUrl, this.data.accessToken)
        const device = (devices.data || []).find((item) => item.status !== 'REVOKED')
        if (device && !this.data.deviceId) {
          wx.setStorageSync('fenghou_device_id', device.id)
          this.setData({ deviceId: device.id })
        }
        const agents = await api.listAgents(this.data.serverUrl, this.data.accessToken)
        const agent = (agents.data || []).find((item) => item.status === 'PUBLISHED')
        if (agent && !this.data.agentId) {
          wx.setStorageSync('fenghou_agent_id', agent.id)
          this.setData({ agentId: agent.id })
        }
      } catch (e) {
        if (this.isSessionExpired(e)) this.resetPlatformSession()
        // 其他平台异常时继续允许使用旧的局域网通道。
      }
    }
  },

  input(e) {
    this.setData({ text: e.detail.value })
  },

  /**
   * 将消息转换为页面可展示的块，避免把 Markdown 标记原样显示给用户。
   * 这是轻量展示解析器，不执行 HTML，也不会改变服务端返回内容。
   */
  decorateMessages(messages) {
    return (messages || []).map((message) => ({
      ...message,
      blocks: message.role === 'assistant'
        ? this.parseMarkdown(message.content)
        : [{ type: 'text', text: String(message.content || '') }],
    }))
  },

  parseMarkdown(content) {
    const lines = String(content || '').replace(/\r/g, '').split('\n')
    const blocks = []
    let codeLines = []
    let inCode = false

    const flushCode = () => {
      if (!codeLines.length) return
      blocks.push({ type: 'code', text: codeLines.join('\n') })
      codeLines = []
    }

    lines.forEach((line) => {
      const fence = line.trim().match(/^```(?:[\w+-]+)?\s*$/)
      if (fence) {
        if (inCode) flushCode()
        inCode = !inCode
        return
      }
      if (inCode) {
        codeLines.push(line)
        return
      }
      if (!line.trim()) {
        blocks.push({ type: 'spacer', text: '' })
        return
      }
      const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/)
      if (heading) {
        blocks.push({ type: 'heading', level: Math.min(heading[1].length, 4), text: this.cleanInline(heading[2]) })
        return
      }
      const unordered = line.match(/^\s*[-*+]\s+(.+)$/)
      if (unordered) {
        blocks.push({ type: 'list', ordered: false, text: this.cleanInline(unordered[1]) })
        return
      }
      const ordered = line.match(/^\s*(\d+)[.)]\s+(.+)$/)
      if (ordered) {
        blocks.push({ type: 'list', ordered: true, marker: `${ordered[1]}.`, text: this.cleanInline(ordered[2]) })
        return
      }
      const quote = line.match(/^\s*>\s?(.*)$/)
      if (quote) {
        blocks.push({ type: 'quote', text: this.cleanInline(quote[1]) })
        return
      }
      blocks.push({ type: 'text', text: this.cleanInline(line) })
    })

    if (inCode) flushCode()
    if (!blocks.length) blocks.push({ type: 'text', text: '' })
    return blocks
  },

  cleanInline(value) {
    return String(value || '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/(^|\s)[*_]([^*_]+)[*_](?=\s|$)/g, '$1$2')
      .trim()
  },

  persistMessages(messages) {
    wx.setStorageSync('fenghou_messages', (messages || []).map(({ blocks, ...message }) => message))
  },

  async send() {
    const text = this.data.text.trim()
    if (!text || this.data.busy) return
    const userMessage = { role: 'user', content: text, time: '刚刚' }
    const sendId = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    this._sendId = sendId
    this._taskId = ''
    this._notifiedStatus = ''
    this._notifiedApproval = false
    const messages = this.decorateMessages(this.data.messages.concat([userMessage]))
    const started = Date.now()
    this.setData({ messages, text: '', busy: true, error: '', steps: ['已发送', '思考与处理'], elapsed: 0, showProcess: false })
    this._timer = setInterval(() => this.setData({ elapsed: Date.now() - started }), 1000)
    try {
      let answer
      let failed = false
      if (this.data.serverUrl && this.data.accessToken && this.data.deviceId && this.data.agentId) {
        const created = await api.createTask(this.data.serverUrl, this.data.accessToken, { agentId: this.data.agentId, deviceId: this.data.deviceId, input: { text } }, `miniapp-${Date.now()}-${Math.random().toString(36).slice(2)}`)
        if (created.code !== 'OK') throw new Error(created.message || '任务创建失败')
        this._taskId = created.data.id
        this.setData({ steps: ['已发送', '排队中'] })
        const onUpdate = (item, events) => {
          if (this._sendId !== sendId) return
          this.setData({ steps: events && events.length ? ['已发送', ...events.map((event) => event.summary).slice(-4)] : ['已发送', item.status === 'QUEUED' ? '排队中' : '执行中'] })
          // 通知（B2）：状态进入终态 / 出现待审批事件时，各提醒一次。
          if (item && item.status && item.status !== this._notifiedStatus) {
            this._notifiedStatus = item.status
            if (item.status === 'SUCCEEDED') this.notifyUser('任务完成', '本次指令已处理完成')
            else if (item.status === 'FAILED') this.notifyUser('任务失败', '处理未完成，请查看详情')
            else if (item.status === 'CANCELLED') this.notifyUser('已取消', '指令已取消')
          }
          if (events && events.length && !this._notifiedApproval && events.some((e) => e.eventType === 'APPROVAL_WAITING')) {
            this._notifiedApproval = true
            this.notifyUser('需要审批', '智能体请求执行一个动作，请到桌面端确认')
          }
        }
        // 优先订阅服务端推送：状态一变就刷新，不再按秒轮询。
        // 拿不到分块（旧基础库 / 服务端未开放推送 / 微信的请求超时掐断长连接）就回落到轮询，
        // 行为与没有推送时完全一致 —— 最坏也只是和以前一样慢，不会更差。
        const watcher = api.watchTask(this.data.serverUrl, this.data.accessToken, this._taskId, onUpdate)
        this._watcher = watcher
        let task
        if (watcher.supported) {
          try {
            task = await watcher.done
          } catch (e) {
            // 已被用户取消或已切走：不要再回落轮询，否则会给已取消的任务继续拉状态
            if (this._sendId !== sendId) return
            task = await api.waitTask(this.data.serverUrl, this.data.accessToken, this._taskId, onUpdate)
          }
        } else {
          task = await api.waitTask(this.data.serverUrl, this.data.accessToken, this._taskId, onUpdate)
        }
        this._watcher = null
        if (task.status === 'SUCCEEDED') answer = task.result && (task.result.text || task.result.reply) || '已完成'
        else {
          answer = task.status === 'CANCELLED' ? '用户已取消' : (task.errorCode || '执行失败')
          failed = task.status === 'FAILED'
        }
      } else {
        const result = await api.request(this.data.baseUrl, this.data.token, text, this.data.userId)
        // 桌面端解绑过、或换过通道令牌：本地凭据已失效。
        // 因为绑定现在是「一次性」的（重新登录不会再要求绑定），必须在这里主动清掉旧凭据
        // 并回到登录页，否则用户会卡在「显示已绑定、但指令发不出去」的死状态。
        if (!result.ok && (result.status === 401 || result.status === 403)) {
          this.resetBinding(result.reason)
          return
        }
        answer = result.ok ? (result.reply || '已完成') : (result.reason || '执行失败')
        failed = !result.ok
      }
      if (this._sendId !== sendId) return
      const elapsed = Date.now() - started
      const next = this.decorateMessages(messages.concat([{ role: 'assistant', content: answer, time: '刚刚', elapsed, error: failed }]))
      this.setData({ messages: next, steps: failed ? ['已发送', '处理失败'] : ['已发送', '已完成'] })
      this.persistMessages(next)
    } catch (e) {
      if (this._sendId !== sendId) return
      if (this.isSessionExpired(e)) { this.resetPlatformSession(); return }
      this.setData({ error: '连接失败，请检查桌面端是否在线', steps: ['已发送', '处理失败'] })
    } finally {
      clearInterval(this._timer)
      this.setData({ busy: false })
    }
  },

  stop() {
    clearInterval(this._timer)
    // 先作废本次发送，再关订阅 —— 这样订阅被关闭后触发的回落检查会直接退出，
    // 不会给一个已经被取消的任务继续拉状态。
    this._sendId = ''
    this._closeWatcher()
    if (this._taskId && this.data.serverUrl && this.data.accessToken) {
      api.cancelTask(this.data.serverUrl, this.data.accessToken, this._taskId).catch(() => {})
    }
    this._taskId = ''
    const messages = this.decorateMessages(this.data.messages.concat([{ role: 'assistant', content: '用户已取消', time: '刚刚' }]))
    this.setData({ busy: false, steps: ['已发送', '用户已取消'], messages })
    this.persistMessages(messages)
  },

  /** 关掉进行中的推送订阅。重复调用无副作用（close 内部有 settled 标记）。 */
  _closeWatcher() {
    if (this._watcher) this._watcher.close()
    this._watcher = null
  },

  /** 通知（B2）：弹系统提示并把手机震一下。终态 / 待审批各提醒一次，避免刷屏。 */
  notifyUser(title, body) {
    wx.showToast({ title, icon: 'none', duration: 2000 })
    if (body) console.log('[fenghou] notify:', title, body)
    try { wx.vibrateShort({ type: 'medium' }) } catch (e) { /* 部分机型不支持，忽略 */ }
  },

  toggleProcess() { this.setData({ showProcess: !this.data.showProcess }) },

  copy(e) { wx.setClipboardData({ data: e.currentTarget.dataset.content || '' }) },

  showSessionMenu() {
    wx.showActionSheet({
      itemList: ['重命名会话', '清空当前会话'],
      success: (res) => {
        if (res.tapIndex === 0) this.renameSession()
        else if (res.tapIndex === 1) this.clearSession()
      },
    })
  },

  renameSession() {
    wx.showModal({
      title: '重命名会话',
      editable: true,
      placeholderText: '输入会话名称',
      content: this.data.sessionTitle,
      success: (res) => {
        if (res.confirm && res.content.trim()) {
          const title = res.content.trim()
          wx.setStorageSync('fenghou_session_title', title)
          this.setData({ sessionTitle: title })
        }
      },
    })
  },

  clearSession() {
    wx.showModal({
      title: '清空会话',
      content: '将删除当前聊天记录，是否继续？',
      success: (res) => {
        if (res.confirm) {
          wx.removeStorageSync('fenghou_messages')
          this.setData({ messages: [], error: '', steps: [] })
        }
      },
    })
  },

  /** 本地绑定已失效：清掉凭据并回到登录页重新绑定。 */
  resetBinding(reason) {
    wx.removeStorageSync('fenghou_base_url')
    wx.removeStorageSync('fenghou_token')
    wx.removeStorageSync('fenghou_device_id')
    wx.showModal({
      title: '需要重新绑定',
      content: reason || '桌面端已解除绑定，请重新登录并绑定设备。',
      showCancel: false,
      success: () => wx.reLaunch({ url: '/pages/login/login' }),
    })
  },

  isSessionExpired(error) {
    return String(error && error.message || error || '').indexOf('登录已过期') >= 0
  },

  resetPlatformSession() {
    wx.removeStorageSync('fenghou_access_token')
    wx.removeStorageSync('fenghou_refresh_token')
    wx.showModal({
      title: '登录已过期',
      content: '登录状态无法续期，请重新进行微信授权。',
      showCancel: false,
      success: () => wx.reLaunch({ url: '/pages/login/login' }),
    })
  },

  onUnload() {
    clearInterval(this._timer)
    // 页面已卸载：作废本次发送并关掉订阅，避免订阅关闭后触发回落轮询
    this._sendId = ''
    this._closeWatcher()
  },

  onAction() { this.data.busy ? this.stop() : this.send() },
})
