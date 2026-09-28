/* ============================================================
 * 更新检查（只检查，不安装）
 *
 * 为什么先做「只检查」而不是 electron-builder 的自动更新：
 *
 *   electron-builder 的 autoUpdater 在 Windows 上走 NSIS **静默安装** ——
 *   下载完直接重启替换程序，用户全程没有确认的机会。
 *   对一个「本地跑、持有 API Key、正在执行受控写入」的桌面应用来说，
 *   这是不能接受的失败模式：一次推送事故就能把用户的工作环境换掉。
 *
 *   所以这里只做前半段：**看到有新版本，把版本号 / 说明 / 下载页摆出来，
 *   由用户自己决定去不去下载**。安装动作永远发生在应用之外。
 *
 * 目标地址是**可配置**的：默认指向安装包分发用的静态 JSON。
 * 配置为空字符串时视为「不检查」—— 面向内网部署 / 私有化场景，
 * 不该出现「隔几秒去连一个外网域名」这种行为。
 *
 * ⚠️ 网络失败一律**静默降级**，绝不弹错、绝不写日志噪音：
 *   一个桌面应用每次启动都因为「更新服务器连不上」打扰用户，
 *   比「用户手动点检查时看到一句失败」糟糕得多。
 * ============================================================ */

'use strict'

const https = require('node:https')
const http = require('node:http')
const { URL } = require('node:url')

const DEFAULT_TIMEOUT_MS = 8000
const MAX_BODY_BYTES = 512 * 1024

/** 版本号只允许数字与点，其它字符一律剥掉 —— 防止拼进提示语里搞出怪东西 */
function normalizeVersion(v) {
  return String(v == null ? '' : v).trim().replace(/^v/i, '')
}

/**
 * 解析成可比较的段数组 + 预发布标识。
 *   1.2.3       → { nums: [1,2,3], pre: '' }
 *   1.2.3-alpha → { nums: [1,2,3], pre: 'alpha' }
 *   认不出的版本号返回 null，由调用方按「无法比较」处理。
 */
function parseVersionInfo(v) {
  const s = normalizeVersion(v)
  if (!s) return null
  const m = /^(\d+(?:\.\d+)*)(?:[-+](.+))?$/.exec(s)
  if (!m) return null
  const nums = m[1].split('.').map((n) => Number(n))
  if (nums.some((n) => !Number.isFinite(n))) return null
  return { nums, pre: String(m[2] || '') }
}

/** 兼容旧调用：返回带预发布标记的数组（-1 = 预发布） */
function parseVersion(v) {
  const info = parseVersionInfo(v)
  if (!info) return null
  return info.nums.concat([info.pre ? -1 : 0])
}

/**
 * 比较两个版本号：a > b 返回 1，a < b 返回 -1，相等 0，无法比较返回 null。
 *
 * 🔴 「无法比较」必须与「相等」分开返回。
 *   若把认不出的版本号当成 0（相等），界面就会说「已是最新」——
 *   用户看到的是一个**确定但错误**的结论。
 *   返 null 让上层如实说「读不懂对方的版本号」。
 *
 * 🔴 预发布标识要**逐字比较**，不能只看「有没有后缀」。
 *   1.2.3-alpha 与 1.2.3-beta 数字段完全相同，若只比 -1/0 标记会判成相等 ⇒
 *   界面张口就说「已是最新版本（1.2.3-alpha）」——而清单上明明写着 beta。
 *   这类「确定但错误」的结论比「比不了」更有害，所以后缀不同一律返 null。
 */
function compareVersion(a, b) {
  const ia = parseVersionInfo(a)
  const ib = parseVersionInfo(b)
  if (!ia || !ib) return null
  const len = Math.max(ia.nums.length, ib.nums.length)
  for (let i = 0; i < len; i++) {
    const x = ia.nums[i] === undefined ? 0 : ia.nums[i]
    const y = ib.nums[i] === undefined ? 0 : ib.nums[i]
    if (x !== y) return x > y ? 1 : -1
  }
  // 数字段相同，开始看预发布标识
  if (ia.pre === ib.pre) return 0
  if (!ia.pre) return 1 // 正式版 > 预发布版
  if (!ib.pre) return -1
  // 两边都是预发布但标识不同：语义化版本按字典序，但工程上「alpha→beta」
  // 是不是升级取决于发布者的命名习惯，靠猜迟早出错。统一返 null 交由上层如实说明。
  return null
}

