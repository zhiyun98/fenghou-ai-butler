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

/* 🔴 判定逻辑抽在 app/license-gate.cjs（纯函数、可单测）。
   本脚本只负责「读磁盘 + 生成清单 + 按判定结果定退出码」。 */
const gate = require('../app/license-gate.cjs')

const root = path.resolve(__dirname, '..')
const nodeModules = path.join(root, 'node_modules')
/** 随附的非 npm 内容（开源角色库）。见 collectVendorContent 的说明。 */
const VENDOR_DIR = path.join(root, 'vendor', 'agency-agents-zh')

/* 用法：
 *   node scripts/notices.cjs           生成清单（总是退出 0）
 *   node scripts/notices.cjs --check   生成清单 + 合规检查（有阻断项则退出 1）
 *
 * 🔴 为什么默认不拦：这个脚本也被用来**刷新清单文件**，
 *    那时未声明许可证只是待办事项，不该让命令失败。
 *    发布流程显式带 `--check`，那里才必须拦住。
 */
const CHECK_MODE = process.argv.includes('--check')

/**
 * 按 Node 的**真实解析顺序**定位一个包。
 *
 * 🔴 为什么不能只看顶层 `node_modules/<name>`：
 *   npm 在版本冲突时会把副本**嵌套安装**到依赖者下面，例如
 *   `exceljs` 要 `unzipper@^0.10`、别处要 `0.12` 时，会出现
 *   `node_modules/exceljs/node_modules/unzipper`。
 *   只看顶层会漏掉嵌套副本 —— 实测踩到过：去掉 overrides 后
 *   `buffers` 复活在嵌套层，而脚本仍报「221 → 214、检查通过」，
 *   **闸门在最该拦的时候放行了**。漏检比误报危险得多。
 *
 * 解析顺序与 Node 一致：从 fromDir 起逐级向上找 node_modules。
 * @param {string} name 包名（不支持 scope 的斜杠路径拆分，交给 path 处理）
 * @param {string} fromDir 从哪个目录开始找（默认顶层）
 * @returns {string|null} 包目录绝对路径
 */
