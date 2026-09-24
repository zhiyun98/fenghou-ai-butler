// 开发态截图：直接加载 Vite 开发服务器，渲染后截一张图用于肉眼核对
// 机器人 + 动态特效（不依赖 production 构建 / 自检流程）。
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const DEV_URL = process.env.FENGHOU_DEV_URL || 'http://127.0.0.1:5180'
const OUT = process.argv[2] || 'shots/dev.png'

app.commandLine.appendSwitch('no-sandbox')
app.commandLine.appendSwitch('disable-gpu')

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  })
  win.webContents.on('console-message', (e) => {
    if (e.type === 'error') console.error('[page-error]', e.message)
  })
  await win.loadURL(DEV_URL)
  await new Promise((r) => setTimeout(r, 1500))

  await win.webContents
    .executeJavaScript(
      `(async () => {
         const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
         const launcher = document.querySelector('.robot-launcher')
         if (launcher) { launcher.click(); await sleep(900) }
         return {
           launcher: !!launcher,
           panel: !!document.querySelector('.robot-panel'),
           head: !!document.querySelector('.robot-head'),
           welcome: !!document.querySelector('.robot-welcome'),
           mascot: !!document.querySelector('.robot-mascot'),
           aurora: !!document.querySelector('.newchat'),
           effects: !!document.querySelector('link[href*="effects.css"]') || !!document.styleSheets.length,
         }
       })()`,
    )
    .then((r) => console.log('[shot-dev] probe=' + JSON.stringify(r)))
    .catch((e) => console.error('[shot-dev] probe-fail', e.message))

  await new Promise((r) => setTimeout(r, 500))
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  const img = await win.webContents.capturePage()
  fs.writeFileSync(OUT, img.toPNG())
  console.log('[shot-dev] saved=' + OUT)
  app.quit()
})
