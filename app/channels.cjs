/* ============================================================
 * 远端指令管线（与传输方式无关）
 *
 * 这一层的价值在于：企业微信、后续的飞书/钉钉、以及本机局域网通道，
 * 复用的都是同一套「收指令 → 处理 → 回结果」的逻辑。通道只负责收发。
 *
 * 两条必须遵守的规则，都来自企业微信官方文档的硬限制：
 *
 *   1. 用户发消息后必须 3 分钟内回复，超时那条消息会被截断。
 *      所以绝不能「等模型跑完再回」——必须立即回执，结果异步推送。
 *   2. 平台会重试推送同一条消息。必须按 msgId 去重，否则一次指令会被执行多次
 *      （对企业微信来说是重复回复，对未来的写操作来说就是重复扣款级别的灾难）。
 *
 * 安全边界：通道只提供「收发消息」能力，不提供任何文件或命令能力。
 * 远端来的文本一律当作不可信输入处理，权限上限与本机对话完全一致。
 * ============================================================ */

'use strict'

const http = require('node:http')
const crypto = require('node:crypto')

const DEFAULT_PROGRESS_AFTER_MS = 60000 // 超过这个时长先回一条「还在处理」
const DEFAULT_DEDUPE_WINDOW_MS = 10 * 60 * 1000
const DEFAULT_MAX_AUDIT = 200
const DEFAULT_MAX_HISTORY = 12 // 每个会话保留的轮次，防止无限增长

class RemotePipeline {
  /**
   * @param {object} opts
   * @param {Function} opts.run  处理一条指令：({ sessionKey, text, history }) => Promise<string>
   * @param {Function} [opts.log]
   */
  constructor(opts) {
    this.run = opts.run
    this.log = opts.log || (() => {})
    this.progressAfterMs = opts.progressAfterMs || DEFAULT_PROGRESS_AFTER_MS
    this.dedupeWindowMs = opts.dedupeWindowMs || DEFAULT_DEDUPE_WINDOW_MS
    this.maxAudit = opts.maxAudit || DEFAULT_MAX_AUDIT

    this.sessions = new Map()
    this.seen = new Map()
    this.audit = []
    this.queue = []
    this.draining = false

    this.stats = {
      received: 0,
      duplicates: 0,
      empty: 0,
      accepted: 0,
      done: 0,
      failed: 0,
      slow: 0,
    }
  }

  static sessionKeyOf(channel, userId) {
    return String(channel) + ':' + String(userId)
  }

  /**
   * 企微会重试推送，同一条消息只能被接受一次。
   *
   * 去重键必须带上 userId。早先只用 channel + msgId，导致两个不同用户
   * 若 msgId 恰好相同，后者的指令会被静默丢弃 —— 这种缺陷在生产上极难定位
   * （表现为「某些用户的指令偶尔没反应」）。企业微信的 msgId 虽然是全局唯一，
   * 但不应把正确性建立在「上游一定全局唯一」这个假设上。
   */
  isDuplicate(channel, userId, msgId) {
    if (!msgId) return false
    const key = String(channel) + '#' + String(userId) + '#' + String(msgId)
    const now = Date.now()

    for (const entry of this.seen) {
      if (now - entry[1] > this.dedupeWindowMs) this.seen.delete(entry[0])
    }

    if (this.seen.has(key)) return true
    this.seen.set(key, now)
    return false
  }

  pushAudit(entry) {
    this.audit.push(Object.assign({ at: Date.now() }, entry))
    if (this.audit.length > this.maxAudit) this.audit.splice(0, this.audit.length - this.maxAudit)
  }

  getSession(sessionKey) {
    let s = this.sessions.get(sessionKey)
    if (!s) {
      s = { sessionKey, history: [], createdAt: Date.now(), count: 0 }
      this.sessions.set(sessionKey, s)
    }
    return s
  }

