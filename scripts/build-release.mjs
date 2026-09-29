/* ============================================================
 * 风候 · 一键打包
 *
 * 用法：
 *   npm run release            生成 NSIS 安装包（默认 release/）
 *   npm run release -- --dir   只生成免安装目录，便于快速验证
 *
 * 这个脚本存在的意义不是「省几条命令」，而是把打包过程中
 * 几个**极其隐蔽、排查成本很高**的环境陷阱固定下来：
 *
 *   1. NODE_OPTIONS / ELECTRON_RUN_AS_NODE
 *      宿主环境可能注入这两者。前者会污染 electron-builder
 *      采集依赖树时的子进程输出；后者会让 Electron 退化成
 *      纯 Node 运行（require('electron') 返回 exe 路径字符串）。
 *
 *   2. PATHEXT
 *      electron-builder 在 Windows 上通过 PowerShell 调用 npm 收集
 *      依赖树。若 PATHEXT 不含 .CMD，PowerShell 会解析到 npm.ps1，
 *      而执行 .ps1 **不会设置 $LASTEXITCODE**，导致脚本末尾的
 *      `exit $LASTEXITCODE` 出错、输出丢失，最终报出极具误导性的
 *      "No JSON content found in output"。
 *
 *   3. 镜像
 *      不走镜像会卡在从 GitHub 拉 Electron 二进制与 NSIS 工具包。
 * ============================================================ */

import { spawn } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const rootDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const argv = process.argv.slice(2)
const dirOnly = argv.includes('--dir')

/* ---------------- 环境准备 ---------------- */

const env = { ...process.env }

// 1) 清掉会污染子进程的注入变量
delete env.NODE_OPTIONS
delete env.ELECTRON_RUN_AS_NODE

// 2) PATHEXT 兜底
const STANDARD_PATHEXT = '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC'
const currentPathext = env.PATHEXT || ''
if (!/\.CMD\b/i.test(currentPathext)) {
  env.PATHEXT = currentPathext ? currentPathext + ';' + STANDARD_PATHEXT : STANDARD_PATHEXT
  console.log('[release] PATHEXT 缺少 .CMD，已补全')
}

// 3) 镜像（未显式设置时才用默认值，便于覆盖）
env.ELECTRON_MIRROR =
  env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/'
env.ELECTRON_BUILDER_BINARIES_MIRROR =
  env.ELECTRON_BUILDER_BINARIES_MIRROR ||
  'https://npmmirror.com/mirrors/electron-builder-binaries/'

// 4) 未配置签名证书时跳过自动查找，否则会因找不到证书而报错
if (!env.CSC_LINK && !env.CSC_NAME) {
  env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'
}

/* ---------------- 执行 ---------------- */

function run(label, command, args) {
  return new Promise((resolve, reject) => {
    console.log('\n[release] ' + label)
    // 不使用 shell 拼接参数：Node 安装路径常含空格，shell:true 会把
    // "C:\\Program Files\\..." 截断成 C:\\Program，也会引入参数注入风险。
    let executable = command
    let spawnArgs = args
    if (process.platform === 'win32' && (command === 'npm' || command === 'npx')) {
      const cli = path.join(
        path.dirname(process.execPath),
        'node_modules',
        'npm',
        'bin',
        command === 'npm' ? 'npm-cli.js' : 'npx-cli.js',
      )
      if (!fs.existsSync(cli)) {
        reject(new Error('找不到 ' + command + ' CLI：' + cli))
        return
      }
      executable = process.execPath
      spawnArgs = [cli, ...args]
    }
    const child = spawn(executable, spawnArgs, {
      cwd: rootDir,
      env,
      stdio: 'inherit',
      shell: false,
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(label + ' 失败，退出码 ' + code))
    })
  })
}

/** 输出目录：默认 release/，可用 HOUFENG_OUT 覆盖 */
const outDir = process.env.HOUFENG_OUT || path.join(rootDir, 'release')

async function main() {
  /* 1) 生成第三方许可声明 —— 这是分发时的强制义务，不能漏。
     🔴 必须带 `--check`：不带的话脚本退出码恒为 0，
        检出「无许可证的组件」也会照常打包出去 ——
        那样这个「强制义务」只是一句注释，不是闸门。
        带上之后，有未声明/传染性许可证的组件会**直接中断发布**。 */
  await run('生成第三方许可声明 + 合规检查', process.execPath, [
    path.join('scripts', 'notices.cjs'),
    '--check',
  ])

  // 2) 构建前端
  await run('构建前端', 'npm', ['run', 'build'])

  // 3) 图标缺失时补生成（需要 Python + Pillow）
  const iconPath = path.join(rootDir, 'build', 'icon.ico')
  if (!fs.existsSync(iconPath)) {
    console.log('\n[release] 图标缺失，尝试生成（需要 Python 与 Pillow）')
    try {
      await run('生成图标', 'python', [path.join('scripts', 'make_icon.py')])
    } catch {
      console.warn('[release] 图标生成失败，将使用 Electron 默认图标继续打包')
    }
  }

  // 4) 打包
  const args = ['--win']
  if (dirOnly) args.push('--dir')
  args.push('-c.directories.output=' + outDir)

  // 品牌资源是可选项。仓库刻意不提交 build/ 生成物，因此只在文件真实存在时
  // 覆盖 electron-builder 配置；否则让它使用默认资源，保证干净克隆也能打包。
  if (fs.existsSync(iconPath)) {
    args.push('-c.win.icon=build/icon.ico')
    args.push('-c.nsis.installerIcon=build/icon.ico')
    args.push('-c.nsis.uninstallerIcon=build/icon.ico')
    args.push('-c.nsis.installerHeaderIcon=build/icon.ico')
  }
  const sidebarPath = path.join(rootDir, 'build', 'installerSidebar.bmp')
  const headerPath = path.join(rootDir, 'build', 'installerHeader.bmp')
  if (fs.existsSync(sidebarPath)) args.push('-c.nsis.installerSidebar=build/installerSidebar.bmp')
  if (fs.existsSync(headerPath)) args.push('-c.nsis.installerHeader=build/installerHeader.bmp')
  await run(dirOnly ? '打包免安装目录' : '生成安装包', 'npx', ['electron-builder', ...args])

  /* ---------------- 结果 ---------------- */
  console.log('\n[release] 完成，产物在：' + outDir)
  if (fs.existsSync(outDir)) {
    for (const f of fs.readdirSync(outDir)) {
      if (f.endsWith('.exe') || f.endsWith('.blockmap')) {
        const p = path.join(outDir, f)
        const mb = (fs.statSync(p).size / 1024 / 1024).toFixed(1)
        console.log('  - ' + f + '  (' + mb + ' MB)')
      }
    }
  }

  if (!dirOnly) {
    console.log(
      '\n[release] 提醒：安装包未做代码签名。用户首次运行时系统会弹出拦截提示，' +
        '需要点「更多信息 → 仍要运行」。要消除这个提示需购买代码签名证书。',
    )
  }
}

main().catch((e) => {
  console.error('\n[release] ' + e.message)
  const msg = String(e.message)
  if (msg.includes('rename') || msg.includes('EPERM')) {
    console.error(
      '[release] 若为目录重命名被拒（某些受限/受管环境会禁止目录改名），' +
        '可设置 HOUFENG_OUT 指向其他位置后重试，例如：\n' +
        '  HOUFENG_OUT=/c/temp/fenghou-out npm run release',
    )
  }
  process.exit(1)
})
