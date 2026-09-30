'use strict'

/* ============================================================
 * 团队同步：服务端团队定义 ↔ 本机缓存
 *
 * 为什么要有这个文件：
 *   团队**定义**的权威已经在服务端（`/api/v1/teams`，见 V14 + TeamController）。
 *   但桌面端的联合会话仍然需要在**离线时也能看到团队列表**（否则一断网就
 *   连自己有哪几支队都想不起来）。于是本机需要一份**缓存**。
 *
 * 🔴 本模块守的第一条规矩：**缓存不是权威，绝不产生"本机独有的团队"。**
 *   服务端返回什么就是什么。本机缓存文件只是「上次看到的服务端状态」，
 *   它不参与合并、不参与冲突解决 —— 因为根本不存在冲突：
 *   离线时**禁止改团队**（见 canEdit），所以本机永远不会有服务端不知道的改动。
 *
 *   这是「本地模式＝降级态」（ADR-0001）在团队这一块的落点。另一种做法是
 *   「离线可改、恢复时按时间戳合并」，那会带来两个真问题：
 *     ① 本机改的团队在服务端不存在 ⇒ 要么编一个服务端 id（权威被污染），
 *        要么等恢复后再补建（用户以为改好了，实际没生效）；
 *     ② last-write-wins 会让「我在飞机上改的」被同事两小时前的改动覆盖，
 *        而且丢改动这件事**没有任何界面能告诉用户**。
 *   收口为「离线只读」之后，这两个问题都不存在。
 *
 * 本模块只做**纯映射**，不碰 fs、不发请求 —— 可被 Node 测试直接 require。
 * ============================================================ */

/** 与 teams.cjs / TeamController / V14 表结构三处同源的数值。 */
const MIN_BUDGET = 4000
const MAX_BUDGET = 400000
const DEFAULT_BUDGET = 60000

/** 内置智能体的稳定标识 —— 与 `src/App.tsx`、`BuiltinAgentSeeder` 同源。 */
const BUILTIN_KEYS = ['general', 'docs', 'writer', 'review', 'minutes']

/** 同步结果的状态。 */
const SYNCED = 'synced'
/** 没能连上服务端，用的是本机缓存。 */
const CACHED = 'cached'
/** 连服务端失败、本机也没有缓存 —— 团队列表为空，但要说清为什么。 */
const UNAVAILABLE = 'unavailable'

/**
 * 预算收敛。
 *
 * 🔴 **空值与非法值走默认值，而不是被当成 0 收敛到最小值。**
 *    这个区别很要命：`Number(null)` 是 **0**（不是 NaN），而 0 是有限数，
 *    会被 `Math.max(MIN, 0)` 抬成 4000 —— 也就是「最低预算」。
 *    结果是：字段缺失（`null` / 空串）时，用户拿到的是一个 4000 预算的团队，
 *    一跑就因为预算耗尽而停；而**用户从未设过这个数字**，
 *    界面也不会提示他设过。这比直接报错更难查。
 *    所以先把 null / '' / undefined 显式挡掉，只有真正给出了数字才做区间收敛。
 *
 *    与 `teams.cjs` 的 `clampNumber` 同名不同实现（那边把 null 也当非法值兜底成
 *    fallback，结果相同）—— 这里写得更显式，因为 null→0 这个坑不写下来就会再踩。
 */
function clampBudget(value) {
  if (value === null || value === undefined || String(value).trim() === '') return DEFAULT_BUDGET
  const n = Number(value)
  if (!Number.isFinite(n)) return DEFAULT_BUDGET
  return Math.min(MAX_BUDGET, Math.max(MIN_BUDGET, Math.round(n)))
}

function textOf(value, max) {
  return String(value == null ? '' : value).slice(0, max)
}

function isBuiltinKey(value) {
  return BUILTIN_KEYS.includes(String(value || ''))
}

/**
 * 把服务端返回的一个成员映射成桌面端的成员形态。
 *
 * 桌面端的 `teams.cjs` 用 `{id, name}` 表示成员（id 是内置短 id 或自建项的 id）。
 * 服务端返回的是 `{agentId, agentName, builtinKey, position}`。
 *
 * 🔴 **有 builtinKey 时用 key 当 id，不用 UUID。**
 *   因为界面上的候选名单（`src/App.tsx` 的 AGENTS）用的是短 id；
 *   若这里换成 UUID，团队详情里成员名会显示不出来（在 AGENTS 里找不到匹配），
 *   而且下次保存回去时又得反查一次。用 key 是两端唯一都认得的东西。
 *   自建智能体没有 key ⇒ 老老实实用 UUID（它只存在于服务端，用 UUID 正好）。
 */
function toLocalMember(member) {
  const src = member && typeof member === 'object' ? member : {}
  const key = textOf(src.builtinKey, 40).trim()
  const id = isBuiltinKey(key) ? key : textOf(src.agentId, 64).trim()
  if (!id) return null
  return { id, name: textOf(src.agentName, 40).trim() }
}