  /**
   * 接收一条远端指令。
   *
   * @param {object} p
   * @param {string} p.channel    通道标识，如 'local' / 'wecom'
   * @param {string} p.userId     远端用户标识
   * @param {string} [p.userName]
   * @param {string} [p.msgId]    用于去重；缺省则不去重
   * @param {string} p.text       指令原文
   * @param {Function} [p.onAck]      立即回执（企微必须用它，因为 3 分钟硬限制）
   * @param {Function} [p.onProgress] 长任务进度提醒
   * @returns {Promise<object>} { accepted, reason?, sessionKey?, reply?, error? }
   */
  async handle(p) {
    this.stats.received++

    if (this.isDuplicate(p.channel, p.userId, p.msgId)) {
      this.stats.duplicates++
      this.pushAudit({ channel: p.channel, userId: p.userId, text: p.text, result: 'duplicate' })
      return { accepted: false, reason: 'duplicate' }
    }

    const text = String(p.text == null ? '' : p.text).trim()
    if (!text) {
      this.stats.empty++
      this.pushAudit({ channel: p.channel, userId: p.userId, text: '', result: 'empty' })
      return { accepted: false, reason: 'empty' }
    }

    const sessionKey = RemotePipeline.sessionKeyOf(p.channel, p.userId)
    const session = this.getSession(sessionKey)
    session.channel = p.channel
    session.userId = p.userId
    session.userName = p.userName || session.userName
    session.count++
    session.lastAt = Date.now()

    this.stats.accepted++
    this.pushAudit({
      channel: p.channel,
      userId: p.userId,
      userName: p.userName,
      text,
      sessionKey,
      result: 'accepted',
    })

    // 立即回执：这是满足「3 分钟内必须回复」的关键动作
    if (p.onAck) {
      try {
        await p.onAck()
      } catch (e) {
        this.log('[通道] 回执发送失败：' + e.message)
      }
    }

    return this.execute({ session, sessionKey, text, p })
  }

  async execute(task) {
    const started = Date.now()
    let timer = null

    try {
      if (this.progressAfterMs > 0 && task.p.onProgress) {
        timer = setTimeout(() => {
          this.stats.slow++
          Promise.resolve(task.p.onProgress()).catch(() => {})
        }, this.progressAfterMs)
      }

      const reply = await this.run({
        sessionKey: task.sessionKey,
        text: task.text,
        history: task.session.history.slice(),
      })

      const body = String(reply == null ? '' : reply).trim() || '（没有产生内容）'
      const elapsedMs = Date.now() - started

      // 记入会话历史，让同一用户后续提问有上下文
      task.session.history.push({ role: 'user', content: task.text })
      task.session.history.push({ role: 'assistant', content: body })
      if (task.session.history.length > DEFAULT_MAX_HISTORY) {
        task.session.history.splice(0, task.session.history.length - DEFAULT_MAX_HISTORY)
      }

      this.stats.done++
      this.pushAudit({ ...task.p, result: 'done', elapsedMs })
      return { accepted: true, sessionKey: task.sessionKey, reply: body, elapsedMs }
    } catch (err) {
      const msg = (err && err.message) || String(err)
      this.stats.failed++
      this.pushAudit({ ...task.p, result: 'failed', error: msg })
      return { accepted: true, sessionKey: task.sessionKey, error: msg }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /** 会话与审计快照，供界面展示 */
  snapshot() {
    const sessions = []
    for (const s of this.sessions.values()) {
      sessions.push({
        sessionKey: s.sessionKey,
        channel: s.channel,
        userName: s.userName,
        count: s.count,
        lastAt: s.lastAt,
        turns: Math.floor(s.history.length / 2),
      })
    }
    sessions.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0))
    return {
      stats: { ...this.stats },
      sessions,
      audit: this.audit.slice(-60).reverse(),
    }
  }

  /** 清空会话历史与审计（不动统计） */
  reset() {
    this.sessions.clear()
    this.audit = []
    this.seen.clear()
  }
}

/* ============================================================
 * 本机通道（HTTP）
 *
 * 为什么先做它：企业微信通道需要企业主体与自建应用凭据，短期内拿不到；
 * 而「手机发指令 → 电脑执行 → 结果回传」这条主链路完全可以用局域网实现，
 * 今天就能真正跑起来、也才能真正被验证。
 *
 * 安全设计（勿削弱）：
 *   - 默认只绑 127.0.0.1；开放到局域网必须显式开启，且界面会明确告警
 *   - 所有指令请求必须携带令牌，令牌由本机生成、加密保存、只在界面显示
 *   - 网页里不内嵌令牌，必须手动输入 —— 否则任何能打开该页面的人都拿到了权限
 *   - 请求体大小上限、每窗口请求数上限
 *   - 令牌比较使用定时安全比较，避免时序侧信道
 * ============================================================ */

