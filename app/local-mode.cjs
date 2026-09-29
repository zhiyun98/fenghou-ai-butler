'use strict'

/* ============================================================
 * 运行模式与能力边界（**「谁是权威」的唯一声明处**）
 *
 * 为什么要有这个文件：
 *   ADR-0001 第 17 行只写了一句话 ——「离线模式只作为降级能力，不作为对外产品的主路径」。
 *   这句话没有被任何代码兑现：界面上散落着十几处 `!auth.localOnly` 各自判断，
 *   每加一个功能就要再写一遍，而且「本地模式到底少什么」没有任何一处说得全。
 *
 *   🔴 本模块是**声明**，不是**权限**：它决定「界面怎么如实描述当前模式」，
 *      不决定「某个工具能不能执行」—— 那件事归审批门（`local-approval.cjs`）和
 *      工具授权（`settings.tools`）。**别把权限判定搬到这里来。**
 *
 * 🔴 三条硬约束：
 *   1. **纯函数、绝不抛错**：它要参与渲染，抛错 = 白屏。脏输入一律降级处理。
 *   2. **查不到就放行**：未知能力/未知视图返回 `available`（而不是 `unavailable`）。
 *      新视图忘了登记会「悄悄少一条说明」，但绝不能把功能锁死 ——
 *      后者是把用户挡在主界面之外，比前者贵得多。
 *   3. **只描述，不代理**：本模块不碰 fs、不发 IPC、不连服务端。
 * ============================================================ */

const MODE_LOCAL = 'local'
const MODE_PLATFORM = 'platform'

/** 完完整整能用。 */
const AVAILABLE = 'available'
/** 能用，但**少了东西**，且少的那部分必须说清（例：本地定时任务在应用没运行时不执行）。 */
const DEGRADED = 'degraded'
/** 没有。界面要给出「需要连接服务端」的明路，而不是沉默。 */
const UNAVAILABLE = 'unavailable'

const LEVEL_LABEL = {
  [AVAILABLE]: '可用',
  [DEGRADED]: '降级',
  [UNAVAILABLE]: '不可用',
}

/* ------------------------------------------------------------
 * 能力清单
 *
 * `view`：对应的工作区视图 id（没有界面视图的能力写空串）。
 * `authority`：这件事**谁是权威** —— `local` = 本机说了算，`server` = 服务端说了算。
 *             🔴 这个字段就是 ADR-0001 的第 11 行在代码里的落点，别删。
 * ------------------------------------------------------------ */
const CAPABILITIES = [
  {
    id: 'chat',
    view: 'chat',
    name: '本机对话与模型调用',
    authority: 'local',
    local: AVAILABLE,
    platform: AVAILABLE,
    localNote: '会话、模型配置与 API Key 只存在本机。',
    platformNote: '账户与租户以服务端为准，但对话内容仍只存本机。',
  },
  {
    id: 'knowledge',
    view: 'knowledge',
    name: '本地资料与知识库',
    authority: 'local',
    local: AVAILABLE,
    platform: AVAILABLE,
    localNote: '资料与索引都在本机，不上传。',
    platformNote: '同上：服务端只引用 workspaceGrantId，不持有本地路径。',
  },
  {
    id: 'tools',
    view: 'capabilities',
    name: '工具授权与审批门',
    authority: 'local',
    local: AVAILABLE,
    platform: AVAILABLE,
    localNote: '授权与一次性审批都在本机进程内，服务端看不到。',
    platformNote: '本机执行节点的校验不能被服务端授权替代（ADR-0001 第 16 行）。',
  },
  {
    id: 'roleTools',
    view: 'role-tools',
    name: '行业角色与技能包',
    authority: 'local',
    local: AVAILABLE,
    platform: AVAILABLE,
    localNote: '只在本地生效，不影响服务端权限。',
    platformNote: '同上：角色只预选工具建议，不授予权限。',
  },
  {
    id: 'skills',
    view: 'skills',
    name: '技能包（声明式）',
    authority: 'local',
    local: AVAILABLE,
    platform: AVAILABLE,
    localNote: '只声明能力，不执行。',
    platformNote: '同上。',
  },
  {
    id: 'profile',
    view: 'profile',
    name: '行业信息速览',
    authority: 'local',
    local: AVAILABLE,
    platform: AVAILABLE,
    localNote: '卡片只填进输入框，绝不自动发送。',
    platformNote: '同上。',
  },
  {
    id: 'inbox',
    view: 'inbox',
    name: '收件箱与批量审批',
    authority: 'local',
    local: AVAILABLE,
    platform: AVAILABLE,
    localNote: '只改状态，不执行。',
    platformNote: '同上：收件箱是产物处置层，不是执行通道。',
  },
  {
    id: 'teams',
    view: '',
    name: '联合会话编排',
    authority: 'local',
    local: AVAILABLE,
    platform: AVAILABLE,
    localNote: '编排跑在本机进程内，工具调用看得见 ⇒ 审批门保得住。',
    platformNote: '同上。',
  },
  {
    id: 'scheduler',
    view: 'tasks',
    name: '定时任务',
    authority: 'server',
    local: DEGRADED,
    platform: AVAILABLE,
    localNote: '降级为本机定时任务：**应用没运行就不会执行**（服务端调度才能绕过这条限制）。',
    platformNote: '由服务端调度，应用关闭也能执行。',
  },
  {
    id: 'auditTrail',
    view: '',
    name: '审批与审计',
    authority: 'server',
    local: DEGRADED,
    platform: AVAILABLE,
    localNote: '降级为**仅本机留痕**：不上传服务端、服务端也不认，本机文件可被修改 ⇒ 不具备防篡改能力。',
    platformNote: '以服务端记录为准（平台任务审批）。本机对话里的工具审批仍只留在本机，两边不是同一套。',
  },
  {
    id: 'agents',
    view: 'agents',
    name: '我的智能体（平台）',
    authority: 'server',
    local: UNAVAILABLE,
    platform: AVAILABLE,
    localNote: '智能体版本以服务端为准，本机没有权威副本 ⇒ 不可用。',
    platformNote: '创建/编辑/发布/选择都走服务端。',
  },
  {
    id: 'workspaceBoard',
    view: 'workspace',
    name: '平台工作区',
    authority: 'server',
    local: UNAVAILABLE,
    platform: AVAILABLE,
    localNote: '租户与协作以服务端为准 ⇒ 不可用。',
    platformNote: '可用。',
  },
]