/**
 * 把服务端团队映射成本机缓存的团队形态。
 *
 * ⚠️ `revision` 记的是服务端的 updatedAt（毫秒）——用来判断「缓存是不是比
 *    服务端旧」，**不参与任何冲突解决**（没有冲突可解决，见文件头）。
 */
function toLocalTeam(remote) {
  const src = remote && typeof remote === 'object' ? remote : {}
  const id = textOf(src.id, 64).trim()
  if (!id) return null

  const seen = new Set()
  const members = []
  for (const raw of Array.isArray(src.members) ? src.members : []) {
    const member = toLocalMember(raw)
    // 服务端已有 UNIQUE(team_id, agent_id)，这里的去重是**防缓存被手改坏**的兜底：
    // 缓存文件是本机可编辑的，改坏了不该让界面画出重复成员。
    if (!member || seen.has(member.id)) continue
    seen.add(member.id)
    members.push(member)
  }

  const strategy = src.strategy === 'none' ? 'none' : 'chair'
  return {
    id,
    name: textOf(src.name, 40).trim() || '未命名团队',
    desc: textOf(src.description, 200).trim(),
    members,
    tokenBudget: clampBudget(src.tokenBudget),
    strategy,
    // 服务端时间与本地时间可能有偏差，但这两个字段只用于**排序与显示**，
    // 不用来做「谁更新」的判断，所以直接用服务端值即可。
    createdAt: toMillis(src.createdAt),
    updatedAt: toMillis(src.updatedAt),
  }
}

/** ISO 字符串 / 数字 → 毫秒；解析不出来用 0（排序时排最后，不假装知道时间）。 */
function toMillis(value) {
  if (value == null) return 0
  const n = Number(value)
  if (Number.isFinite(n) && n > 0) return n
  const parsed = Date.parse(String(value))
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * 整个列表的映射。坏条目丢掉而不是让整份列表失效 ——
 * 一个团队解析不出来不该带走其它团队（与 teams.cjs 的 load 同一条原则）。
 *
 * ⚠️ 只丢**一个成员都没有**的（那连「团队」都算不上，界面画出来是个空壳）。
 *    成员只有 1 个的**要保留**：服务端侧本有 MIN_MEMBERS 校验，
 *    真出现单成员团队说明上位数据异常 —— 那时要显示出来让人看见，
 *    而不是替用户把它删掉（静默丢权威数据比显示一条怪数据更糟）。
 */
function toLocalTeams(remoteList) {
  const out = []
  for (const raw of Array.isArray(remoteList) ? remoteList : []) {
    const team = toLocalTeam(raw)
    if (team && team.members.length > 0) out.push(team)
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt)
}

/**
 * 现在能不能改团队？
 *
 * 🔴 **离线时一律不能改** —— 这是「本机只读缓存」这条决策的全部实现。
 *   返回 `ok:false` 时界面必须把编辑/新建/删除置灰，并把 message 原样显示 ——
 *   用户需要知道「不是坏了，是没连上」，否则会反复点、以为界面卡了。
 */
function canEdit(input) {
  // 🔴 参数解构必须带兜底：这个函数要在**渲染期**被调用，
  //    传 null 直接抛 TypeError 会炸掉整棵 React 树（界面白屏）。
  //    与 local-mode.cjs 同一条规矩：参与渲染的纯函数绝不抛错。
  const { synced } = input && typeof input === 'object' ? input : {}
  if (synced === SYNCED) return { ok: true, message: '' }
  if (synced === CACHED) {
    return {
      ok: false,
      message: '当前是离线缓存：可以查看团队，但改不了 —— 团队定义的权威在服务端，离线时改的团队没人能确认它生效。连接后自动恢复编辑。',
    }
  }
  return { ok: false, message: '还没有连上服务端，也还没有本机缓存：暂时看不到团队列表。' }
}

/**
 * 把一次同步结果组织成界面需要的完整说明。
 *
 * @param {{status: string, teams?: Array, error?: string, cachedAt?: number}} result
 */
function describeSync(result) {
  const src = result && typeof result === 'object' ? result : {}
  const status = [SYNCED, CACHED, UNAVAILABLE].includes(src.status) ? src.status : UNAVAILABLE
  const edit = canEdit({ synced: status })
  const labels = {
    [SYNCED]: '与服务端一致',
    [CACHED]: '离线缓存',
    [UNAVAILABLE]: '暂不可用',
  }
  return {
    status,
    label: labels[status],
    canEdit: edit.ok,
    editHint: edit.message,
    cachedAt: Number(src.cachedAt) || 0,
    error: textOf(src.error, 300),
    teams: Array.isArray(src.teams) ? src.teams : [],
  }
}

module.exports = {
  SYNCED,
  CACHED,
  UNAVAILABLE,
  BUILTIN_KEYS,
  MIN_BUDGET,
  MAX_BUDGET,
  DEFAULT_BUDGET,
  isBuiltinKey,
  toLocalMember,
  toLocalTeam,
  toLocalTeams,
  canEdit,
  describeSync,
}
