/* ============================================================
 * 生成 THIRD-PARTY-NOTICES.md
 *
 * 为什么必须做：本项目使用了 MIT / Apache-2.0 / BSD 等许可证的第三方库，
 * 这些许可证的共同要求是「保留版权声明与许可证原文」。分发软件时
 * 不履行这条义务即构成违约（国内已有生效判例）。
 *
 * 实现要点：
 *   1. 只统计**生产依赖**（devDependencies 不进产物，无需署名）
 *   2. 递归收集传递依赖 —— 它们和直接依赖承担同样的署名义务
 *   3. 优先读取包内自带 LICENSE 文件原文；读不到则回退到 license 字段并明确标注
 *   4. 对 GPL / AGPL / SSPL 等传染性许可证给出告警 —— 这类许可证若出现在
 *      生产依赖里，意味着闭源分发有法律风险，必须人工确认
 *
 * 用法：node scripts/notices.cjs
 * ============================================================ */

const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const nodeModules = path.join(root, 'node_modules')

/** 从 package.json 出发，递归收集生产依赖（含传递依赖） */
function collectProductionDeps() {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const seen = new Map() // name -> version
  const queue = Object.keys(pkg.dependencies || {})

  while (queue.length > 0) {
    const name = queue.shift()
    if (seen.has(name)) continue

    const dir = path.join(nodeModules, name)
    const pj = path.join(dir, 'package.json')
    if (!fs.existsSync(pj)) continue

    let meta
    try {
      meta = JSON.parse(fs.readFileSync(pj, 'utf8'))
    } catch {
      continue
    }
    seen.set(name, meta.version || 'unknown')

    // 依赖的依赖同样需要署名
    for (const dep of Object.keys(meta.dependencies || {})) {
      if (!seen.has(dep)) queue.push(dep)
    }
    // 可选依赖若已安装，也一并收录（它们同样会被打进产物）
    for (const dep of Object.keys(meta.optionalDependencies || {})) {
      if (!seen.has(dep) && fs.existsSync(path.join(nodeModules, dep))) queue.push(dep)
    }
  }

  return seen
}

/** 找出该包自带的许可证原文 */
function readLicenseText(dir) {
  const candidates = [
    'LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'LICENCE.md',
    'LICENSE-MIT', 'LICENSE-APACHE', 'COPYING', 'COPYING.md', 'NOTICE',
  ]
  for (const f of candidates) {
    const p = path.join(dir, f)
    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
      const txt = fs.readFileSync(p, 'utf8').trim()
      if (txt) return { file: f, text: txt }
    }
  }
  return null
}

/** 传染性许可证 —— 出现就必须人工确认，不能默认放行 */
const COPYLEFT = /^(A?GPL|LGPL|SSPL|OSL|CPL|EPL|MPL|CDDL)/i

/**
 * 人工核实结果覆盖表。
 *
 * 有些包自身不带任何许可证声明（既无 license 字段也无 LICENSE 文件），
 * 脚本无法自动判断。这里记录**人工核实过的结论**，避免每次重新生成时丢失，
 * 也避免有人误以为"脚本没报就等于没问题"。
 *
 * 新增条目前请先实际核实（读包内文件、查上游仓库、查发行版打包记录），
 * 并在 note 里写清依据 —— 不要凭印象填写。
 */
const KNOWN_LICENSES = {
  'buffers@0.1.1': {
    declared: '未声明',
    risk: 'unknown',
    note:
      '包内既无 license 字段也无 LICENSE 文件，README 与源码中亦无版权声明；' +
      '上游仓库 github.com/substack/node-buffers 现已返回 404，无法查证。' +
      '作者 James Halliday 的其他包多为 MIT，但本包无法确认。' +
      '该包经实测在运行期确实被加载（exceljs → unzipper → binary → buffers），会随产物分发。' +
      '发布前应人工评估，或改用不依赖 unzipper 的替代方案。',
  },
}

