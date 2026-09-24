// 思考特效专拍 v2：不做 scale（会改布局、把页面滚回顶部），
// 改成「滚到目标 tile 后，用 capturePage 的 rect 裁剪出那一块」。
//
//   env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS \
//     node_modules/electron/dist/electron.exe scripts/shot-think.cjs shots/think-zoom.png
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const DEV_URL = process.env.FENGHOU_DEV_URL || 'http://127.0.0.1:5180/preview-mascot.html'
const OUT = process.argv[2] || 'shots/think-zoom.png'
const TARGET_LABEL = process.env.TARGET_LABEL || 'thinking 胸像'

app.commandLine.appendSwitch('no-sandbox')
app.commandLine.appendSwitch('disable-gpu')

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1400,
    height: 1000,
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  })
  win.webContents.on('console-message', (e) => {
    if (e.type === 'error') console.error('[page-error]', e.message)
  })
  await win.loadURL(DEV_URL)
  await new Promise((r) => setTimeout(r, 2000))

  const info = await win.webContents.executeJavaScript(
    `(async () => {
       const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
       const wanted = ${JSON.stringify(TARGET_LABEL)}
       const labels = [...document.querySelectorAll('*')].filter(
         (el) => el.children.length === 0 && el.textContent.trim() === wanted
       )
       if (!labels.length) {
         // 退而求其次：把所有候选标签名回传，便于排错
         const all = [...document.querySelectorAll('*')]
           .filter((el) => el.children.length === 0 && /thinking/.test(el.textContent))
           .map((el) => el.textContent.trim())
         return { ok: false, reason: 'label not found', want: wanted, candidates: [...new Set(all)] }
       }
       const label = labels[0]
       const tile = label.closest('.tile') || label.parentElement
       tile.scrollIntoView({ block: 'center' })
       await sleep(500)
       const r = tile.getBoundingClientRect()
       const canvas = tile.querySelector('canvas')
       return {
         ok: true,
         rect: {
           x: Math.max(0, Math.round(r.left)),
           y: Math.max(0, Math.round(r.top)),
           w: Math.round(r.width),
           h: Math.round(r.height),
         },
         hasCanvas: !!canvas,
         canvasSize: canvas ? canvas.width + 'x' + canvas.height : null,
         scrollY: Math.round(window.scrollY),
       }
     })()`,
  )
  console.log('[shot-think] info=' + JSON.stringify(info))

  await new Promise((r) => setTimeout(r, 700))
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  const rect = info && info.ok ? info.rect : null
  const img = await win.webContents.capturePage(rect || undefined)
  fs.writeFileSync(OUT, img.toPNG())
  console.log('[shot-think] saved=' + OUT)
  app.quit()
})
