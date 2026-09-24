// 开发态截图：直接加载 Vite 开发服务器，渲染后截一张图用于肉眼核对
// 机器人 + 动态特效（不依赖 production 构建 / 自检流程）。
import { app, BrowserWindow } from 'electron'
import { pathToFileURL } from 'node:url'
import fs from 'node:fs'

const DEV_URL = process.env.FENGHOU_DEV_URL || 'http://127.0.0.1:5180'
const OUT = process.argv[2] || 'shots/dev.png'

app.commandLine.appendSwitch('no-sandbox')

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  })
  win.webContents.on('console-message', (e) => {
    // 仅在出现错误时打印，方便发现运行时问题
    if (e.type === 'error') console.error('[page-error]', e.message)
  })
  await win.loadURL(DEV_URL)
  await new Promise((r) => setTimeout(r, 1500))

  // 触发机器人面板打开，确认其能渲染
  await win.webContents
    .executeJavaScript(
      `(async () => {
         const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
         const launcher = document.querySelector('.robot-launcher')
         if (launcher) { launcher.click(); await sleep(800) }
         const head = document.querySelector('.robot-head')
         const welcome = document.querySelector('.robot-welcome')
         const mascot = document.querySelector('.robot-mascot')
         return { launcher: !!launcher, head: !!head, welcome: !!welcome, mascot: !!mascot }
       })()`,
    )
    .then((r) => console.log('[shot-dev] probe=' + JSON.stringify(r)))
    .catch((e) => console.error('[shot-dev] probe-fail', e.message))

  await new Promise((r) => setTimeout(r, 500))
  fs.mkdirSync(require('node:path').dirname(OUT), { recursive: true })
  const img = await win.webContents.capturePage()
  fs.writeFileSync(OUT, img.toPNG())
  console.log('[shot-dev] saved=' + OUT)
  app.quit()
})