function main() {
  const deps = collectProductionDeps()
  const names = [...deps.keys()].sort((a, b) => a.localeCompare(b))

  const rows = []
  const copyleftHits = []
  const missing = []
  const flagged = []

  for (const name of names) {
    const dir = path.join(nodeModules, name)
    let meta = {}
    try {
      meta = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    } catch {
      /* 读不到就留空 */
    }

    const version = deps.get(name)
    const declaredLicense = meta.license || (meta.licenses && meta.licenses[0] && meta.licenses[0].type) || ''
    const homepage = meta.homepage || (meta.repository && meta.repository.url) || ''
    const lic = readLicenseText(dir)

    // 人工核实结果优先于自动判断 —— 自动判断拿不到结果时才求助这张表
    const override = KNOWN_LICENSES[name + '@' + version]
    const license = override ? override.declared : declaredLicense

    if (!license && !lic && !override) missing.push(name)
    if (override && override.risk === 'unknown') {
      flagged.push({ name, version, note: override.note })
    }
    const plain = String(declaredLicense).replace(/[()]/g, '')
    if (plain && COPYLEFT.test(plain)) {
      copyleftHits.push(name + ' (' + declaredLicense + ')')
    }

    rows.push({
      name,
      version,
      license: license || '(未在 package.json 中声明)',
      homepage,
      lic: override ? null : lic,
      override: override || null,
    })
  }

  const out = []
  out.push('# 第三方开源组件许可声明')
  out.push('')
  out.push('本软件（风候 / FengHou）包含以下第三方开源组件。')
  out.push('各组件版权归其各自作者所有，并按其许可证条款授权使用。')
  out.push('')
  out.push('生成方式：`node scripts/notices.cjs`（请勿手工编辑，改动依赖后重新生成）')
  out.push('')
  out.push('---')
  out.push('')
  out.push('## 组件清单')
  out.push('')
  out.push('| 组件 | 版本 | 许可证 |')
  out.push('| --- | --- | --- |')
  for (const r of rows) {
    out.push('| ' + r.name + ' | ' + r.version + ' | ' + r.license + ' |')
  }
  out.push('')
  out.push('共 ' + rows.length + ' 个组件。')
  out.push('')

  if (flagged.length > 0) {
    out.push('---')
    out.push('')
    out.push('## 需要注意的组件')
    out.push('')
    out.push('以下组件的许可证状况**未经自动确认**，已在人工核实后记录在此。')
    out.push('若计划闭源分发，建议评估后再发布。')
    out.push('')
    for (const f of flagged) {
      out.push('### ' + f.name + ' ' + f.version)
      out.push('')
      out.push(f.note)
      out.push('')
    }
  }

  out.push('---')
  out.push('')
  out.push('## 许可证原文')
  out.push('')

  for (const r of rows) {
    out.push('### ' + r.name + ' ' + r.version)
    out.push('')
    if (r.homepage) {
      out.push('- 项目主页：' + r.homepage)
    }
    out.push('- 许可证：' + r.license)
    out.push('')
    if (r.lic) {
      out.push('```')
      out.push(r.lic.text)
      out.push('```')
    } else if (r.override) {
      out.push('（本包未随附许可证文件，亦未在 package.json 中声明。详见上方「需要注意的组件」。）')
    } else {
      out.push('（本包未随附许可证文件，以上方许可证字段声明为准。）')
    }
    out.push('')
  }

  const target = path.join(root, 'THIRD-PARTY-NOTICES.md')
  fs.writeFileSync(target, out.join('\n'), 'utf8')

  console.log('[notices] 已生成 ' + target)
  console.log('[notices] 组件总数：' + rows.length)
  if (copyleftHits.length > 0) {
    console.warn('[notices] ⚠ 检出传染性许可证，闭源分发前必须人工确认：')
    for (const h of copyleftHits) console.warn('[notices]   - ' + h)
  } else {
    console.log('[notices] 未检出来自生产依赖的传染性许可证')
  }
  if (missing.length > 0) {
    console.warn('[notices] ⚠ 以下组件既无 license 字段也无许可证文件，需人工确认：')
    for (const m of missing) console.warn('[notices]   - ' + m)
  }
}

main()
