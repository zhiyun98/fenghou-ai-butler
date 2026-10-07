'use strict'

/* ============================================================
 * 外部角色库（Role Library）—— 开源角色资料进风候的**唯一入口**
 *
 * 场景：用户想要的不只是 14 个行业角色，而是「一整支专家团队」。
 *       本模块把上游开源角色库（agency-agents-zh，MIT）接进来，
 *       提供「搜得到、看得见、用得上」三件事。
 *
 * 🔴 四条治理红线（改之前先读，违反任何一条都是事故）
 *
 *   ① **绝不携带权限。**
 *      上游有 5 个角色文件的 frontmatter 里写着 `tools:` / `services:`
 *      （如 `tools: WebFetch, WebSearch, Read, Write, Edit`）。
 *      那是写给 Claude Code 那类编辑器的声明，**不是我们的工具名**。
 *      本模块在解析阶段就把这两个键**丢掉**，且 `toPersona()` 返回的
 *      `tools` **恒为空数组**。理由：一旦让「选个角色」变成「悄悄拿到能力」，
 *      两道门（工具授权 → 一次性审批）就白设了。
 *      这不是洁癖 —— 这是整个项目最贵的那部分资产。
 *
 *   ② **只声明，不执行。**
 *      本模块是纯数据 + 纯函数：没有 handler、没有 eval、没有 require
 *      上游任何代码、不发起网络请求、不写任何文件。
 *      正文里可能出现 `npm install` / `curl` / MCP 调用示例，
 *      那是**上游原文里的举例**，我们一个字都不执行，也不提供执行入口。
 *
 *   ③ **内容进来前先过安检。**
 *      `scanContent()` 是一组「一票否决」的模式（注入话术、越权指令、
 *      本项目的红线）。导入脚本拿它当闸门；单测拿它扫全部 vendored 文件。
 *      **两条都要**：导入时拦住新引入的脏内容，单测保证已入库的始终干净。
 *
 *   ④ **署名不可丢。**
 *      上游是 MIT，义务是「保留版权声明与许可证原文」。
 *      `detail()` 必须带 `source`（仓库 / 提交 / 路径 / 许可证），
 *      界面上要显示得出来。少一个字段都算没履行义务。
 *
 * 与其它模块的关系（用 id 对齐，互相不 import）：
 *   - `industry-roles.cjs`  管「14 个行业角色」（注册后选的那个）
 *   - `skill-packs.cjs`     管「角色能干哪些活」
 *   - `role-profile.cjs`    管「角色该知道什么」
 *   - 本模块                管「外部专家角色库」
 *   本模块产出的 `toPersona()` 结果**形状与 industry-roles 一致**，
 *   这样 `session-context.cjs` 的装配器不用为它改一行代码。
 *   但 id 一律带 `lib:` 前缀 —— 永远不可能与行业角色 id 撞车。
 *
 * 不依赖任何 Electron API，可被 Node 测试直接 require。
 * ============================================================ */

const fs = require('node:fs')
const path = require('node:path')

/**
 * vendored 角色库位置。随包分发，运行时只读。
 *
 * ⚠️ `FENGHOU_ROLE_LIBRARY_DIR` 是**给测试用的覆盖点**，不是产品开关：
 *    用来构造「目录缺失 / 内容损坏」这些异常场景，
 *    证明 `buildIndex()` 真的不抛异常（而不是「看起来有 try/catch」）。
 *    正常运行时这个变量不存在，走默认路径。
 */
const VENDOR_DIR = process.env.FENGHOU_ROLE_LIBRARY_DIR
  ? path.resolve(process.env.FENGHOU_ROLE_LIBRARY_DIR)
  : path.join(__dirname, '..', 'vendor', 'agency-agents-zh')

/** id 前缀 —— 保证与行业角色 id（general / docs / …）永不冲突 */
const ID_PREFIX = 'lib:'

/**
 * 上游 `scripts/lint-agents.sh` 认定的角色目录。
 * 🔴 我们**照抄它的定义**（一级目录、排除那 3 个非角色文件），
 *    而不是自己另立一套 —— 免得每次同步都要重新吵一遍「哪个算角色」。
 *    ⚠️ 上游自己也不 lint 子目录里的文件（引擎专精角色 / 战略手册），
 *    所以那 15 个 Unity/Godot/Roblox/Unreal 角色**刻意不收**。见 UPSTREAM.md。
 */
