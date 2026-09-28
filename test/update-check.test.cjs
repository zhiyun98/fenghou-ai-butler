/* ============================================================
 * 更新检查单测
 *
 * 重点钉住三条「看起来没问题、其实会骗人」的路径：
 *   1) 版本号读不懂时**绝不能**说「已是最新」
 *   2) 网络失败时**绝不能**说「已是最新」
 *   3) 发布清单里的 url 只放行 http/https
 * ============================================================ */

'use strict'

const test = require('node:test')
const assert = require('node:assert')

const {
  checkForUpdate,
  evaluate,
  compareVersion,
  parseVersion,
  normalizeVersion,
  normalizeManifest,
  shouldCheck,
  limits,
} = require('../app/update-check.cjs')

/* ---------------- 版本号解析 ---------------- */

test('版本号：剥掉前缀 v、去掉空白', () => {
  assert.equal(normalizeVersion(' v1.2.3 '), '1.2.3')
  assert.equal(normalizeVersion(null), '')
  assert.equal(normalizeVersion(undefined), '')
})

test('版本号：多段数字能解析，预发布后缀记作 -1', () => {
  assert.deepEqual(parseVersion('1.2.3'), [1, 2, 3, 0])
  assert.deepEqual(parseVersion('1.2.3-alpha'), [1, 2, 3, -1])
  assert.deepEqual(parseVersion('0.3.0-alpha'), [0, 3, 0, -1])
  assert.deepEqual(parseVersion('10.0'), [10, 0, 0])
})

test('版本号：认不出的返回 null，而不是当成 0', () => {
  assert.equal(parseVersion(''), null)
  assert.equal(parseVersion('latest'), null)
  assert.equal(parseVersion('1.x.3'), null)
})

test('比较：位数不同时按 0 补齐，1.10 > 1.9 不被字典序误导', () => {
  assert.equal(compareVersion('1.2.3', '1.2.3'), 0)
  assert.equal(compareVersion('1.10.0', '1.9.0'), 1)
  assert.equal(compareVersion('1.2', '1.2.0'), 0)
  assert.equal(compareVersion('2.0.0', '1.99.99'), 1)
})

test('比较：预发布排在同号正式版之前', () => {
  assert.equal(compareVersion('1.2.3-alpha', '1.2.3'), -1)
  assert.equal(compareVersion('1.2.3', '1.2.3-alpha'), 1)
})

test('🔴 比较：任一侧认不出必须返回 null（与「相等」严格区分）', () => {
  assert.equal(compareVersion('garbage', '1.0.0'), null)
  assert.equal(compareVersion('1.0.0', 'latest'), null)
  assert.equal(compareVersion('', '1.0.0'), null)
})

/* ---------------- 发布清单整理 ---------------- */

test('清单：只挑认识的字段，未知字段不进结果', () => {
  const m = normalizeManifest({
    version: 'v0.4.0',
    notes: '修了些东西',
    url: 'https://example.com/a.exe',
    publishedAt: '2026-09-30',
    evil: 'inject',
  })
  assert.equal(m.version, '0.4.0')
  assert.equal(m.notes, '修了些东西')
  assert.equal(m.url, 'https://example.com/a.exe')
  assert.equal('evil' in m, false)
})

test('🔴 清单：url 只放行 http/https，file: 与 javascript: 一律丢掉', () => {
  assert.equal(normalizeManifest({ url: 'file:///C:/evil.exe' }).url, '')
  assert.equal(normalizeManifest({ url: 'javascript:alert(1)' }).url, '')
  assert.equal(normalizeManifest({ url: 'ftp://example.com/a.exe' }).url, '')
  assert.equal(normalizeManifest({ url: '根本不是地址' }).url, '')
  assert.equal(normalizeManifest({ url: 'http://example.com/a.exe' }).url, 'http://example.com/a.exe')
})

test('清单：坏输入兜底成空结构，不抛错', () => {
  for (const bad of [null, undefined, 'string', 42, []]) {
    const m = normalizeManifest(bad)
    assert.equal(m.version, '')
    assert.equal(m.url, '')
    assert.equal(m.mandatory, false)
  }
})

/* ---------------- 判定（最关键的几条） ---------------- */

test('判定：远端更高 → available，理由里带上两个版本号', () => {
  const r = evaluate('0.3.0', { version: '0.4.0' })
  assert.equal(r.status, 'available')
  assert.equal(r.available, true)
  assert.match(r.reason, /0\.4\.0/)
  assert.match(r.reason, /0\.3\.0/)
})

test('判定：同版本 → latest', () => {
  const r = evaluate('0.3.0', { version: '0.3.0' })
  assert.equal(r.status, 'latest')
  assert.equal(r.available, false)
})

test('判定：预发布版本号的比较与提示', () => {
  /* 同号同后缀 → 无差别 */
  const r = evaluate('0.3.0-alpha', { version: '0.3.0-alpha' })
  assert.equal(r.status, 'latest')
  assert.equal(r.available, false)

  /* 后缀名不同（alpha ≠ beta）—— 语义化版本里这类比较是**未定义**的，
     不能靠字符串大小猜。此时必须落 unknown，如实说「比不了」。 */
  const r2 = evaluate('0.3.0-alpha', { version: '0.3.0-beta' })
  assert.equal(r2.status, 'unknown')
  assert.equal(r2.available, false)
  assert.doesNotMatch(r2.reason, /已是最新/)
})

test('判定：本地正式版 → 远端预发布（更高号）仍提示升级', () => {
  const r = evaluate('0.3.0', { version: '0.4.0-alpha' })
  assert.equal(r.status, 'available')
  assert.equal(r.available, true)
})