const MAX_BODY_BYTES = 64 * 1024
const RATE_WINDOW_MS = 60000
const RATE_MAX = 30

const PHONE_PAGE = [
  '<!doctype html>',
  '<html lang="zh-CN"><head>',
  '<meta charset="utf-8" />',
  '<meta name="viewport" content="width=device-width,initial-scale=1" />',
  '<title>风候 · 远控</title>',
  '<style>',
  'body{font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;',
  'margin:0;padding:18px;background:#f4f6f8;color:#1f2329}',
  'h1{font-size:17px;margin:6px 0 2px;letter-spacing:2px}',
  '.sub{font-size:12px;color:#8b919b;margin-bottom:14px}',
  'label{display:block;font-size:12.5px;color:#5c636e;margin:12px 0 5px}',
  'input,textarea{width:100%;box-sizing:border-box;padding:10px 11px;font-size:14px;',
  'border:1px solid #d8dde5;border-radius:8px;background:#fff;outline:none}',
  'input:focus,textarea:focus{border-color:#2f6bff}',
  'textarea{min-height:92px;resize:vertical;font-family:inherit}',
  'button{width:100%;margin-top:14px;padding:12px;font-size:15px;border:0;border-radius:8px;',
  'background:#2f6bff;color:#fff;font-weight:500}',
  'button:disabled{opacity:.45}',
  '#out{margin-top:16px;padding:12px;background:#fff;border:1px solid #e6e9ee;border-radius:8px;',
  'font-size:13.5px;line-height:1.65;white-space:pre-wrap;word-break:break-word;display:none}',
  '.err{color:#a32525;border-color:#e8b4b4 !important}',
  '</style></head><body>',
  '<h1>风候 · 远控</h1>',
  '<div class="sub">向这台电脑上的风候下达指令</div>',
  '<label>访问令牌（在电脑端「远控通道」里查看）</label>',
  '<input id="tk" type="password" autocomplete="off" placeholder="粘贴令牌" />',
  '<label>指令</label>',
  '<textarea id="tx" placeholder="例如：把资料库里关于部署的文档要点总结一下"></textarea>',
  '<button id="go">发送</button>',
  '<div id="out"></div>',
  '<script>',
  'var tk=document.getElementById("tk"),tx=document.getElementById("tx"),',
  'go=document.getElementById("go"),out=document.getElementById("out");',
  'tk.value=localStorage.getItem("fh_tk")||"";',
  'tk.oninput=function(){localStorage.setItem("fh_tk",tk.value)};',
  'go.onclick=async function(){',
  '  var t=tx.value.trim();',
  '  if(!tk.value.trim()){alert("请先填访问令牌");return}',
  '  if(!t){return}',
  '  go.disabled=true;go.textContent="处理中…";',
  '  out.style.display="block";out.className="";out.textContent="已发送，等待处理…";',
  '  try{',
  '    var r=await fetch("/command",{method:"POST",',
  '      headers:{"content-type":"application/json","x-fenghou-token":tk.value.trim()},',
  '      body:JSON.stringify({text:t})});',
  '    var j=await r.json();',
  '    if(j.ok){out.textContent=j.reply}else{out.className="err";out.textContent="失败："+(j.reason||j.error||"未知错误")}',
  '  }catch(e){out.className="err";out.textContent="请求异常："+e.message}',
  '  go.disabled=false;go.textContent="发送";',
  '};',
  '</script></body></html>',
].join('\n')

/** 定时安全比较，避免通过响应耗时猜测令牌 */
function safeEqual(a, b) {
  const ba = Buffer.from(String(a == null ? '' : a))
  const bb = Buffer.from(String(b == null ? '' : b))
  if (ba.length !== bb.length) return false
  return crypto.timingSafeEqual(ba, bb)
}

function generateToken() {
  return crypto.randomBytes(24).toString('base64url')
}

/**
 * 创建本机 HTTP 通道。
 *
 * @param {object} opts
 * @param {RemotePipeline} opts.pipeline
 * @param {Function} opts.getToken   () => string 当前有效令牌
 * @param {string} [opts.host]       默认 127.0.0.1
 * @param {number} [opts.port]       默认 8791；传 0 表示随机端口
 * @param {Function} [opts.onLog]
 */
