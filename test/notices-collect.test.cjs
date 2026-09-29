/* ============================================================
 * 依赖收集器 · 单测
 *
 * 🔴 这个文件是为了一个**真实踩到的假绿**建的：
 *   原先收集器只看顶层 `node_modules/<name>`。npm 在版本冲突时会把副本
 *   嵌套装到依赖者下面（`node_modules/exceljs/node_modules/unzipper`），
 *   于是去掉 overrides 后 `buffers` 复活在嵌套层，脚本却报「检查通过」——
 *   **闸门在最该拦的时候放行了**。
 *
 *   这里用临时目录构造嵌套结构，验证解析确实按 Node 的顺序走。
 * ============================================================ */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const notices = require('../scripts/notices.cjs')

/** 造一个临时目录树：entries = { '相对路径': {name, version, dependencies} } */
function makeTree(entries) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notices-test-'))
  for (const [rel, meta] of Object.entries(entries)) {
    const dir = path.join(root, rel)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(meta, null, 2), 'utf8')
  }
  return root
}

test('resolvePkgDir：顶层能找到', () => {
  const root = makeTree({ 'node_modules/a/package.json': { name: 'a', version: '1.0.0' } })
  const hit = notices.resolvePkgDir('a', root)
  assert.ok(hit, '应找到顶层 a')
  assert.equal(path.relative(root, hit).replace(/\\/g, '/'), 'node_modules/a')
})

test('🔴 resolvePkgDir：顶层没有时，向上逐级找到嵌套副本', () => {
  /* 模拟 npm 的嵌套安装：
     root/node_modules/x/node_modules/deep 存在，但顶层没有 deep。 */
  const root = makeTree({
    'node_modules/x/package.json': { name: 'x', version: '1.0.0' },
    'node_modules/x/node_modules/deep/package.json': { name: 'deep', version: '2.0.0' },
  })
  const fromX = path.join(root, 'node_modules', 'x')
  const hit = notices.resolvePkgDir('deep', fromX)
  assert.ok(hit, '嵌套副本必须能被找到 —— 否则闸门会漏检')
  assert.equal(
    path.relative(root, hit).replace(/\\/g, '/'),
    'node_modules/x/node_modules/deep',
  )
})

test('resolvePkgDir：找不到时返回 null（不抛错）', () => {
  const root = makeTree({ 'node_modules/a/package.json': { name: 'a', version: '1.0.0' } })
  assert.equal(notices.resolvePkgDir('不存在的东西', root), null)
  assert.doesNotThrow(() => notices.resolvePkgDir('x', root))
})

test('🔴 collectProductionDeps 在当前仓库能看见嵌套副本', () => {
  /* 这是防回归的关键断言：如果收集器退回「只看顶层」，
     node_modules 里实际存在的嵌套包数量会骤降。
     真实仓库里 exceljs、electron 等都有嵌套依赖，数量必然 > 0。 */
  const deps = notices.collectProductionDeps()
  const keys = [...deps.keys()]
  assert.ok(keys.length > 0, '应收集到依赖')

  // 顶层：node_modules/<name>
  const topLevel = keys.filter((k) => k.split('/').length === 2)
  assert.ok(topLevel.length > 0, '应有顶层依赖')

  // 嵌套：node_modules/<a>/node_modules/<b>（这正是原先漏掉的那类）
  const nested = keys.filter((k) => k.includes('/node_modules/') && k.split('/').length >= 4)
  assert.ok(
    nested.length > 0,
    '🔴 一个嵌套副本都没收集到 —— 收集器很可能退回成「只看顶层」了（这正是曾经漏检 buffers 的原因）',
  )
})

test('collectProductionDeps：每个条目都带 name/version/dir', () => {
  const deps = notices.collectProductionDeps()
  for (const [key, info] of deps) {
    assert.equal(typeof info.name, 'string', key + ' 缺 name')
    assert.ok(info.name, key + ' 的 name 为空')
    assert.equal(typeof info.version, 'string', key + ' 缺 version')
    assert.ok(path.isAbsolute(info.dir), key + ' 的 dir 不是绝对路径')
  }
})