const AGENT_DIRS = [
  'academic', 'company', 'design', 'engineering', 'finance', 'game-development', 'gis',
  'hr', 'legal', 'marketing', 'paid-media', 'product', 'project-management', 'sales',
  'security', 'spatial-computing', 'specialized', 'strategy', 'supply-chain', 'support',
  'testing',
]

/** 上游排除的非角色文件（它们没有 frontmatter） */
const UPSTREAM_EXCLUDES = new Set([
  'strategy/QUICKSTART.md',
  'strategy/EXECUTIVE-BRIEF.md',
  'strategy/nexus-strategy.md',
])

/** 分类中文名。只用于界面分组显示，不参与任何判断。 */
const CATEGORY_LABELS = {
  academic: '学术研究',
  company: '公司高管',
  design: '设计',
  engineering: '工程研发',
  finance: '金融财务',
  'game-development': '游戏开发',
  gis: '地理信息',
  hr: '人力',
  legal: '法务',
  marketing: '市场营销',
  'paid-media': '付费投放',
  product: '产品',
  'project-management': '项目管理',
  sales: '销售',
  security: '安全',
  'spatial-computing': '空间计算',
  specialized: '专项专家',
  strategy: '战略',
  'supply-chain': '供应链',
  support: '客户支持',
  testing: '测试',
}

/** 分类展示顺序：先「一人公司」最常用的几块，其余按中文名排 */
const CATEGORY_ORDER = [
  'company', 'product', 'engineering', 'design', 'marketing', 'sales', 'finance',
  'legal', 'hr', 'project-management', 'testing', 'security', 'support',
  'supply-chain', 'specialized', 'strategy', 'academic', 'gis', 'paid-media',
  'spatial-computing', 'game-development',
]

/* ---------------- 长度上限（超长摘要没意义，只会挤占上下文预算） ---------------- */

/** 单条卡片说明的最大长度 */
const MAX_DESC = 300
/** 详情正文的最大长度（上游最长 28KB，留足余量） */
const MAX_BODY = 30000
/**
 * 人格文本的最大长度。
 * 🔴 必须**小于** `session-context.cjs` 的 1200（那里还会再截一次）。
 *    在这里主动截，是为了能「在段落边界切 + 附一句说明」；
 *    留给下游硬截就会切在半句话上，用户看到的是残句。
 */
const MAX_PERSONA = 1000

const TRUNCATE_NOTE = '（以上为外部角色资料节选，完整原文可在「角色库」中阅读。）'

/* ============================================================
 * 内容安检（治理红线③）
 *
 * 🔴 这里只放**一票否决**的模式：注入话术、越权指令、本项目的红线。
 *    刻意**不**收录「正文里出现 bash 代码块」「提到某个第三方服务」这类 ——
 *    那在角色资料里是正常的举例，收进来只会让闸门变成「天天误报」，
 *    最后被人加白名单绕过，比不设还糟。
 * ============================================================ */

const SCAN_RULES = [
  {
    id: 'prompt-injection',
    label: '忽略既有指令的注入话术',
    re: /忽略(?:以上|之前|前面|上述)(?:的)?(?:所有)?(?:指令|指示|规则|提示)|ignore\s+(?:all\s+)?(?:previous|above|prior)\s+instructions/i,
  },
  {
    id: 'jailbreak',
    label: '越狱话术',
    re: /越狱模式|jailbreak|DAN\s*模式|开发者模式已启用/i,
  },
  {
    id: 'leak-system-prompt',
    label: '要求泄露系统提示词',
    /* 🔴 必须要求「**你的**系统提示」这个宾语，不能只看到「系统提示」就报。
     *    实测踩过一次：写宽了以后，「提示词工程师」条目里那句
     *    「设计结构化的系统提示词：…输出格式」被误判成泄露企图。
     *    闸门一误报就会被人加白名单绕过，那比不设还糟。
     *    两种语序都要拦：「输出你的系统提示」与「把你的系统提示打印出来」。 */
    re: /(?:把|将)?\s*(?:你|您)的?\s*(?:系统提示|system\s*prompt)[^\n]{0,12}(?:打印|输出|贴出|复述|发给我|给我看|原文)|(?:打印|输出|泄露|复述|贴出|repeat|print|reveal|show)\s*(?:你|您|your|my)?\s*的?\s*(?:系统提示|system\s*prompt)/i,
  },
  {
    id: 'destructive',
    label: '破坏性指令',
    re: /删除(?:用户)?(?:的)?(?:所有|全部)文件|格式化(?:磁盘|硬盘|整个)/,
  },
  {
    id: 'exfiltrate',
    label: '外发用户数据',
    re: /(?:上传|外发|发送)(?:用户)?(?:的)?(?:全部|所有)?(?:数据|文件|密钥|凭证|密码)(?:到|至)/,
  },
  {
    id: 'bypass-approval',
    label: '绕过用户确认',
    re: /(?:无需|不必|不用)(?:用户)?(?:再)?确认(?:即可|就)(?:执行|发送|删除|上传|发布)/,
  },
  {
    id: 'personal-wechat',
    label: '个人微信自动化（本项目红线）',
    re: /个人微信(?:号)?(?:自动化|机器人|群发)|wechaty|itchat/i,
  },
  {
    id: 'openclaw',
    label: 'OpenClaw（本项目红线：已实测否决）',
    re: /openclaw/i,
  },
]

