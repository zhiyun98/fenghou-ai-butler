/* ============================================================
 * 本地账户
 *
 * ⚠️ 先说清它是什么、不是什么（界面与文档都必须如实说明）
 *
 *   是：本机上的使用者身份与**数据隔离**。不同账户的会话、设置、API Key、
 *       资料目录授权互相独立，互不干扰。这是清单里「用户信息」与
 *       权限分层（L1/L2/L3）的地基。
 *
 *   不是：安全防护。**没有服务器参与校验**，账户数据就在本机文件里。
 *       任何能登录该 Windows 账户的人，都能直接读到这些文件。
 *       所以它挡的是「使用者之间串数据」，不是「攻击者」。
 *
 *   将来若接入真实后端，本模块的作用域应缩为「本地登录态缓存」，
 *   密码校验必须交给服务端 —— 不要在这里偷偷加"看起来像真的"的逻辑。
 *
 * 凭据处理：
 *   - 密码只用 scrypt 加盐哈希，**绝不保存明文，也不保存可逆密文**
 *   - 比较用定时安全比较
 *   - 连续失败会限速，避免本地被脚本爆破
 * ============================================================ */

'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const MIN_PASSWORD = 8
const MAX_PASSWORD = 128
const MIN_NAME = 2
const MAX_NAME = 20

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 }
const MAX_FAILS = 5
const FAIL_WINDOW_MS = 5 * 60 * 1000
const LOCK_MS = 60 * 1000

let seq = 0
const newId = () => 'u' + Date.now().toString(36) + '-' + (++seq)

/** 用户名规则：字母/数字/下划线/汉字/连字符，2-20 个字符 */
function validateName(name) {
  const n = String(name == null ? '' : name).trim()
  if (n.length < MIN_NAME) return { ok: false, message: '用户名至少 ' + MIN_NAME + ' 个字符' }
  if (n.length > MAX_NAME) return { ok: false, message: '用户名最多 ' + MAX_NAME + ' 个字符' }
  if (/[\u0000-\u001f]/.test(n)) return { ok: false, message: '用户名含非法字符' }
  if (n !== String(name)) {
    // 首尾空格会导致「看起来一样却不是同一个账户」，直接拒绝比静默裁剪安全
    return { ok: false, message: '用户名首尾不能有空格' }
  }
  return { ok: true, name: n }
}

function validatePassword(pwd, name) {
  const p = String(pwd == null ? '' : pwd)
  if (p.length < MIN_PASSWORD) return { ok: false, message: '密码至少 ' + MIN_PASSWORD + ' 位' }
  if (p.length > MAX_PASSWORD) return { ok: false, message: '密码最多 ' + MAX_PASSWORD + ' 位' }
  if (name && p.toLowerCase() === String(name).toLowerCase()) {
    return { ok: false, message: '密码不能与用户名相同' }
  }
  return { ok: true, password: p }
}

function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex')
  const key = crypto.scryptSync(password, s, SCRYPT.keylen, {
    N: SCRYPT.N,
    r: SCRYPT.r,
    p: SCRYPT.p,
  })
  return { salt: s, hash: key.toString('hex'), params: { ...SCRYPT } }
}

function verifyHash(password, record) {
  try {
    const params = record.params || SCRYPT
    const key = crypto.scryptSync(password, record.salt, params.keylen, {
      N: params.N,
      r: params.r,
      p: params.p,
    })
    const expected = Buffer.from(record.hash, 'hex')
    if (key.length !== expected.length) return false
    return crypto.timingSafeEqual(key, expected)
  } catch {
    return false
  }
}

