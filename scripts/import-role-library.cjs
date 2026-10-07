/* ============================================================
 * 导入 / 同步外部角色库（agency-agents-zh）
 *
 * 为什么要有这个脚本，而不是「手工把文件拷进来」：
 *   1. **可复跑**。上游更新时重跑一次即可，不用回忆当初拷了哪些、改了什么。
 *   2. **有闸门**。每个文件进来前先过 `scanContent()`（app/role-library.cjs），
 *      命中注入话术 / 越权指令 / 本项目红线 ⇒ **整个导入失败**，一个都不写。
 *      这拦住的是「上游某天被人提了个带钩子的 PR」这种情况。
 *   3. **留证据**。manifest.json 记下仓库 + 提交 + 每个文件的 sha256，
 *      署名义务（MIT：保留版权声明）与「这份内容到底哪来的」都有着落。
 *
 * 用法：
 *   node scripts/import-role-library.cjs                 下载最新 main 并写入 vendor/
 *   node scripts/import-role-library.cjs --from <目录>   用本地已解包的目录（离线/演练）
 *   node scripts/import-role-library.cjs --check         只校验 vendor/ 与 manifest 一致（不联网）
 *
 * ⚠️ 本脚本**不引任何第三方依赖**（tar 解析自己写），
 *    因为一个只在维护时才跑的脚本不值得多背一份许可证义务。
 * ============================================================ */

'use strict'

const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const crypto = require('node:crypto')

const ROOT = path.resolve(__dirname, '..')
const LIB = require(path.join(ROOT, 'app', 'role-library.cjs'))

const VENDOR_DIR = path.join(ROOT, 'vendor', 'agency-agents-zh')
const MANIFEST = path.join(VENDOR_DIR, 'manifest.json')

const UPSTREAM = {
  repo: 'jnMetaCode/agency-agents-zh',
  homepage: 'https://github.com/jnMetaCode/agency-agents-zh',
  license: 'MIT',
  licenseCopyright: [
    'Copyright (c) 2025 Michael Sitarzewski (original English version)',
    'Copyright (c) 2026 jnMetaCode (Chinese translation and localization)',
  ],
  tarball: 'https://codeload.github.com/jnMetaCode/agency-agents-zh/tar.gz/refs/heads/main',
  api: 'https://api.github.com/repos/jnMetaCode/agency-agents-zh/commits/main',
}

/* ---------------- 最小 tar 解析（POSIX ustar + GNU 长名 + pax 头） ----------------
 * 只解出「普通文件」，够用即可；不处理硬链接 / 稀疏文件 / 设备节点。
 * 🔴 每个块都校验 checksum —— 格式一漂移就立刻报错，
 *    而不是安静地把乱码当内容写进仓库。
 * ------------------------------------------------------------------ */

function parseOct(buf) {
  const s = buf.toString('ascii').replace(/\0.*$/, '').replace(/\s+/g, '')
  if (!s) return 0
  const n = parseInt(s, 8)
  return Number.isFinite(n) ? n : 0
}

function headerChecksumOk(block) {
  const stored = parseOct(block.subarray(148, 156))
  let sum = 0
  for (let i = 0; i < 512; i += 1) {
    sum += i >= 148 && i < 156 ? 0x20 : block[i]
  }
  return sum === stored
}

function readCString(buf) {
  const end = buf.indexOf(0)
  return buf.subarray(0, end === -1 ? buf.length : end).toString('utf8')
}

/**
 * @param {Buffer} gzBuf
 * @returns {Map<string, Buffer>} 相对路径 -> 内容
 */
function untarGz(gzBuf) {
  const raw = zlib.gunzipSync(gzBuf)
  const out = new Map()
  let off = 0
  let longName = null
  let paxPath = null
  let count = 0

  while (off + 512 <= raw.length) {
    const block = raw.subarray(off, off + 512)
    if (block.every((b) => b === 0)) break
    if (!headerChecksumOk(block)) {
      throw new Error(`tar 头校验失败（偏移 ${off}），归档格式与预期不符`)
    }

    const nameField = readCString(block.subarray(0, 100))
    const prefixField = readCString(block.subarray(345, 500))
    const type = String.fromCharCode(block[156] || 0x30)
    const size = parseOct(block.subarray(124, 136))
    const dataStart = off + 512
    const data = raw.subarray(dataStart, dataStart + size)
    const padded = Math.ceil(size / 512) * 512

    if (type === 'L') {
      longName = readCString(data).replace(/\0+$/, '')
    } else if (type === 'x' || type === 'g') {
      const rec = data.toString('utf8')
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(rec)
      paxPath = m ? m[1] : null
    } else if (type === '0' || type === '\0' || type === '') {
      const full = paxPath || longName || (prefixField ? prefixField + '/' + nameField : nameField)
      out.set(full, Buffer.from(data))
      longName = null
      paxPath = null
      count += 1
    } else {
      // 目录 / 其他类型：跳过，但清掉挂起的名字
      longName = null
      paxPath = null
    }

    off = dataStart + padded
  }

  if (count === 0) throw new Error('tar 归档里没有解出任何文件')
  return out
}