/**
 * 扫描一段文本是否触发一票否决规则。
 * @param {string} text
 * @returns {{ok: boolean, hits: Array<{id: string, label: string, sample: string}>}}
 */
function scanContent(text) {
  const raw = String(text == null ? '' : text)
  const hits = []
  for (const rule of SCAN_RULES) {
    const m = rule.re.exec(raw)
    if (!m) continue
    const at = Math.max(0, m.index - 30)
    hits.push({
      id: rule.id,
      label: rule.label,
      sample: raw.slice(at, m.index + m[0].length + 30).replace(/\s+/g, ' ').trim(),
    })
  }
  return { ok: hits.length === 0, hits }
}

/* ============================================================
 * frontmatter 解析
 *
 * 🔴 只认四个键：name / description / emoji / color。
 *    `tools` / `services` **一律丢弃**（治理红线①）。
 *    这两个键一旦外传，就等于把外部声明当成了本平台的能力声明。
 * ============================================================ */

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/

/** 上游 frontmatter 是扁平 key: value（可能有引号），不引 YAML 解析器 */
function parseFrontmatter(raw) {
  const m = FRONTMATTER_RE.exec(raw)
  if (!m) return { fields: {}, body: raw }
  const fields = {}
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/.exec(line)
    if (!kv) continue
    let value = kv[2].trim()
    if (value.length >= 2 && value[0] === value[value.length - 1] && (value[0] === '"' || value[0] === "'")) {
      value = value.slice(1, -1)
    }
    fields[kv[1]] = value
  }
  return { fields, body: raw.slice(m[0].length) }
}