/**
 * 把发布清单整理成界面能直接用的形状。
 *
 * manifest 期望形如：
 *   { "version": "0.4.0", "notes": "……", "url": "https://…/风候-0.4.0-安装包.exe",
 *     "publishedAt": "2026-09-30", "minVersion": "0.2.0", "mandatory": false }
 *
 * 只挑认识的字段；多出来的字段一概不进结果（发布清单是外部输入，
 * 不能让它往界面上灌任意内容）。
 */
function normalizeManifest(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const latest = normalizeVersion(src.version)
  const out = {
    version: latest,
    notes: String(src.notes == null ? '' : src.notes).slice(0, 4000),
    url: '',
    publishedAt: String(src.publishedAt || '').slice(0, 40),
    minVersion: normalizeVersion(src.minVersion),
    mandatory: src.mandatory === true,
  }
  /* 🔴 只放行 http/https。清单里的 url 是**远端可控输入**，
     若允许 file: / javascript: 之类，点击就等于把用户交给对方。
     非法就丢掉 —— 界面会说「没有下载地址」，这比给一个危险链接好。 */
  const url = String(src.url == null ? '' : src.url).trim()
  if (url) {
    try {
      const u = new URL(url)
      if (u.protocol === 'https:' || u.protocol === 'http:') out.url = url
    } catch {
      /* 解析不了就当没有 */
    }
  }
  return out
}

/**
 * 判断「该不该提示升级」，并把结论与理由一起返回。
 *
 * 返回 { available, reason, ... }，其中 reason 是**给人看的中文**，
 * 界面直接展示即可 —— 不让界面自己拼判断逻辑，否则两处的版本比较迟早分叉。
 *
 * 判定规则（按顺序）：
 *   1) 清单没给版本号         → unknown，如实说「读不懂」
 *   2) 本机版本号也认不出     → unknown
 *   3) 对方更新               → available
 *   4) 同版本但本地是预发布   → available（预发布 → 同号正式版，算升级）
 *   5) 否则                   → latest
 */
function evaluate(current, manifest) {
  const m = normalizeManifest(manifest)
  const cur = normalizeVersion(current)
  if (!m.version) {
    return { status: 'unknown', available: false, reason: '发布信息里没有版本号', current: cur, latest: m }
  }
  const cmp = compareVersion(m.version, cur)
  if (cmp === null) {
    return {
      status: 'unknown',
      available: false,
      reason: '无法比较版本号（本机 ' + (cur || '未知') + '，远端 ' + m.version + '）',
      current: cur,
      latest: m,
    }
  }
  if (cmp > 0) {
    return {
      status: 'available',
      available: true,
      reason:
        '发现新版本 ' + m.version + '（当前 ' + cur + '）',
      current: cur,
      latest: m,
    }
  }
  /* 同号：0.3.0-alpha 相对 0.3.0 仍是「旧」——界面上不该说「已是最新」误导用户。
     ⚠️ 这一步只处理「本地是预发布、远端是同号正式版」。
       两边都是预发布但后缀不同（alpha vs beta）时 compareVersion 已返 null，
       不会走到这里 —— 那类情况在上面的 unknown 分支如实说明。 */
  if (cmp === 0) {
    const curInfo = parseVersionInfo(cur)
    const latInfo = parseVersionInfo(m.version)
    if (curInfo && latInfo && curInfo.pre && !latInfo.pre) {
      return {
        status: 'available',
        available: true,
        reason: '当前是预发布版 ' + cur + '，已有同号正式版 ' + m.version,
        current: cur,
        latest: m,
      }
    }
  }
  return {
    status: 'latest',
    available: false,
    reason: '已是最新版本（' + cur + '）',
    current: cur,
    latest: m,
  }
}