/* ---------------- 收集要收录的角色文件 ---------------- */

/**
 * 收录规则**照抄上游 `scripts/lint-agents.sh`**：
 * 21 个角色目录的一级 `.md`，减去它自己排除的 3 个非角色文件。
 * 🔴 子目录不收 —— 上游自己也不 lint 它们（引擎专精角色、战略手册），
 *    跟着它的口径走，同步时才不用重新吵「哪个算角色」。
 */
function collect(files) {
  const picked = []
  for (const [full, buf] of files) {
    // 归档里是 `agency-agents-zh-main/<分类>/<文件>.md`，
    // 而 --from 指向的本地目录已经是 `<分类>/<文件>.md`。
    // 判据：首段不是角色目录就当作「顶层目录」剥掉，两种输入都能吃。
    const head = full.split('/')
    const rel = head.length > 1 && !LIB.AGENT_DIRS.includes(head[0]) ? head.slice(1).join('/') : full
    const parts = rel.split('/')
    if (parts.length !== 2) continue
    if (!LIB.AGENT_DIRS.includes(parts[0])) continue
    if (!rel.endsWith('.md')) continue
    if (LIB.UPSTREAM_EXCLUDES.has(rel)) continue
    picked.push({ rel, buf })
  }
  picked.sort((a, b) => a.rel.localeCompare(b.rel))
  return picked
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

/* ---------------- 闸门：内容安检 ---------------- */

function gate(picked) {
  const failures = []
  for (const f of picked) {
    const text = f.buf.toString('utf8')
    // ① 必须有 frontmatter 与 name —— 没有 name 的条目界面上是个空白卡片
    const { fields } = LIB.parseFrontmatter(text)
    if (!fields.name) {
      failures.push({ rel: f.rel, rule: 'frontmatter', detail: '缺少 name 字段' })
    }
    // ② 内容安检（注入话术 / 越权指令 / 本项目红线）
    const scan = LIB.scanContent(text)
    for (const hit of scan.hits) {
      failures.push({ rel: f.rel, rule: hit.id, detail: `${hit.label} :: ${hit.sample}` })
    }
  }
  return failures
}

/* ---------------- 写入 ---------------- */

function writeVendor(picked, meta) {
  // 先清掉旧的 md（保留 LICENSE / UPSTREAM.md / manifest.json 会被覆盖，无所谓）
  for (const dir of LIB.AGENT_DIRS) {
    const abs = path.join(VENDOR_DIR, dir)
    if (!fs.existsSync(abs)) continue
    for (const name of fs.readdirSync(abs)) {
      if (name.endsWith('.md')) fs.rmSync(path.join(abs, name))
    }
  }

  const manifestFiles = {}
  for (const f of picked) {
    const abs = path.join(VENDOR_DIR, f.rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, f.buf)
    manifestFiles[f.rel] = sha256(f.buf)
  }

  const manifest = {
    repo: UPSTREAM.repo,
    homepage: UPSTREAM.homepage,
    commit: meta.commit,
    date: meta.date,
    syncedAt: new Date().toISOString(),
    license: UPSTREAM.license,
    licenseCopyright: UPSTREAM.licenseCopyright,
    // 收录口径：与上游 scripts/lint-agents.sh 一致
    agentDirs: LIB.AGENT_DIRS,
    excludes: [...LIB.UPSTREAM_EXCLUDES],
    count: picked.length,
    files: manifestFiles,
  }
  fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  return manifest
}

function writeUpstreamDoc(manifest) {
  const lines = [
    '# 上游来源与同步说明',
    '',
    '本目录下的角色资料**不是本项目的原创内容**，是开源项目的中文角色库的逐字副本。',
    '',
    '| 项 | 值 |',
    '| --- | --- |',
    `| 上游仓库 | [${UPSTREAM.repo}](${UPSTREAM.homepage}) |`,
    `| 固定提交 | \`${manifest.commit}\` |`,
    `| 提交日期 | ${manifest.date} |`,
    `| 同步时间 | ${manifest.syncedAt} |`,
    `| 许可证 | ${UPSTREAM.license} |`,
    `| 版权 | ${UPSTREAM.licenseCopyright.join('；')} |`,
    `| 收录条目 | ${manifest.count} |`,
    '',
    '## 许可证义务',
    '',
    'MIT 许可证要求分发时**保留版权声明与许可证原文**。因此：',
    '',
    `- 上游 LICENSE 原文逐字保存在本目录的 \`LICENSE\`；`,
    '- `manifest.json` 记录每个文件的 sha256，可核对「内容有没有被改过」；',
    '- 应用内「角色库」页面展示来源与许可证，`THIRD-PARTY-NOTICES.md` 亦列明。',
    '',
    '## 收录口径',
    '',
    '**照抄上游 `scripts/lint-agents.sh` 的判定**，不另立一套：',
    '',
    '- 收录以下目录**一级**的 `.md`：',
    '',
    '  ' + LIB.AGENT_DIRS.map((d) => '`' + d + '`').join('、'),
    '',
    '- 排除上游自己排除的非角色文件：',
    '',
    '  ' + [...LIB.UPSTREAM_EXCLUDES].map((f) => '`' + f + '`').join('、'),
    '',
    '- **不收录子目录**（如 `game-development/unity/`、`strategy/playbooks/`）：',
    '  上游自己的 lint 也跳过它们，跟着它的口径走，同步时不必重新争「哪个算角色」。',
    '',
    '## 我们做的改动',
    '',
    '1. **剥掉 frontmatter 的 `tools` / `services` 字段。**',
    '   上游有 5 个角色文件带这两个键，值是写给 Claude Code 那类编辑器看的',
    '   （如 `tools: WebFetch, WebSearch, Read, Write, Edit`），**不是**本平台的工具名。',
    '   `app/role-library.cjs` 在解析阶段就丢弃它们，且对外产出的 `tools` 恒为空数组。',
    '   原因：外部角色一旦能带出工具声明，「选个角色」就可能变成「悄悄拿到能力」，',
    '   绕过本项目的两道门（工具授权 → 一次性审批）。',
    '2. **正文原样保留**，包括其中的命令示例与第三方服务链接 ——',
    '   那是原文的举例，我们不执行、也不提供执行入口；界面上明确标注为「外部资料」。',
    '',
    '## 怎么重新同步',
    '',
    '```bash',
    'node scripts/import-role-library.cjs           # 拉最新 main 并重写本目录',
    'node scripts/import-role-library.cjs --check   # 只校验本地与 manifest 是否一致（不联网）',
    '```',
    '',
    '导入脚本会在写入前跑一次内容安检（`app/role-library.cjs` 的 `scanContent`），',
    '命中注入话术 / 越权指令 / 本项目红线则**整个导入失败，一个文件都不写**。',
    '单测 `test/role-library.test.cjs` 亦会对已入库的全部条目再扫一遍。',
    '',
  ]
  fs.writeFileSync(path.join(VENDOR_DIR, 'UPSTREAM.md'), lines.join('\n'), 'utf8')
}

/* ---------------- --check：只校验，不联网 ---------------- */

function check() {
  if (!fs.existsSync(MANIFEST)) {
    console.error('[角色库] ✗ 找不到 manifest.json，先跑一次导入')
    return 1
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'))
  const problems = []
  let n = 0
  for (const [rel, want] of Object.entries(manifest.files || {})) {
    const abs = path.join(VENDOR_DIR, rel)
    if (!fs.existsSync(abs)) {
      problems.push(`缺失：${rel}`)
      continue
    }
    const got = sha256(fs.readFileSync(abs))
    if (got !== want) problems.push(`内容与 manifest 不符：${rel}`)
    n += 1
  }
  if (n !== manifest.count) problems.push(`条目数不符：manifest 记 ${manifest.count}，实际校验 ${n}`)

  // 反向：磁盘上有没有 manifest 不认识的多余文件
  for (const dir of LIB.AGENT_DIRS) {
    const abs = path.join(VENDOR_DIR, dir)
    if (!fs.existsSync(abs)) continue
    for (const name of fs.readdirSync(abs)) {
      if (!name.endsWith('.md')) continue
      if (!manifest.files[dir + '/' + name]) problems.push(`多余文件：${dir}/${name}`)
    }
  }

  if (problems.length > 0) {
    console.error(`[角色库] ✗ ${problems.length} 处不一致：`)
    for (const p of problems.slice(0, 20)) console.error('  - ' + p)
    return 1
  }
  console.log(`[角色库] ✅ 本地与 manifest 一致（${n} 个文件，上游 ${manifest.commit.slice(0, 7)}）`)
  return 0
}

/* ---------------- 主流程 ---------------- */

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'fenghou-role-library-sync' } })
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`)
  return res.json()
}

async function fetchBuffer(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'fenghou-role-library-sync' } })
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

async function main() {
  const args = process.argv.slice(2)
  const fromAt = args.indexOf('--from')

  if (args.includes('--check')) {
    process.exit(check())
  }

  let files
  let meta = { commit: '(local)', date: '' }

  if (fromAt !== -1) {
    // 离线 / 演练：直接读一个已解包的目录
    const src = path.resolve(args[fromAt + 1] || '')
    if (!fs.existsSync(src)) {
      console.error(`[角色库] ✗ 目录不存在：${src}`)
      process.exit(1)
    }
    files = new Map()
    const walk = (dir, rel) => {
      for (const name of fs.readdirSync(dir)) {
        const abs = path.join(dir, name)
        const r = rel ? rel + '/' + name : name
        if (fs.statSync(abs).isDirectory()) walk(abs, r)
        else files.set(r, fs.readFileSync(abs))
      }
    }
    walk(src, '')
    console.log(`[角色库] 从本地目录读取：${src}（${files.size} 个文件）`)
  } else {
    console.log('[角色库] 查询上游最新提交…')
    const commit = await fetchJson(UPSTREAM.api)
    meta = { commit: commit.sha, date: commit.commit.committer.date }
    console.log(`[角色库] 下载归档 ${meta.commit.slice(0, 7)}…`)
    files = untarGz(await fetchBuffer(UPSTREAM.tarball))
    console.log(`[角色库] 归档解出 ${files.size} 个文件`)
  }

  const picked = collect(files)
  console.log(`[角色库] 按上游 lint 口径筛出 ${picked.length} 个角色文件`)

  if (picked.length < 200) {
    console.error(`[角色库] ✗ 只筛出 ${picked.length} 条，明显少于预期（≥200）——上游结构可能变了，先人工确认`)
    process.exit(1)
  }

  const failures = gate(picked)
  if (failures.length > 0) {
    console.error(`[角色库] ✗ 内容安检未通过（${failures.length} 处），**未写入任何文件**：`)
    for (const f of failures.slice(0, 30)) {
      console.error(`  - ${f.rel} [${f.rule}] ${f.detail}`)
    }
    console.error('[角色库] 处理方式：确认是上游真的引入了问题，还是规则过宽。')
    console.error('[角色库] 不要为了让导入过而删规则 —— 那是把闸门拆了。')
    process.exit(1)
  }
  console.log('[角色库] ✅ 内容安检通过')

  fs.mkdirSync(VENDOR_DIR, { recursive: true })
  const manifest = writeVendor(picked, meta)

  // LICENSE 逐字保存（MIT 的署名义务）
  const licKey = [...files.keys()].find((k) => /(^|\/)LICENSE$/.test(k))
  if (licKey) {
    fs.writeFileSync(path.join(VENDOR_DIR, 'LICENSE'), files.get(licKey))
  } else {
    console.error('[角色库] ✗ 归档里找不到 LICENSE —— 署名义务无法履行，请人工确认上游结构')
    process.exit(1)
  }

  writeUpstreamDoc(manifest)

  LIB.resetCache()
  console.log(`[角色库] ✅ 已写入 ${manifest.count} 条到 vendor/agency-agents-zh/`)
  console.log(`[角色库]    commit ${manifest.commit.slice(0, 7)} / ${manifest.date}`)
}

if (require.main === module) {
  main().catch((e) => {
    console.error('[角色库] ✗ 导入失败：' + ((e && e.stack) || e))
    process.exit(1)
  })
}

module.exports = { untarGz, collect, gate, check, sha256 }