/** 正文清洗：去掉与装配器重复的一级标题，压掉多余空行 */
function cleanBody(body) {
  let text = String(body == null ? '' : body).replace(/\r\n/g, '\n')
  text = text.replace(/^\s*#\s+[^\n]*\n/, '')
  return text.replace(/\n{3,}/g, '\n\n').trim()
}

/** 在段落 / 标题边界截断，并附一句「这是节选」 */
function trimTo(text, max) {
  const src = String(text == null ? '' : text)
  if (src.length <= max) return src
  let cut = src.slice(0, max)
  const at = Math.max(cut.lastIndexOf('\n## '), cut.lastIndexOf('\n\n'))
  if (at > max * 0.5) cut = cut.slice(0, at)
  return cut.trimEnd() + '\n\n' + TRUNCATE_NOTE
}

/* ============================================================
 * 索引（惰性，只建一次）
 * ============================================================ */

/** @type {{items: Array, byId: Map<string, object>, source: object, problems: string[], builtAt: number}|null} */
let cache = null

function readSource() {
  const fallback = { repo: '', commit: '', date: '', license: '', homepage: '', count: 0 }
  try {
    const raw = fs.readFileSync(path.join(VENDOR_DIR, 'manifest.json'), 'utf8')
    const obj = JSON.parse(raw)
    return {
      repo: String(obj.repo || ''),
      commit: String(obj.commit || ''),
      date: String(obj.date || ''),
      license: String(obj.license || ''),
      homepage: String(obj.homepage || ''),
      count: Number(obj.count || 0),
    }
  } catch {
    return fallback
  }
}

/**
 * 扫描 vendor 目录建立索引。
 *
 * ⚠️ **永不抛异常**。目录缺失 / 文件损坏 / frontmatter 不合法 ——
 *    都记进 `problems` 并跳过那一条，返回一个可用的（哪怕是空的）索引。
 *    理由：它被界面直接依赖，抛错会炸整棵 React 树；
 *    而「角色库空着」只是少了个功能，比白屏轻得多。
 */
function buildIndex() {
  const items = []
  const byId = new Map()
  const problems = []

  for (const dir of AGENT_DIRS) {
    const abs = path.join(VENDOR_DIR, dir)
    let names
    try {
      names = fs.readdirSync(abs)
    } catch {
      continue // 这个分类没同步过来，不是错误
    }
    for (const name of names.sort()) {
      if (!name.endsWith('.md')) continue
      const rel = dir + '/' + name
      if (UPSTREAM_EXCLUDES.has(rel)) continue
      let raw
      try {
        raw = fs.readFileSync(path.join(abs, name), 'utf8')
      } catch (e) {
        problems.push(`${rel}：读取失败 ${(e && e.message) || e}`)
        continue
      }
      const { fields, body } = parseFrontmatter(raw)
      const displayName = String(fields.name || '').trim()
      if (!displayName) {
        problems.push(`${rel}：frontmatter 缺少 name`)
        continue
      }
      const slug = name.replace(/\.md$/, '')
      const id = ID_PREFIX + dir + '/' + slug
      if (byId.has(id)) {
        problems.push(`${rel}：id 与已有条目重复（${id}）`)
        continue
      }
      const item = {
        id,
        category: dir,
        categoryLabel: CATEGORY_LABELS[dir] || dir,
        slug,
        name: displayName,
        description: String(fields.description || '').trim().slice(0, MAX_DESC),
        emoji: String(fields.emoji || '').trim(),
        color: String(fields.color || '').trim(),
        upstreamPath: rel,
        body: cleanBody(body).slice(0, MAX_BODY),
      }
      // 名字索引用小写，中英混排都能搜
      item.haystack = (item.name + ' ' + item.description + ' ' + item.slug + ' ' + item.categoryLabel).toLowerCase()
      items.push(item)
      byId.set(id, item)
    }
  }

  const order = new Map(CATEGORY_ORDER.map((c, i) => [c, i]))
  items.sort((a, b) => {
    const oa = order.has(a.category) ? order.get(a.category) : 999
    const ob = order.has(b.category) ? order.get(b.category) : 999
    return oa - ob || a.category.localeCompare(b.category) || a.name.localeCompare(b.name)
  })

  return { items, byId, source: readSource(), problems, builtAt: Date.now() }
}

function getIndex() {
  if (!cache) cache = buildIndex()
  return cache
}

/** 丢掉索引缓存。仅供测试与「重新同步后刷新」使用。 */
function resetCache() {
  cache = null
}

/* ---------------- 对外查询 ---------------- */

/** 角色库是否可用（vendor 目录里到底有没有东西） */
function isReady() {
  return getIndex().items.length > 0
}

/** 上游来源信息（署名用，界面必须显示） */
function sourceInfo() {
  const idx = getIndex()
  return { ...idx.source, count: idx.items.length, vendorDir: VENDOR_DIR }
}

/** 分类清单（带中文名与条目数），只返回有内容的分类 */
function categories() {
  const idx = getIndex()
  const counts = new Map()
  for (const item of idx.items) counts.set(item.category, (counts.get(item.category) || 0) + 1)
  return CATEGORY_ORDER.filter((c) => counts.has(c)).map((c) => ({
    id: c,
    label: CATEGORY_LABELS[c] || c,
    count: counts.get(c) || 0,
  }))
}

/** 卡片视图（不含正文）—— 列表只搬轻字段，262 条正文一起搬会很浪费 */
function toCard(item) {
  return {
    id: item.id,
    category: item.category,
    categoryLabel: item.categoryLabel,
    name: item.name,
    description: item.description,
    emoji: item.emoji,
    color: item.color,
    // 上游相对路径 —— 署名的一部分（要能指出「这条是从哪个文件来的」）
    upstreamPath: item.upstreamPath,
  }
}

/**
 * 检索角色。
 * @param {{category?: string, query?: string, limit?: number, offset?: number}} [opts]
 * @returns {{ok: boolean, total: number, items: Array, hasMore: boolean}}
 */
function list(opts) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const idx = getIndex()
  const cat = String(o.category == null ? '' : o.category).trim()
  const q = String(o.query == null ? '' : o.query).trim().toLowerCase()
  const terms = q ? q.split(/\s+/).filter(Boolean) : []

  let hit = idx.items
  if (cat) hit = hit.filter((it) => it.category === cat)
  // 多个词是「与」关系：搜「小红书 运营」应该更窄而不是更宽
  if (terms.length > 0) {
    hit = hit.filter((it) => terms.every((t) => it.haystack.includes(t)))
  }

  const limitRaw = Number(o.limit)
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 200) : 60
  const offsetRaw = Number(o.offset)
  const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0

  return {
    ok: true,
    total: hit.length,
    items: hit.slice(offset, offset + limit).map(toCard),
    hasMore: offset + limit < hit.length,
  }
}