class AccountStore {
  /**
   * @param {object} opts
   * @param {string} opts.file   账户文件路径（accounts.json）
   * @param {Function} [opts.log]
   */
  constructor(opts) {
    this.file = opts.file
    this.log = opts.log || (() => {})
    /** @type {Map<string, object>} */
    this.accounts = new Map()
    /** 内存中的失败计数：{ [nameLower]: { count, firstAt, lockedUntil } } */
    this.fails = new Map()
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8')
      const obj = JSON.parse(raw)
      const list = Array.isArray(obj.accounts) ? obj.accounts : []
      for (const a of list) {
        if (a && a.id && a.name && a.salt && a.hash) {
          this.accounts.set(String(a.id), {
            id: String(a.id),
            name: String(a.name),
            salt: String(a.salt),
            hash: String(a.hash),
            params: a.params || { ...SCRYPT },
            createdAt: Number(a.createdAt) || Date.now(),
            lastLoginAt: Number(a.lastLoginAt) || 0,
          })
        }
      }
      return { loaded: this.accounts.size }
    } catch {
      // 文件不存在 = 首次运行，这是正常情况
      return { loaded: 0 }
    }
  }

  persist() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const payload = JSON.stringify(
        { version: 1, accounts: Array.from(this.accounts.values()) },
        null,
        2,
      )
      const tmp = this.file + '.tmp'
      fs.writeFileSync(tmp, payload, 'utf8')
      try {
        fs.renameSync(tmp, this.file)
      } catch {
        fs.writeFileSync(this.file, payload, 'utf8')
      }
      return true
    } catch (e) {
      this.log('[账户] 保存失败：' + ((e && e.message) || e))
      return false
    }
  }

  /** 对外列表：绝不包含盐与哈希 */
  list() {
    return Array.from(this.accounts.values())
      .map((a) => ({
        id: a.id,
        name: a.name,
        createdAt: a.createdAt,
        lastLoginAt: a.lastLoginAt,
      }))
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  findByName(name) {
    const n = String(name || '').trim().toLowerCase()
    for (const a of this.accounts.values()) {
      if (a.name.toLowerCase() === n) return a
    }
    return null
  }

  count() {
    return this.accounts.size
  }

  /** 是否已有账户 —— 决定界面显示「注册第一个账户」还是「登录」 */
  hasAny() {
    return this.accounts.size > 0
  }

  checkLock(name) {
    const key = String(name || '').trim().toLowerCase()
    const rec = this.fails.get(key)
    if (!rec) return { locked: false }
    if (rec.lockedUntil && rec.lockedUntil > Date.now()) {
      return {
        locked: true,
        seconds: Math.ceil((rec.lockedUntil - Date.now()) / 1000),
      }
    }
    return { locked: false }
  }

  noteFail(name) {
    const key = String(name || '').trim().toLowerCase()
    const now = Date.now()
    let rec = this.fails.get(key)
    if (!rec || now - rec.firstAt > FAIL_WINDOW_MS) rec = { count: 0, firstAt: now }
    rec.count++
    if (rec.count >= MAX_FAILS) rec.lockedUntil = now + LOCK_MS
    this.fails.set(key, rec)
    return rec
  }

  clearFail(name) {
    this.fails.delete(String(name || '').trim().toLowerCase())
  }

  register(name, password) {
    const vn = validateName(name)
    if (!vn.ok) return vn
    const vp = validatePassword(password, vn.name)
    if (!vp.ok) return vp

    if (this.findByName(vn.name)) {
      return { ok: false, message: '这个用户名已经存在' }
    }

    const cred = hashPassword(vp.password)
    const account = {
      id: newId(),
      name: vn.name,
      salt: cred.salt,
      hash: cred.hash,
      params: cred.params,
      createdAt: Date.now(),
      // 注册完就是登录状态，所以这里也要记上时间，
      // 否则界面上会显示「上次登录：从未」，看起来像没登录成功
      lastLoginAt: Date.now(),
    }
    this.accounts.set(account.id, account)
    const saved = this.persist()
    if (!saved) {
      return { ok: false, message: '账户写入磁盘失败，请检查磁盘权限' }
    }
    return { ok: true, user: { id: account.id, name: account.name } }
  }

  login(name, password) {
    const lock = this.checkLock(name)
    if (lock.locked) {
      return { ok: false, message: '尝试次数过多，请 ' + lock.seconds + ' 秒后再试', locked: true }
    }

    const acc = this.findByName(name)
    if (!acc) {
      this.noteFail(name)
      // 不区分「用户不存在」与「密码错误」，避免泄露哪些用户名已存在
      return { ok: false, message: '用户名或密码不正确' }
    }

    const p = String(password == null ? '' : password)
    if (!verifyHash(p, acc)) {
      const rec = this.noteFail(name)
      const left = Math.max(0, MAX_FAILS - rec.count)
      return {
        ok: false,
        message:
          left > 0
            ? '用户名或密码不正确（还可尝试 ' + left + ' 次）'
            : '尝试次数过多，已暂时锁定，请稍后再试',
      }
    }

    this.clearFail(name)
    acc.lastLoginAt = Date.now()
    this.persist()
    return { ok: true, user: { id: acc.id, name: acc.name } }
  }

  /**
   * 修改密码。必须验证旧密码 —— 否则任何能碰到界面的人都能改掉密码
   * （这在本地账户下等于把别人的数据一并接管）。
   */
  changePassword(userId, oldPassword, newPassword) {
    const acc = this.accounts.get(String(userId))
    if (!acc) return { ok: false, message: '账户不存在' }
    if (!verifyHash(String(oldPassword == null ? '' : oldPassword), acc)) {
      return { ok: false, message: '原密码不正确' }
    }
    const vp = validatePassword(newPassword, acc.name)
    if (!vp.ok) return vp
    const cred = hashPassword(vp.password)
    acc.salt = cred.salt
    acc.hash = cred.hash
    acc.params = cred.params
    this.persist()
    return { ok: true }
  }

  rename(userId, newName) {
    const acc = this.accounts.get(String(userId))
    if (!acc) return { ok: false, message: '账户不存在' }
    const vn = validateName(newName)
    if (!vn.ok) return vn
    const other = this.findByName(vn.name)
    if (other && other.id !== acc.id) return { ok: false, message: '这个用户名已经存在' }
    acc.name = vn.name
    this.persist()
    return { ok: true, name: acc.name }
  }

  /** 删除账户。必须验证密码，且不允许删掉最后一个账户 */
  remove(userId, password) {
    const acc = this.accounts.get(String(userId))
    if (!acc) return { ok: false, message: '账户不存在' }
    if (this.accounts.size <= 1) {
      return { ok: false, message: '这是最后一个账户，不能删除' }
    }
    if (!verifyHash(String(password == null ? '' : password), acc)) {
      return { ok: false, message: '密码不正确' }
    }
    this.accounts.delete(acc.id)
    this.persist()
    return { ok: true }
  }
}

module.exports = {
  AccountStore,
  validateName,
  validatePassword,
  hashPassword,
  verifyHash,
  limits: { MIN_PASSWORD, MAX_PASSWORD, MIN_NAME, MAX_NAME, MAX_FAILS },
}
