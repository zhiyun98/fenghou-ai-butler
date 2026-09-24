#!/usr/bin/env node
/* 诊断 3D 形象为什么渲染不出来：WebGL 可用性 + 页面报错 + canvas 实际尺寸。
 *
 *   env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS \
 *     node_modules/electron/dist/electron.exe scripts/diag-avatar.cjs
 *
 * 环境变量：
 *   FENGHOU_DEV_URL  目标页面（默认 preview-mascot.html @5181）
 *   ALLOW_GPU=1      不禁用 GPU（默认禁用，模拟原截图脚本的条件）
 *   SWIFTSHADER=1    允许软件 WebGL（Chromium 新版本默认禁止，需显式开）
 */
const { app, BrowserWindow } = require('electron')

const URL = process.env.FENGHOU_DEV_URL || 'http://127.0.0.1:5181/preview-mascot.html'

app.commandLine.appendSwitch('no-sandbox')
if (process.env.ALLOW_GPU !== '1') app.commandLine.appendSwitch('disable-gpu')
if (process.env.SWIFTSHADER === '1') app.commandLine.appendSwitch('enable-unsafe-swiftshader')

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1200,
    height: 900,
    show: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  })

  const logs = []
  win.webContents.on('console-message', (...args) => {
    const e = args[0]
    if (e && typeof e === 'object' && e.message !== undefined) {
      // 只留我们自己打的日志 + 页面错误，滤掉 Electron 安全提示和弃用噪音
      if (e.message.includes('[RobotAvatar]') || e.level === 'error') logs.push(`[${e.level}] ${e.message}`)
    } else if (args[1] === 'error') {
      logs.push(`[error] ${args[2]}`)
    }
  })
  win.webContents.on('render-process-gone', (_e, d) => logs.push(`[gone] ${JSON.stringify(d)}`))

  await win.loadURL(URL)
  await new Promise((r) => setTimeout(r, 3500))

  const info = await win.webContents.executeJavaScript(`(() => {
    const hosts = [...document.querySelectorAll('.robot-avatar3d')]
    let webgl = 'unknown'
    try {
      const t = document.createElement('canvas')
      const g = t.getContext('webgl2') || t.getContext('webgl')
      webgl = g ? (g.getParameter(g.VERSION) + ' :: ' + g.getParameter(g.RENDERER)) : 'null（拿不到上下文）'
    } catch (e) { webgl = 'throw: ' + e.message }
    return {
      webgl,
      hosts: hosts.length,
      canvases: hosts.map((h) => {
        const c = h.querySelector('canvas')
        return c ? c.width + 'x' + c.height + (c.width === 300 && c.height === 150 ? '（默认尺寸=没设上）' : '') : '无canvas'
      }),
    }
  })()`)

  console.log('[diag] webgl      =', info.webgl)
  console.log('[diag] 挂载点     =', info.hosts)
  console.log('[diag] canvas     =', JSON.stringify(info.canvases))
  console.log('[diag] 页面 error/warn:')
  if (!logs.length) console.log('   （无）')
  logs.forEach((l) => console.log('   ' + l))

  app.quit()
})