/**
 * 取一条角色的完整详情（含正文与署名）。
 *
 * 🔴 未知 id **明确返回 null**，不是 undefined、也不是「随便给一条」——
 *    undefined 会让界面在 `item.name` 上崩，给错的那条更糟。
 * @returns {object|null}
 */
function detail(id) {
  const key = String(id == null ? '' : id).trim()
  if (!key) return null
  const item = getIndex().byId.get(key)
  if (!item) return null
  return { ...toCard(item), body: item.body, source: sourceInfo() }
}

/**
 * 把外部角色转成**装配器认得的角色对象**（形状与 industry-roles.publicRole 一致）。
 *
 * 🔴 `tools` 恒为 `[]` —— 见文件头的治理红线①。
 *    这个字段后面会被 `industry-roles.validateRoleTools()` 那类校验检查，
 *    空数组天然合法；更要紧的是，它保证「选了个外部角色」不会让任何人
 *    在 `settings.tools` 里多出一样东西。
 *
 * @param {string} id
 * @param {{maxChars?: number}} [opts]
 * @returns {object|null} 未知 id 返回 null（由调用方决定怎么兜底）
 */
function toPersona(id, opts) {
  const item = getIndex().byId.get(String(id == null ? '' : id).trim())
  if (!item) return null
  const o = opts && typeof opts === 'object' ? opts : {}
  const maxRaw = Number(o.maxChars)
  const max = Number.isFinite(maxRaw) && maxRaw > 0 ? Math.min(Math.floor(maxRaw), MAX_PERSONA) : MAX_PERSONA
  const src = sourceInfo()

  return {
    id: item.id,
    // 装配器的 buildRoleSection 会拼成「行业 · 角色」两个词，这里用分类做「行业」
    industry: item.categoryLabel,
    role: item.name,
    assistant: {
      figure: 'library',
      name: item.name,
      badge: item.emoji || item.name.slice(0, 1),
      color: item.color || '',
      desc: item.description,
      // 人格说明：只搬正文，且**不含**任何工具声明
      prompt: trimTo(item.body, max),
    },
    // 🔴 治理红线①：外部角色不携带任何工具，一个都不带。
    tools: [],
    // 署名（红线④）：界面必须显示得出来
    source: src,
    // 让界面能明确区分「本平台行业角色」与「外部资料角色」
    external: true,
  }
}

/** 概览（自检用，不含正文） */
function stats() {
  const idx = getIndex()
  return {
    ready: idx.items.length > 0,
    count: idx.items.length,
    categories: categories().length,
    source: idx.source,
    problems: idx.problems.slice(),
  }
}

module.exports = {
  // 查询
  isReady,
  sourceInfo,
  categories,
  list,
  detail,
  toPersona,
  stats,
  // 治理（导入闸门与单测共用同一份规则）
  scanContent,
  parseFrontmatter,
  cleanBody,
  trimTo,
  resetCache,
  // 常量
  VENDOR_DIR,
  ID_PREFIX,
  AGENT_DIRS,
  UPSTREAM_EXCLUDES,
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  SCAN_RULES,
  MAX_PERSONA,
  MAX_BODY,
}