const CAPABILITY_BY_ID = CAPABILITIES.reduce((map, item) => {
  map[item.id] = item
  return map
}, {})

/** 视图 → 能力。只登记**受模式影响**的视图。 */
const CAPABILITY_BY_VIEW = CAPABILITIES.reduce((map, item) => {
  if (item.view) map[item.view] = item
  return map
}, {})

/**
 * 当前运行模式。
 * 🔴 判定只看 `localOnly === false`：查不到/脏数据一律按**本地（降级态）**处理。
 *    这不是保守 —— 降级态只会让界面把边界说得更清楚，不会把功能锁死。
 */
function modeOf(auth) {
  if (auth && typeof auth === 'object' && auth.localOnly === false) return MODE_PLATFORM
  return MODE_LOCAL
}

function isLocal(auth) {
  return modeOf(auth) === MODE_LOCAL
}

/** 单项能力在当前模式下的等级。未知 id → AVAILABLE（查不到就放行）。 */
function levelOf(auth, id) {
  const item = CAPABILITY_BY_ID[String(id || '')]
  if (!item) return AVAILABLE
  const level = modeOf(auth) === MODE_PLATFORM ? item.platform : item.local
  return level || AVAILABLE
}

function capabilityOf(auth, id) {
  const item = CAPABILITY_BY_ID[String(id || '')]
  const mode = modeOf(auth)
  if (!item) {
    // 未知能力：放行，但**如实标注 unknown**，别让它悄悄混进清单里充数。
    return { id: String(id || ''), name: String(id || ''), level: AVAILABLE, note: '', authority: 'local', unknown: true }
  }
  const level = (mode === MODE_PLATFORM ? item.platform : item.local) || AVAILABLE
  const note = mode === MODE_PLATFORM ? item.platformNote : item.localNote
  return {
    id: item.id,
    name: item.name,
    view: item.view,
    level,
    levelLabel: LEVEL_LABEL[level] || level,
    note: String(note || ''),
    authority: item.authority || 'local',
    unknown: false,
  }
}

/** 视图 → 该视图在当前模式下能不能进。未知视图 → AVAILABLE（放行）。 */
function levelOfView(auth, view) {
  const item = CAPABILITY_BY_VIEW[String(view || '')]
  if (!item) return AVAILABLE
  return (modeOf(auth) === MODE_PLATFORM ? item.platform : item.local) || AVAILABLE
}

const LEVEL_ORDER = { [UNAVAILABLE]: 0, [DEGRADED]: 1, [AVAILABLE]: 2 }

/** 完整清单。排序：**最受限的排在最前** —— 用户第一眼看到的是「少了什么」。 */
function capabilityList(auth) {
  return CAPABILITIES.map((item) => capabilityOf(auth, item.id)).sort((a, b) => {
    const d = (LEVEL_ORDER[a.level] ?? 9) - (LEVEL_ORDER[b.level] ?? 9)
    if (d !== 0) return d
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

/**
 * 🔴 验收问题的答案：
 * 「用户没连服务端时，他的审批记录在哪、算不算数？」
 *
 * 返回一句话（`sentence`），界面必须原样展示，不许改写。
 */
function boundarySummary(auth) {
  const mode = modeOf(auth)
  if (mode === MODE_PLATFORM) {
    return {
      mode,
      modeLabel: '平台账户',
      degraded: false,
      where: '审批与审计以服务端记录为准；本机对话里的工具审批另有一份本机留痕。',
      counts: '算数：平台任务审批以服务端记录为准。本机留痕只对本机查证有效，不等同于平台审计。',
      sentence:
        '当前是平台账户：账户、权限、智能体版本、审批与审计以服务端为准；' +
        '本机对话产生的会话、资料与密钥仍然只存在这台机器上。',
    }
  }
  return {
    mode,
    modeLabel: '本机账户（降级态）',
    degraded: true,
    where: '审批记录只写在这台机器的本机留痕文件里，不上传服务端。',
    counts: '在本机可查证，但**不算平台审计**：服务端不认它，本机文件本身可被修改，不具备防篡改能力。',
    sentence:
      '当前是本机账户（降级态）：审批记录只写在这台机器上、服务端不认，' +
      '它是仅本机留痕，不是平台审计 —— 需要平台级审计依据的请用平台任务审批。',
  }
}

/** 一次性给渲染层用。结构恒完整，永不抛错。 */
function describe(auth) {
  const summary = boundarySummary(auth)
  return {
    mode: summary.mode,
    modeLabel: summary.modeLabel,
    degraded: summary.degraded,
    sentence: summary.sentence,
    where: summary.where,
    counts: summary.counts,
    items: capabilityList(auth),
  }
}

module.exports = {
  MODE_LOCAL,
  MODE_PLATFORM,
  AVAILABLE,
  DEGRADED,
  UNAVAILABLE,
  LEVEL_LABEL,
  CAPABILITIES,
  modeOf,
  isLocal,
  levelOf,
  levelOfView,
  capabilityOf,
  capabilityList,
  boundarySummary,
  describe,
}