/** 极简 GET，只取文本、限时限量。失败抛错，由上层翻译成结果对象 */
function fetchText(url, { timeoutMs = DEFAULT_TIMEOUT_MS, headers } = {}) {
  return new Promise((resolve, reject) => {
    let u
    try {
      u = new URL(url)
    } catch {
      reject(new Error('地址格式不对'))
      return
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      reject(new Error('只支持 http/https 地址'))
      return
    }
    const lib = u.protocol === 'https:' ? https : http
    const req = lib.request(
      {
        method: 'GET',
        hostname: u.hostname,
        port: u.port || undefined,
        path: u.pathname + (u.search || ''),
        headers: Object.assign(
          { 'User-Agent': 'FengHou-Desktop', Accept: 'application/json' },
          headers || {},
        ),
      },
      (res) => {
        // 跟随一次跳转即可，避免把自己绕进循环里
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume()
          resolve(fetchText(new URL(res.headers.location, u).toString(), { timeoutMs }))
          return
        }
        if (res.statusCode !== 200) {
          res.resume()
          reject(new Error('服务器返回 ' + res.statusCode))
          return
        }
        let size = 0
        const chunks = []
        res.on('data', (chunk) => {
          size += chunk.length
          if (size > MAX_BODY_BYTES) {
            req.destroy()
            reject(new Error('发布信息过大，已中止'))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      },
    )
    req.setTimeout(timeoutMs, () => {
      req.destroy()
      reject(new Error('连接超时（' + timeoutMs + 'ms）'))
    })
    req.on('error', (e) => reject(new Error((e && e.message) || '网络不可用')))
    req.end()
  })
}

/**
 * 检查更新。
 *
 * @param {object} opts
 * @param {string} opts.currentVersion  本机版本（app.getVersion()）
 * @param {string} [opts.feedUrl]       发布清单地址；空 = 未配置
 * @param {boolean} [opts.allowNetwork] 允许联网。`--smoke` 下必须传 false
 * @param {number} [opts.timeoutMs]
 * @param {Function} [opts.fetchText]   注入以便单测（默认走真实网络）
 *
 * 🔴 返回值**永远**是一个结构完整的对象，不抛错、不返回 null。
 *   界面直接依赖它渲染，一旦抛错就会把「检查更新」这个小功能
 *   变成整页白屏 —— 见记忆里的两条兜底原则。
 */
async function checkForUpdate(opts) {
  const o = opts || {}
  const current = normalizeVersion(o.currentVersion)
  const feedUrl = String(o.feedUrl == null ? '' : o.feedUrl).trim()
  const base = {
    ok: false,
    status: 'skipped',
    available: false,
    reason: '',
    current,
    latest: null,
    checkedAt: Date.now(),
    feedUrl: feedUrl ? feedUrl.replace(/\/\/[^@/]*@/, '//') : '',
  }

  if (!feedUrl) {
    return Object.assign(base, {
      reason: '没有配置更新地址（私有化部署下这是正常的）',
    })
  }
  if (o.allowNetwork === false) {
    return Object.assign(base, { reason: '当前为离线校验，未发起网络请求' })
  }

  const doFetch = o.fetchText || fetchText
  let text
  try {
    text = await doFetch(feedUrl, { timeoutMs: Number(o.timeoutMs) || DEFAULT_TIMEOUT_MS })
  } catch (e) {
    /* 网络层面的失败：如实说「没连上」，但**不改 status** 之外的任何状态。
       不说「已是最新」—— 那是在没有依据的情况下给了一个让人安心的假答案。 */
    return Object.assign(base, {
      status: 'error',
      reason: '无法获取更新信息：' + ((e && e.message) || '网络不可用'),
    })
  }

  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return Object.assign(base, { status: 'error', reason: '更新信息不是合法的 JSON' })
  }

  const result = evaluate(current, parsed)
  return {
    ok: true,
    status: result.status,
    available: result.available,
    reason: result.reason,
    current,
    latest: result.latest,
    checkedAt: Date.now(),
    feedUrl: base.feedUrl,
  }
}

/* ---------------- 启动时的「隔天一次」节流 ---------------- */

const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000

/**
 * 判断该不该做一次自动检查。**纯函数** —— 时间由调用方传入，便于测试。
 *
 * 规则：
 *   - 从未记过           → 该查
 *   - 记录的时间戳不合法 → 该查（宁多查一次，也别因为一条坏记录永远不查）
 *   - 距上次不足 24h     → 不查
 *
 * ⚠️ 未来时间（用户改过系统时钟）视为「刚查过」而不是「很久没查」：
 *   否则每次启动都会连一次网络，正是要避免的行为。
 */
function shouldCheck(lastCheckedAt, now) {
  const last = Number(lastCheckedAt)
  const t = Number.isFinite(Number(now)) ? Number(now) : Date.now()
  if (!Number.isFinite(last) || last <= 0) return true
  const delta = t - last
  if (delta < 0) return false
  return delta >= CHECK_INTERVAL_MS
}

module.exports = {
  checkForUpdate,
  evaluate,
  compareVersion,
  parseVersion,
  parseVersionInfo,
  normalizeVersion,
  normalizeManifest,
  shouldCheck,
  fetchText,
  limits: { DEFAULT_TIMEOUT_MS, MAX_BODY_BYTES, CHECK_INTERVAL_MS },
}