function createLocalChannel(opts) {
  const host = opts.host || '127.0.0.1'
  const port = opts.port == null ? 8791 : opts.port
  const getToken = opts.getToken
  const log = opts.onLog || (() => {})
  const rate = { windowStart: 0, count: 0 }

  const server = http.createServer((req, res) => {
    const url = req.url || '/'

    const sendJson = (code, obj) => {
      const body = JSON.stringify(obj)
      res.writeHead(code, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      res.end(body)
    }

    // 页面本身不需要令牌：里面不含令牌，打开也只是看到一个输入框
    if (req.method === 'GET' && (url === '/' || url === '/index.html')) {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      })
      res.end(PHONE_PAGE)
      return
    }

    if (req.method === 'POST' && url === '/pair') {
      const chunks = []
      let size = 0
      let aborted = false
      req.on('data', (c) => {
        if (aborted) return
        size += c.length
        if (size > MAX_BODY_BYTES) { aborted = true; sendJson(413, { ok: false, reason: '请求体过大' }); req.destroy(); return }
        chunks.push(c)
      })
      req.on('end', () => {
        if (aborted) return
        let body
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { sendJson(400, { ok: false, reason: '请求格式不正确' }); return }
        if (typeof opts.consumePairing !== 'function') { sendJson(503, { ok: false, reason: '当前客户端不支持小程序绑定' }); return }
        const result = opts.consumePairing(String(body.code || ''), String(body.clientId || ''), String(body.userId || ''))
        sendJson(result && result.ok ? 200 : 409, result || { ok: false, reason: '配对失败' })
      })
      return
    }

    if (req.method !== 'POST' || url !== '/command') {
      sendJson(404, { ok: false, reason: 'not_found' })
      return
    }

    // 限流
    const now = Date.now()
    if (now - rate.windowStart > RATE_WINDOW_MS) {
      rate.windowStart = now
      rate.count = 0
    }
    rate.count++
    if (rate.count > RATE_MAX) {
      sendJson(429, { ok: false, reason: '请求过于频繁，请稍后再试' })
      return
    }

    const expected = getToken()
    const provided = req.headers['x-fenghou-token']
    if (!expected || !provided || !safeEqual(provided, expected)) {
      log('[通道] 令牌校验失败，已拒绝请求')
      sendJson(401, { ok: false, reason: opts.isMiniappBound && !opts.isMiniappBound() ? '客户端已解除小程序绑定，请重新扫码' : '令牌无效' })
      return
    }

    const chunks = []
    let size = 0
    let aborted = false

    req.on('data', (c) => {
      if (aborted) return
      size += c.length
      if (size > MAX_BODY_BYTES) {
        aborted = true
        sendJson(413, { ok: false, reason: '请求体过大' })
        req.destroy()
        return
      }
      chunks.push(c)
    })

    req.on('end', () => {
      if (aborted) return
      let text = ''
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        text = String((parsed && parsed.text) || '')
      } catch {
        sendJson(400, { ok: false, reason: '请求格式不正确' })
        return
      }

      const userId = String(req.headers['x-fenghou-user'] || 'local-user')

      opts.pipeline
        .handle({
          channel: 'local',
          userId,
          userName: '局域网用户',
          // 不按 msgId 去重：本通道是同步请求-响应，用户主动重发就该被执行
          text,
        })
        .then((r) => {
          if (r.accepted && r.reply) {
            sendJson(200, { ok: true, reply: r.reply, elapsedMs: r.elapsedMs })
          } else if (r.accepted && r.error) {
            sendJson(200, { ok: false, reason: r.error })
          } else {
            sendJson(400, { ok: false, reason: r.reason || '未接受' })
          }
        })
        .catch((err) => {
          sendJson(500, { ok: false, reason: (err && err.message) || '内部错误' })
        })
    })
  })

  let actualPort = null

  return {
    start() {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          actualPort = server.address().port
          log('[通道] 已监听 ' + host + ':' + actualPort)
          resolve(actualPort)
        })
      })
    },
    stop() {
      return new Promise((resolve) => {
        if (!server.listening) return resolve()
        server.close(() => resolve())
      })
    },
    get port() {
      return actualPort
    },
    get host() {
      return host
    },
  }
}

module.exports = {
  RemotePipeline,
  createLocalChannel,
  generateToken,
  safeEqual,
  PHONE_PAGE,
  constants: { DEFAULT_PROGRESS_AFTER_MS, MAX_BODY_BYTES, RATE_MAX, RATE_WINDOW_MS },
}