test('判定：远端更低 → latest（绝不提示降级）', () => {
  const r = evaluate('0.5.0', { version: '0.4.0' })
  assert.equal(r.status, 'latest')
  assert.equal(r.available, false)
})

test('🔴 判定：远端版本号读不懂 → unknown，绝不说「已是最新」', () => {
  const r = evaluate('0.3.0', { version: 'latest' })
  assert.equal(r.status, 'unknown')
  assert.equal(r.available, false)
  assert.doesNotMatch(r.reason, /已是最新/)
})

test('🔴 判定：清单里没有版本号 → unknown，绝不说「已是最新」', () => {
  const r = evaluate('0.3.0', {})
  assert.equal(r.status, 'unknown')
  assert.doesNotMatch(r.reason, /已是最新/)
})

test('🔴 判定：本机版本号认不出 → unknown，绝不说「已是最新」', () => {
  const r = evaluate('未知版本', { version: '0.4.0' })
  assert.equal(r.status, 'unknown')
  assert.equal(r.available, false)
  assert.doesNotMatch(r.reason, /已是最新/)
})

/* ---------------- checkForUpdate 整体 ---------------- */

test('检查：没配地址 → skipped，且不发起任何请求', async () => {
  let called = 0
  const r = await checkForUpdate({
    currentVersion: '0.3.0',
    feedUrl: '',
    fetchText: async () => { called++; return '{}' },
  })
  assert.equal(called, 0)
  assert.equal(r.status, 'skipped')
  assert.equal(r.ok, false)
})

test('检查：离线校验不联网', async () => {
  let called = 0
  const r = await checkForUpdate({
    currentVersion: '0.3.0',
    feedUrl: 'https://example.com/update.json',
    allowNetwork: false,
    fetchText: async () => { called++; return '{}' },
  })
  assert.equal(called, 0)
  assert.equal(r.status, 'skipped')
})

test('检查：正常拉到新版本', async () => {
  const r = await checkForUpdate({
    currentVersion: '0.3.0',
    feedUrl: 'https://example.com/update.json',
    fetchText: async () => JSON.stringify({ version: '0.4.0', url: 'https://example.com/a.exe' }),
  })
  assert.equal(r.ok, true)
  assert.equal(r.available, true)
  assert.equal(r.status, 'available')
  assert.equal(r.current, '0.3.0')
  assert.equal(r.latest.version, '0.4.0')
})

test('🔴 检查：网络失败 → error，且绝不说「已是最新」', async () => {
  const r = await checkForUpdate({
    currentVersion: '0.3.0',
    feedUrl: 'https://example.com/update.json',
    fetchText: async () => { throw new Error('ENOTFOUND') },
  })
  assert.equal(r.status, 'error')
  assert.equal(r.ok, false)
  assert.equal(r.available, false)
  assert.doesNotMatch(r.reason, /已是最新/)
  assert.match(r.reason, /ENOTFOUND/)
})

test('检查：返回的不是 JSON → error，不抛错', async () => {
  const r = await checkForUpdate({
    currentVersion: '0.3.0',
    feedUrl: 'https://example.com/update.json',
    fetchText: async () => '<html>404</html>',
  })
  assert.equal(r.status, 'error')
  assert.match(r.reason, /JSON/)
})

test('🔴 检查：任何情况下都返回结构完整的对象，不返回 null、不抛错', async () => {
  const cases = [
    { feedUrl: '' },
    { feedUrl: 'https://x/y', fetchText: async () => { throw new Error('boom') } },
    { feedUrl: 'https://x/y', fetchText: async () => 'not json' },
    { feedUrl: 'https://x/y', fetchText: async () => 'null' },
    { feedUrl: 'https://x/y', fetchText: async () => '[]' },
  ]
  for (const c of cases) {
    const r = await checkForUpdate(Object.assign({ currentVersion: '0.3.0' }, c))
    assert.ok(r && typeof r === 'object', '必须返回对象')
    assert.equal(typeof r.status, 'string')
    assert.equal(typeof r.reason, 'string')
    assert.equal(typeof r.available, 'boolean')
    assert.equal(typeof r.checkedAt, 'number')
  }
})

test('检查：地址里内嵌的账号密码不写进结果', async () => {
  const r = await checkForUpdate({
    currentVersion: '0.3.0',
    feedUrl: 'https://user:secret@example.com/update.json',
    fetchText: async () => JSON.stringify({ version: '0.3.0' }),
  })
  assert.equal(r.feedUrl.includes('secret'), false)
  assert.equal(r.feedUrl.includes('user'), false)
})

/* ---------------- 节流 ---------------- */

test('节流：从未查过 → 该查', () => {
  assert.equal(shouldCheck(0, Date.now()), true)
  assert.equal(shouldCheck(null, Date.now()), true)
  assert.equal(shouldCheck(undefined, Date.now()), true)
})

test('节流：记录非法 → 该查（宁可多查一次，也别永远不查）', () => {
  assert.equal(shouldCheck('garbage', Date.now()), true)
  assert.equal(shouldCheck(-1, Date.now()), true)
})

test('节流：不足 24h → 不查；超过 → 查', () => {
  const now = 1_800_000_000_000
  assert.equal(shouldCheck(now - 1000, now), false)
  assert.equal(shouldCheck(now - limits.CHECK_INTERVAL_MS + 1, now), false)
  assert.equal(shouldCheck(now - limits.CHECK_INTERVAL_MS, now), true)
  assert.equal(shouldCheck(now - limits.CHECK_INTERVAL_MS * 3, now), true)
})

test('🔴 节流：时间戳在未来（用户改过系统时钟）→ 不查', () => {
  const now = 1_800_000_000_000
  assert.equal(shouldCheck(now + 86_400_000, now), false)
})
