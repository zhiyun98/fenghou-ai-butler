/**
 * 风候 · 桌面应用启动器
 *
 * 统一处理启动前必须做的两件事，避免每次手动敲长命令：
 *
 *  1) 清空 NODE_OPTIONS
 *     某些宿主环境（IDE / 上层工具）会通过 NODE_OPTIONS 注入 --require 钩子，
 *     该钩子会被 Electron 主进程继承并干扰其模块绑定初始化。
 *
 *  2) 按模式附加 Chromium 开关
 *     自检模式（--smoke）在无显卡 / 无头环境中运行，需要 --no-sandbox，
 *     否则 GPU 进程不可用会导致主进程直接 FATAL 退出。
 *     正常启动不附加该开关，保留完整沙箱。
 *
 * 用法：
 *   node scripts/launch.mjs           生产模式启动（加载 dist/）
 *   node scripts/launch.mjs --dev     开发模式启动（加载 Vite dev server）
 *   node scripts/launch.mjs --smoke   无头自检：启动 → 断言 → 退出
 *
 * 若启动时报 "GPU process isn't usable. Goodbye."，补上开关：
 *   node scripts/launch.mjs --dev --no-sandbox --disable-gpu
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const rootDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

const argv = process.argv.slice(2)
const isSmoke = argv.includes('--smoke')
const isDev = argv.includes('--dev')

/**
 * 清理历史自检目录。
 *
 * 自检每次都用全新的数据目录（避免复用被污染的 profile），代价是每次约 6-7MB
 * 会不断累积。这里在每次启动前清掉旧的，只留最近 3 个，防止长期占满磁盘。
 * 删除失败（受限环境的删除策略会拦截）不影响启动，静默跳过即可。
 */
function cleanupOldSmokeProfiles() {
  const tmpDir = path.join(rootDir, '.tmp')
  let names
  try {
    names = fs.readdirSync(tmpDir).filter((n) => n.startsWith('smoke-'))
  } catch {
    return
  }
  if (names.length <= 3) return

  names.sort()
  for (const n of names.slice(0, names.length - 3)) {
    try {
      fs.rmSync(path.join(tmpDir, n), { recursive: true, force: true })
    } catch {
      /* 删除被策略拦截时跳过，不阻断启动 */
    }
  }
}

cleanupOldSmokeProfiles()

const electronArgs = ['.']

// --shot=<目录>：自检时顺带截图，用于核对字体 / 配色这类必须用眼睛看的改动。
// 原样透传给主进程。
const shotArg = argv.find((a) => a.startsWith('--shot='))

if (isSmoke) {
  // 自检运行在受限环境：%APPDATA% 可能未定义，且复用被污染过的 profile 会让
  // Electron 主进程 API 无法完成初始化（表现为 app 为 undefined）。
  // 因此每次使用一个全新的数据目录，无需清理、也不受删除策略影响。
  const profileDir = path.join(rootDir, '.tmp', `smoke-${Date.now()}`)
  electronArgs.push('--prod', '--smoke-test', '--no-sandbox', `--user-data-dir=${profileDir}`)
  if (shotArg) electronArgs.push(shotArg)
} else if (!isDev) {
  electronArgs.push('--prod')
}

// 受限环境（无独显 / 远程桌面 / 虚拟网卡抢占）下 Chromium 的 GPU 进程会反复
// 崩溃，最终 "GPU process isn't usable. Goodbye." 让主进程直接 FATAL 退出 ——
// 桌面端在本机就是这么挂的。这几个开关可以救回来，按白名单转发，
// 避免把打错的参数当成 Chromium 开关塞进去。
for (const f of ['--no-sandbox', '--disable-gpu', '--in-process-gpu', '--disable-software-rasterizer']) {
  if (argv.includes(f) && !electronArgs.includes(f)) electronArgs.push(f)
}

const env = { ...process.env }
delete env.NODE_OPTIONS

// 关键：某些宿主环境会注入 ELECTRON_RUN_AS_NODE=1（例如 CI、容器、
// 或上层工具为了让 Electron 当普通 Node 用）。一旦带上，Electron 会退化成
// 纯 Node 运行：require('electron') 拿到的是 node_modules 里的「exe 路径字符串」，
// 解构出的 app 为 undefined，最终在很远的地方抛 TypeError。
// 症状是「同一份代码时而正常时而崩溃」，极难定位，因此启动前必须清除。
delete env.ELECTRON_RUN_AS_NODE

console.log('[launch] electron', electronArgs.join(' '))

const child = spawn(electron, electronArgs, { stdio: 'inherit', env })

child.on('error', (err) => {
  console.error('[launch] 启动失败：', err.message)
  process.exit(1)
})

child.on('exit', (code, signal) => {
  if (signal) {
    console.error('[launch] 进程被信号终止：', signal)
    process.exit(1)
  }
  process.exit(code ?? 0)
})