function resolvePkgDir(name, fromDir) {
  let dir = fromDir || root
  while (true) {
    const candidate = path.join(dir, 'node_modules', name)
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/** 从 package.json 出发，递归收集生产依赖（含传递依赖） */
function collectProductionDeps() {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  /* key 用「包目录相对路径」而不是包名 ——
     同名包可能有多个副本（版本不同），按名去重会漏掉其中一个。
     这同样是为了不放过嵌套副本。 */
  const seen = new Map() // dirKey -> {name, version}
  const queue = Object.keys(pkg.dependencies || []).map((name) => ({ name, fromDir: root }))
  // 顶层直接依赖也走一遍

  while (queue.length > 0) {
    const { name, fromDir } = queue.shift()

    const dir = resolvePkgDir(name, fromDir)
    if (!dir) continue

    const dirKey = path.relative(root, dir).replace(/\\/g, '/')
    if (seen.has(dirKey)) continue

    let meta
    try {
      meta = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    } catch {
      continue
    }
    seen.set(dirKey, { name, version: (meta.version || 'unknown'), dir })

    // 依赖的依赖同样需要署名 —— 从**本包所在目录**继续向上解析，
    // 才能找到它自己那份嵌套副本。
    for (const dep of Object.keys(meta.dependencies || {})) {
      queue.push({ name: dep, fromDir: dir })
    }
    // 可选依赖若已安装，也一并收录（它们同样会被打进产物）
    for (const dep of Object.keys(meta.optionalDependencies || {})) {
      if (resolvePkgDir(dep, dir)) queue.push({ name: dep, fromDir: dir })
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
 *
 * ⚠️ 这张表**不是豁免名单**：`risk` 填 `unknown` 仍然会被闸门拦住，
 *    只有实际核实为可分发许可证（`risk: 'ok'`）才会放行。
 */
const KNOWN_LICENSES = {
  /* ✅ 已解决（2026-09-29）：不在依赖树里了，但记录保留，
     因为「它为什么会进来」这个教训比结论更重要 —— 换个依赖可能又带进来。

     原状：exceljs@4.4.0 → unzipper@0.10.14 → binary@0.3.0 → buffers@0.1.1。
     buffers@0.1.1 包内无 license 字段、无 LICENSE 文件，上游仓库 404，无法查证；
     且**实测在读取 .xlsx 时确实被 require**（写不加载、读加载），会随产物分发。

     处置：package.json 加 `overrides: { "unzipper": "^0.12.5" }` 强升。
     unzipper 0.12.x 的依赖链里已无 binary（因此无 buffers）。
     该升级**刻意越过** exceljs 声明的 `^0.10.11` 范围，因此必须回归验证：
     已实测 xlsx 读 / 写 / 往返均正常，中文单元格值正确，且 buffers 不再被加载；
     冒烟 `extractor_cases` 亦通过。

     ⚠️ 若将来放开这个 override，buffers 会随嵌套副本复活
     （`exceljs/node_modules/unzipper`），本闸门会再次拦住发布。 */
  'buffers@0.1.1': {
    declared: '未声明',
    risk: 'unknown',
    note:
      '包内既无 license 字段也无 LICENSE 文件，README 与源码中亦无版权声明；' +
      '上游仓库 github.com/substack/node-buffers 现已返回 404，无法查证。' +
      '作者 James Halliday 的其他包多为 MIT，但本包无法确认。' +
      '该包经实测在运行期确实被加载（exceljs → unzipper → binary → buffers），会随产物分发。' +
      '【2026-09-29 已通过 overrides 强升 unzipper 到 0.12.x 解决，不再出现在依赖树中；' +
      '若它重新出现，说明 override 被移除或依赖链变化，应重新评估。】',
  },
}

/**
 * 收集**随附的非 npm 内容**的署名信息。
 *
 * 🔴 为什么要单独一段：`vendor/` 下的内容不进 npm 依赖树，
 *    上面那套「遍历 node_modules」的机制**永远看不见它**。
 *    结果是：这一块会成为整个清单里唯一没有署名义务记录的资产 ——
 *    而 MIT 恰恰要求「保留版权声明与许可证原文」。
 *    实测踩到过：接完 262 个外部角色后 `notices:check` 照样绿，
 *    因为它只看得见依赖，看不见随包分发的那 262 个文件。
 *
 * 本函数只做三件事：读 manifest 的四要素、核对 LICENSE 原文在不在、
 * 把来源与许可证原文写成清单里的一节。**缺少任何一样都算阻断项**——
 * 「文件忘了同步」和「许可证丢了」在分发时是同一种违约。
 *
 * @returns {{lines: string[], problems: string[]}}
 */
function collectVendorContent() {
  const problems = []
  /* 目录不存在 = 这个功能没随包发出去（如精简构建），不算问题。 */
  if (!fs.existsSync(VENDOR_DIR)) return { lines: [], problems }

  const lines = []
  const manifestPath = path.join(VENDOR_DIR, 'manifest.json')
  const licensePath = path.join(VENDOR_DIR, 'LICENSE')

  let manifest = null
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch (e) {
    problems.push('vendor 角色库有目录但没有可解析的 manifest.json（' + ((e && e.message) || e) + '）')
  }

  let licenseText = ''
  try {
    licenseText = String(fs.readFileSync(licensePath, 'utf8') || '')
  } catch {
    problems.push('vendor 角色库缺 LICENSE 原文 —— MIT 要求的「保留许可证原文」没做到')
  }

  const m = manifest && typeof manifest === 'object' ? manifest : {}
  const repo = String(m.repo || '')
  const commit = String(m.commit || '')
  const license = String(m.license || '')
  const count = Number(m.count || 0)
  const copyright = Array.isArray(m.licenseCopyright) ? m.licenseCopyright : []
  const fileHashes = m.files && typeof m.files === 'object' ? Object.keys(m.files).length : 0

  for (const [key, value] of [['repo', repo], ['commit', commit], ['license', license]]) {
    if (!value) problems.push('vendor 角色库 manifest.json 缺字段：' + key + '（署名义务要求可溯源）')
  }
  if (count > 0 && fileHashes > 0 && fileHashes !== count) {
    problems.push('vendor 角色库 manifest 里条目数（' + count + '）与文件哈希数（' + fileHashes + '）对不上')
  }
  if (licenseText && license && !new RegExp(license.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(licenseText)) {
    problems.push('vendor 角色库的 LICENSE 原文里找不到声明的许可证「' + license + '」—— 可能放错了文件')
  }

  lines.push('---')
  lines.push('')
  lines.push('## 随附的非 npm 内容')
  lines.push('')
  lines.push('以下内容**不来自 npm 依赖树**，而是随本软件一同分发的开源资料副本。')
  lines.push('它们同样受「保留版权声明与许可证原文」的义务约束，故一并列出。')
  lines.push('')
  lines.push('| 项 | 值 |')
  lines.push('| --- | --- |')
  lines.push('| 内容 | 中文专家角色资料（Markdown 角色卡） |')
  if (repo) lines.push('| 来源仓库 | ' + repo + ' |')
  if (m.homepage) lines.push('| 项目主页 | ' + m.homepage + ' |')
  if (commit) lines.push('| 固定提交 | `' + commit + '` |')
  if (m.date) lines.push('| 提交日期 | ' + m.date + ' |')
  if (license) lines.push('| 许可证 | ' + license + ' |')
  if (copyright.length > 0) lines.push('| 版权 | ' + copyright.join('；') + ' |')
  if (count > 0) lines.push('| 条目数 | ' + count + ' |')
  lines.push('')
  if (fileHashes > 0) {
    lines.push(
      '每个文件的 sha256 记录在 `vendor/agency-agents-zh/manifest.json`，' +
        '可用于核对分发出的内容是否被改动过。',
    )
    lines.push('')
  }
  lines.push('### ' + (repo || 'vendored') + ' 许可证原文')
  lines.push('')
  if (licenseText) {
    lines.push('```')
    lines.push(licenseText.trimEnd())
    lines.push('```')
  } else {
    lines.push('（未找到 LICENSE 原文。）')
  }
  lines.push('')

  return { lines, problems }
}

function main() {
  const deps = collectProductionDeps()
  /* 按「包名 版本」排序展示；同名的多副本（嵌套）都保留，各自署名。 */
  const entries = [...deps.entries()]
    .map(([dirKey, info]) => ({ dirKey, ...info }))
    .sort((a, b) => a.name.localeCompare(b.name) || String(a.version).localeCompare(String(b.version)))

  const rows = []
  const copyleftHits = []
  const missing = []
  const flagged = []
  const gateInput = []

  for (const entry of entries) {
    const name = entry.name
    const dir = entry.dir
    let meta = {}
    try {
      meta = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    } catch {
      /* 读不到就留空 */
    }

    const version = entry.version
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

    /* 喂给闸门的原始事实（不做判断，判断在 license-gate.cjs）。
       ⚠️ 这里传 `license` 而不是 `declaredLicense`：人工核实表的结果
       要进闸门（buffers 的「未声明」就在 override 里），
       而闸门**不能**因为「人工填过」就放行 —— 它仍会识别占位串。 */
    gateInput.push({
      name,
      version,
      declaredLicense: license,
      hasLicenseFile: Boolean(lic),
      override: override ? { declared: override.declared, risk: override.risk, note: override.note } : null,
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

  /* 随附的非 npm 内容（vendored 开源角色库）——
     它与依赖树无关，必须显式拼进来，否则会从署名清单里整块消失。 */
  const vendor = collectVendorContent()
  for (const line of vendor.lines) out.push(line)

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
  if (vendor.lines.length > 0) {
    console.log('[notices] 随附的非 npm 内容：已写入（vendor 角色库）')
  }

  /* ------------- 随附内容的署名闸门 -------------
     它不进依赖树，所以上面的 gate 覆盖不到 —— 这里单独判。
     缺 manifest 四要素、缺 LICENSE 原文，都算阻断项：分发时那是同一种违约。 */
  if (vendor.problems.length > 0) {
    console.warn('[notices] ⚠ 随附的非 npm 内容署名不完整：')
    for (const p of vendor.problems) console.warn('[notices]   - ' + p)
  }

  /* ---------------- 合规闸门 ----------------
     此前这里只 console.warn，**退出码恒为 0** ——
     发布脚本虽然调了它，却拦不住任何东西（检出 buffers 无许可证照样打包）。
     现在判定走 app/license-gate.cjs，并据此决定退出码。 */
  const report = gate.evaluate(gateInput)
  const blocked = report.blocked

  if (report.warnings.length > 0) {
    console.log('[notices] 已豁免 ' + report.warnings.length + ' 个组件（人工确认过）：')
    for (const w of report.warnings) console.log('[notices]   - ' + w.name + '@' + w.version + '：' + w.reason)
  }

  if (blocked.length > 0) {
    console.warn('[notices] ⚠ ' + blocked.length + ' 个组件未通过许可检查：')
    for (const b of blocked) {
      console.warn('[notices]   - ' + b.name + '@' + b.version + ' [' + b.risk + '] ' + b.reason)
    }
    console.warn('[notices] 处理方式：替换该依赖，或在 scripts/notices.cjs 的 KNOWN_LICENSES 里')
    console.warn('[notices] 留下**已核实**的结论（填 risk: "ok" 才算豁免，填 unknown 仍然会被拦）。')
  } else {
    console.log('[notices] ✅ 许可检查通过（' + rows.length + ' 个组件）')
  }

  if (copyleftHits.length > 0) {
    console.warn('[notices] ⚠ 检出传染性许可证，闭源分发前必须人工确认：')
    for (const h of copyleftHits) console.warn('[notices]   - ' + h)
  }
  if (missing.length > 0) {
    console.warn('[notices] ⚠ 以下组件既无 license 字段也无许可证文件：')
    for (const m of missing) console.warn('[notices]   - ' + m)
  }

  if (CHECK_MODE) {
    const code = Math.max(gate.exitCodeFor(report), vendor.problems.length > 0 ? 1 : 0)
    if (code !== 0) {
      console.error('[notices] 许可检查未通过（--check），退出码 ' + code)
    }
    process.exit(code)
  }
}

/* 仅在被直接执行时跑 main()；被 require 时只导出函数，便于单测。
   （require.main === module 是 Node 里判断「直接执行 vs 被引入」的标准做法） */
if (require.main === module) main()

module.exports = { collectProductionDeps, resolvePkgDir, readLicenseText, collectVendorContent, main }
