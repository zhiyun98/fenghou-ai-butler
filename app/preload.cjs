/* ============================================================
 * 风候 (FengHou) · 预加载脚本
 *
 * 渲染进程与主进程之间唯一的桥。
 * 原则：白名单暴露、逐个方法登记，绝不把 ipcRenderer 本身交出去。
 * ============================================================ */

const { contextBridge, ipcRenderer } = require('electron')

const api = {
  /** 应用与运行时信息 */
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  /* 更新检查（只检查，不安装）—— 🔴 没有「下载并安装」的通道，
     安装动作永远由用户自己到浏览器里完成。 */
  updateCheck: (opts) => ipcRenderer.invoke('update:check', opts),
  updateState: () => ipcRenderer.invoke('update:state'),
  updateIgnore: (version) => ipcRenderer.invoke('update:ignore', version),
  updateUnignore: () => ipcRenderer.invoke('update:unignore'),
  /** 用系统浏览器打开外链。🔴 只放行 http/https，由主进程校验 */
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  /** 平台服务状态；网络访问只发生在主进程，渲染层不持有服务端凭据 */
  platformHealth: () => ipcRenderer.invoke('platform:health'),
  getPlatformConfig: () => ipcRenderer.invoke('platform:config:get'),
  setPlatformConfig: (url) => ipcRenderer.invoke('platform:config:set', url),
  platformRegister: (payload) => ipcRenderer.invoke('platform:register', payload),
  platformLogin: (payload) => ipcRenderer.invoke('platform:login', payload),
  platformMe: () => ipcRenderer.invoke('platform:me'),
  platformRegisterDevice: (payload) => ipcRenderer.invoke('platform:registerDevice', payload),
  platformDevices: () => ipcRenderer.invoke('platform:devices'),
  platformMembers: () => ipcRenderer.invoke('platform:members'),
  platformCreateInvitation: (role) => ipcRenderer.invoke('platform:createInvitation', role),
  platformAcceptInvitation: (code) => ipcRenderer.invoke('platform:acceptInvitation', code),
  platformSwitchTenant: (tenantId) => ipcRenderer.invoke('platform:switchTenant', tenantId),
  platformAuditEvents: (limit, offset) => ipcRenderer.invoke('platform:auditEvents', limit, offset),
  platformChangePassword: (payload) => ipcRenderer.invoke('platform:changePassword', payload),
  platformChangeMemberRole: (userId, role) => ipcRenderer.invoke('platform:changeMemberRole', userId, role),
  platformRemoveMember: (userId) => ipcRenderer.invoke('platform:removeMember', userId),
  platformRevokeDevice: (deviceId) => ipcRenderer.invoke('platform:revokeDevice', deviceId),
  platformAgents: () => ipcRenderer.invoke('platform:agents'),
  platformAgent: (agentId) => ipcRenderer.invoke('platform:agent', agentId),
  platformCreateAgent: (payload) => ipcRenderer.invoke('platform:createAgent', payload),
  platformUpdateAgent: (agentId, payload) => ipcRenderer.invoke('platform:updateAgent', agentId, payload),
  platformPublishAgent: (agentId) => ipcRenderer.invoke('platform:publishAgent', agentId),
  platformArchiveAgent: (agentId) => ipcRenderer.invoke('platform:archiveAgent', agentId),
  platformTasks: (limit) => ipcRenderer.invoke('platform:tasks', limit),
  platformTaskEvents: (taskId, limit) => ipcRenderer.invoke('platform:taskEvents', taskId, limit),
  platformCreateTask: (payload) => ipcRenderer.invoke('platform:createTask', payload),
  platformCancelTask: (taskId) => ipcRenderer.invoke('platform:cancelTask', taskId),
  platformRetryTask: (taskId) => ipcRenderer.invoke('platform:retryTask', taskId),
  platformExecuteNextTask: () => ipcRenderer.invoke('platform:executeNextTask'),
  platformExecutorStatus: () => ipcRenderer.invoke('platform:executorStatus'),
  platformSetExecutorEnabled: (enabled) => ipcRenderer.invoke('platform:setExecutorEnabled', enabled),
  /** 平台连接状态：可达性、失败次数、下次重试倒计时（与调度退避同源） */
  platformConnection: () => ipcRenderer.invoke('platform:connection'),
  platformApprovals: (status, limit) => ipcRenderer.invoke('platform:approvals', status, limit),
  platformDecideApproval: (approvalId, decision, note) => ipcRenderer.invoke('platform:decideApproval', approvalId, decision, note),
  platformToolCatalog: () => ipcRenderer.invoke('platform:toolCatalog'),

  /* ---------------- 账户 ----------------
   * 这是**本地账户**：没有服务器参与校验，账户数据就在本机。
   * 它提供的是「使用者身份 + 数据隔离」，不是安全防护。
   * 密码只以 scrypt 加盐哈希形式保存，明文与可逆密文都不落盘。
   * ------------------------------------------------ */
  authStatus: () => ipcRenderer.invoke('auth:status'),
  register: (payload) => ipcRenderer.invoke('auth:register', payload),
  login: (payload) => ipcRenderer.invoke('auth:login', payload),
  logout: () => ipcRenderer.invoke('auth:logout'),
  changePassword: (payload) => ipcRenderer.invoke('auth:changePassword', payload),

  /* ---------------- 模型设置 ----------------
   * API Key 只存在主进程侧（加密落盘），读取时仅返回是否已配置，
   * 明文永不进入渲染进程，避免页面脚本或插件把它带走。
   * ------------------------------------------ */
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  testRuntime: (id, endpoint) => ipcRenderer.invoke('runtime:test', { id, endpoint }),
  testConnection: () => ipcRenderer.invoke('settings:test'),
  /** 拉取该 Key 实际可用的模型名（第三方网关的模型命名常与官方不同） */
  listModels: () => ipcRenderer.invoke('settings:listModels'),
  /* 模型目录：把上面拉到的一串名字整理成「按用途分组 + 标能力 + 给推荐」。
   * ⚠️ 纯整理，不发任何请求；认不出来的模型归「其它」档，不会丢。 */
  modelCatalog: (payload) => ipcRenderer.invoke('models:catalog', payload),
  describeModel: (model) => ipcRenderer.invoke('models:describe', model),
  modelCatalogSummary: () => ipcRenderer.invoke('models:summary'),

  /* ---------------- 会话上下文（角色 / 技能怎么进对话） ----------------
   * 🔴 纯读：不落盘、不改工具授权、不发起对话。
   *    预览与实际发送走**同一个装配函数**，不会出现两套内容。
   * ------------------------------------------------------------------ */
  sessionContext: (payload) => ipcRenderer.invoke('session:context', payload),
  normalizeSkillSelection: (raw) => ipcRenderer.invoke('session:normalizeSelection', raw),

  /* ---------------- 本地资料（只读） ----------------
   * 目录必须先由用户通过系统对话框显式授权。
   * 只读：没有写入 / 删除 / 执行类方法，且路径越界会在主进程被拒绝。
   * ------------------------------------------------ */
  pickWorkspace: () => ipcRenderer.invoke('workspace:pick'),
  currentWorkspace: () => ipcRenderer.invoke('workspace:current'),
  listDir: (relDir) => ipcRenderer.invoke('workspace:list', relDir),
  readFile: (relPath) => ipcRenderer.invoke('workspace:read', relPath),
  /** 解析文档为纯文本（PDF / Word / Excel / 文本类） */
  extractFile: (relPath) => ipcRenderer.invoke('workspace:extract', relPath),
  revokeWorkspace: () => ipcRenderer.invoke('workspace:revoke'),

  /* ---------------- 资料库检索（本地 BM25） ----------------
   * 索引只存在主进程内存中，不落盘；撤销目录授权时一并清空。
   * ------------------------------------------------ */
  buildIndex: () => ipcRenderer.invoke('kb:build'),
  cancelIndex: () => ipcRenderer.invoke('kb:cancel'),
  indexStatus: () => ipcRenderer.invoke('kb:status'),
  clearIndex: () => ipcRenderer.invoke('kb:clear'),
  /** 预览检索命中（只回摘要，不把资料原文留在渲染层） */
  searchIndex: (query) => ipcRenderer.invoke('kb:search', query),
  onIndexProgress: (cb) => {
    const handler = (_e, data) => cb(data)
    ipcRenderer.on('kb:progress', handler)
    return () => ipcRenderer.removeListener('kb:progress', handler)
  },

  /* ---------------- 远控通道 ----------------
   * 让手机向这台电脑下达指令。通道本身只提供「收发消息」，
   * 不提供任何文件或命令能力，远端文本一律按不可信输入处理。
   * 注意：令牌会回传渲染进程 —— 用户必须能看到它才能填到手机上，
   * 这是与 API Key（明文永不进入页面）不同的有意取舍。
   * ------------------------------------------------ */
  channelStatus: () => ipcRenderer.invoke('channel:status'),
  enableChannel: (opts) => ipcRenderer.invoke('channel:enable', opts),
  disableChannel: () => ipcRenderer.invoke('channel:disable'),
  renewChannelToken: () => ipcRenderer.invoke('channel:token'),
  resetChannelSessions: () => ipcRenderer.invoke('channel:reset'),
  /** 界面内模拟一次「手机发指令」，没有手机时也能验证整条链路 */
  simulateRemote: (text) => ipcRenderer.invoke('channel:simulate', text),
  createMiniappPairing: () => ipcRenderer.invoke('miniapp:pairing'),
  unbindMiniapp: () => ipcRenderer.invoke('miniapp:unbind'),

  /* ---------------- 受控写入 ----------------
   * 默认关闭。开启后模型也只能「提议」，必须由人在界面上逐条确认才落盘。
   * 只能写在已授权的资料目录内，且一律拒绝密钥类文件。
   * 没有「执行命令」这类方法 —— 那属于完全不同的风险量级，不在本模块范围内。
   * ------------------------------------------------ */
  writeStatus: () => ipcRenderer.invoke('write:status'),
  enableWrite: (on) => ipcRenderer.invoke('write:enable', on),
  confirmWrite: (id) => ipcRenderer.invoke('write:confirm', id),
  discardWrite: (id) => ipcRenderer.invoke('write:discard', id),
  discardAllWrites: () => ipcRenderer.invoke('write:discardAll'),
  undoWrite: (id) => ipcRenderer.invoke('write:undo', id),
  openFile: (relPath) => ipcRenderer.invoke('fs:open', relPath),

  /* ---------------- 本地定时任务（Phase 4 · 诚实本地版） ----------------
   * 任务配置与执行记录都存本机，调度随应用运行；应用不运行时不会触发。
   * 不暴露任何文件或命令能力，后台执行也不调用工具。
   * ------------------------------------------------ */
  tasksList: () => ipcRenderer.invoke('tasks:list'),
  tasksCreate: (input) => ipcRenderer.invoke('tasks:create', input),
  tasksUpdate: (id, patch) => ipcRenderer.invoke('tasks:update', id, patch),
  tasksToggle: (id, enabled) => ipcRenderer.invoke('tasks:toggle', id, enabled),
  tasksDelete: (id) => ipcRenderer.invoke('tasks:delete', id),
  tasksRunNow: (id) => ipcRenderer.invoke('tasks:runNow', id),

  /* ---------------- 异步收件箱 ----------------
     后台作业产物在此归集，支持批量处置。
     ⚠️ inboxDecide 只标记「采纳 / 驳回」，不会执行任何动作。 */
  inboxList: () => ipcRenderer.invoke('inbox:list'),
  inboxCount: () => ipcRenderer.invoke('inbox:count'),
  inboxGroups: (status) => ipcRenderer.invoke('inbox:groups', status),
  inboxPendingByKind: () => ipcRenderer.invoke('inbox:pendingByKind'),
  inboxDecide: (ids, decision) => ipcRenderer.invoke('inbox:decide', ids, decision),
  inboxRemove: (ids) => ipcRenderer.invoke('inbox:remove', ids),

  /* ---------------- 行业角色 → 机器人助手 ----------------
     注册成功后先选行业角色，助手按角色换形象与人格。
     ⚠️ 这里只取数据（形象标识 / 配色 / 人格），**样式归界面**。 */
  industryRoleList: () => ipcRenderer.invoke('industryRole:list'),
  industryRoleCurrent: () => ipcRenderer.invoke('industryRole:current'),
  industryRoleHasSelection: () => ipcRenderer.invoke('industryRole:hasSelection'),
  industryRoleSelect: (roleId) => ipcRenderer.invoke('industryRole:select', roleId),
  industryRoleClear: () => ipcRenderer.invoke('industryRole:clear'),
  /** 该角色的默认工具集（建议值，非授权） */
  industryRoleTools: (roleId) => ipcRenderer.invoke('industryRole:tools', roleId),
  /** 把当前角色的默认工具集应用到授权（重算白名单，唯一的落地入口） */
  industryRoleApplyTools: () => ipcRenderer.invoke('industryRole:applyTools'),

  /* ---------------- 角色技能包（这个角色能干哪些活）
     ⚠️ 全是**只读**接口。这里刻意没有「开启技能所需工具」——
     那会让点一下技能卡片就等于扩权，是治理红线。 */
  /** 当前（或指定）角色的技能包 */
  skillsForRole: (roleId) => ipcRenderer.invoke('skills:forRole', roleId),
  /** 技能目录概览（自检/界面判断用） */
  skillsSummary: () => ipcRenderer.invoke('skills:summary'),
  /** 全部技能（不受角色过滤） */
  skillsAll: () => ipcRenderer.invoke('skills:all'),

  /* ---------------- 外部角色库（agency-agents-zh，MIT）
     ⚠️ 全是**只读**接口。刻意没有「启用这个角色要用的工具」——
     外部角色的工具声明一律被剥掉，扩权只能用户自己走「能力中心」。

     🔴 界面必须显示 `source`（仓库 / 提交 / 许可证）——
     那是 MIT 的署名义务，不是可选装饰。 */
  /** 角色库状态：条目数、分类数、上游来源。未同步时 ready=false，不抛错 */
  roleLibraryStats: () => ipcRenderer.invoke('roleLibrary:stats'),
  /** 分类清单（带中文名与条目数） */
  roleLibraryCategories: () => ipcRenderer.invoke('roleLibrary:categories'),
  /** 检索：{category, query, limit, offset} */
  roleLibraryList: (opts) => ipcRenderer.invoke('roleLibrary:list', opts),
  /** 单条详情（含正文与署名）。未知 id 回 ok:false，不返回 undefined */
  roleLibraryDetail: (id) => ipcRenderer.invoke('roleLibrary:detail', id),

  /* ---------------- 团队定义与联合会话 ----------------
     ⚠️ teamList/teamSave/teamRemove/teamEstimate 只读写**配置**，不跑模型。
     teamRun 才会真正执行，而成员调工具走的仍是同一条审批链路。

     🔴 团队定义的权威在服务端：teamList 返回的 `sync.canEdit` 为 false 时
     （离线缓存 / 没连上），teamSave / teamRemove 会被**主进程直接拒绝** ——
     界面置灰只是提示，真正的守卫在 store 里。 */
  teamList: () => ipcRenderer.invoke('team:list'),
  /** 从服务端拉团队定义、刷新本机缓存。返回带 sync 状态，失败不抛。 */
  teamSync: () => ipcRenderer.invoke('team:sync'),
  teamSave: (payload) => ipcRenderer.invoke('team:save', payload),
  teamRemove: (id) => ipcRenderer.invoke('team:remove', id),
  /** 预设团队模板：🔴 **只读**，不会替用户创建任何团队。
      采用模板要用户自己点，走 team:save。 */
  teamPresets: (payload) => ipcRenderer.invoke('team:presets', payload),
  teamFromPreset: (id) => ipcRenderer.invoke('team:fromPreset', id),
  /** 跑之前的成本预估：N 个成员并行 = N 倍 token，得让人先看见 */
  teamEstimate: (payload) => ipcRenderer.invoke('team:estimate', payload),
  teamRun: (payload) => ipcRenderer.invoke('team:run', payload),
  teamCancel: (requestId) => ipcRenderer.invoke('team:cancel', requestId),
  /** 联合会话的**执行记录**（回看用）。
      ⚠️ 全部只读 —— 记录只在跑完时由主进程写入，
      这里没有「按记录重跑」的口子（那会绕开成本闸门与审批门）。 */
  teamRuns: (filters) => ipcRenderer.invoke('team:runs', filters),
  teamRunGet: (id) => ipcRenderer.invoke('team:runGet', id),
  teamRunRemove: (ids) => ipcRenderer.invoke('team:runRemove', ids),
  teamRunClear: () => ipcRenderer.invoke('team:runClear'),
  /** 成员开始/结束的进度推送（订阅用） */
  onTeamMember: (handler) => {
    const listener = (_e, payload) => handler(payload)
    ipcRenderer.on('team:member', listener)
    return () => ipcRenderer.removeListener('team:member', listener)
  },

  /* ---------------- 行业信息分包 ----------------
     选完角色后主界面展示什么（该知道的事 / 常踩的坑 / 模板 / 术语）。
     纯展示数据，不涉及工具授权 —— 看了不等于能用。 */
  roleProfileGet: (roleId) => ipcRenderer.invoke('roleProfile:get', roleId),
  roleProfileSummary: () => ipcRenderer.invoke('roleProfile:summary'),

  /* ---------------- 待批动作（延期审批） ----------------
     后台作业跑到工具调用处会停下，把「想做什么」摆在这里等批准。
     ⚠️ 批准 ≠ 当场执行：真正的动作由主进程在下一步发起，
        执行前还要再校验一次参数指纹（见 deferred-approval.cjs 的 consume）。 */
  approvalsList: () => ipcRenderer.invoke('approvals:list'),
  approvalsCount: () => ipcRenderer.invoke('approvals:count'),
  approvalsDecide: (ids, decision) => ipcRenderer.invoke('approvals:decide', ids, decision),
  auditTail: (n) => ipcRenderer.invoke('audit:tail', n),
  auditReveal: () => ipcRenderer.invoke('audit:reveal'),
  /** 运行模式与能力边界（只读）：本地模式少了什么，只有主进程那份声明说了算。 */
  modeBoundaries: () => ipcRenderer.invoke('mode:boundaries'),

  /* ---------------- 对话（流式） ---------------- */
  sendChat: (payload) => ipcRenderer.invoke('chat:send', payload),
  abortChat: (requestId) => ipcRenderer.send('chat:abort', requestId),
  /** 订阅流式增量；返回取消订阅函数 */
  onChatChunk: (cb) => {
    const handler = (_e, data) => cb(data)
    ipcRenderer.on('chat:chunk', handler)
    return () => ipcRenderer.removeListener('chat:chunk', handler)
  },
  /** 订阅回答的真实处理阶段（接收、检索、生成、完成） */
  onChatStatus: (cb) => {
    const handler = (_e, data) => cb(data)
    ipcRenderer.on('chat:status', handler)
    return () => ipcRenderer.removeListener('chat:status', handler)
  },
  /** 订阅「本次回答引用了哪些资料」 */
  onChatSources: (cb) => {
    const handler = (_e, data) => cb(data)
    ipcRenderer.on('chat:sources', handler)
    return () => ipcRenderer.removeListener('chat:sources', handler)
  },
  /**
   * 订阅「需要用户批准的本机工具动作」。
   * 这是对话里唯一需要用户当场介入的环节 —— 不批准就不执行。
   */
  onChatApproval: (cb) => {
    const handler = (_e, data) => cb(data)
    ipcRenderer.on('chat:approval', handler)
    return () => ipcRenderer.removeListener('chat:approval', handler)
  },
  /** 对本机工具动作做出批准 / 拒绝 */
  decideChatApproval: (approvalId, decision, note) =>
    ipcRenderer.invoke('chat:approval:decide', approvalId, decision, note),

  /* ---------------- 会话 ----------------
   * 记录存放在应用数据目录下的 conversations/ ，不去动用户的授权目录。
   * 明文存放（未加密）：加密虽可行，但系统密钥环境一变历史就永久不可恢复，
   * 对非技术用户是更糟的失败模式。已提供逐条删除与清空全部。
   * ------------------------------------------------ */
  listConversations: () => ipcRenderer.invoke('conv:list'),
  getConversation: (id) => ipcRenderer.invoke('conv:get', id),
  createConversation: (opts) => ipcRenderer.invoke('conv:create', opts),
  renameConversation: (id, title) => ipcRenderer.invoke('conv:rename', id, title),
  removeConversation: (id) => ipcRenderer.invoke('conv:remove', id),
  /** 批量删除：逐条独立处理，返回值区分 failed 与 leftovers */
  removeConversations: (ids) => ipcRenderer.invoke('conv:removeMany', ids),
  appendConversationMessage: (id, message) =>
    ipcRenderer.invoke('conv:appendMessage', id, message),
  onRemoteConversationUpdated: (cb) => {
    const handler = (_e, data) => cb(data)
    ipcRenderer.on('conv:remoteUpdated', handler)
    return () => ipcRenderer.removeListener('conv:remoteUpdated', handler)
  },
  updateConversationMessage: (id, messageId, patch) =>
    ipcRenderer.invoke('conv:updateMessage', id, messageId, patch),
  clearConversations: () => ipcRenderer.invoke('conv:clearAll'),
  searchConversations: (query, opts) => ipcRenderer.invoke('conv:search', query, opts),
  exportConversation: (id, opts) => ipcRenderer.invoke('conv:export', id, opts),
  /** 订阅「回答结束」：带去掉了写入提议块的干净正文，以及待确认提议与错误 */
  onChatFinal: (cb) => {
    const handler = (_e, data) => cb(data)
    ipcRenderer.on('chat:final', handler)
    return () => ipcRenderer.removeListener('chat:final', handler)
  },
  /** 订阅桌面通知（B2）：任务完成/失败、需审批、连接中断等提醒 */
  onNotify: (cb) => {
    const handler = (_e, data) => cb(data)
    ipcRenderer.on('app:notify', handler)
    return () => ipcRenderer.removeListener('app:notify', handler)
  },
}

contextBridge.exposeInMainWorld('fenghou', api)
