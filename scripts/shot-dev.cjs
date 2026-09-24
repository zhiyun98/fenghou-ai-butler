// 开发态截图：直接加载 Vite 开发服务器，渲染后截一张图用于肉眼核对
// 机器人 + 动态特效（不依赖 production 构建 / 自检流程）。
//
// 运行（必须先清掉 ELECTRON_RUN_AS_NODE，否则 electron 退化成 node，
// require('electron').app 为 undefined）：
//   env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS \
//     node_modules/electron/dist/electron.exe scripts/shot-dev.cjs shots/out.png
//
// 气泡的开关挂在 pointerdown/pointerup 上，合成事件必须派发 PointerEvent，
// 单纯的 .click() 打不开面板（会被误读成"面板渲染失败"）。
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const DEV_URL = process.env.FENGHOU_DEV_URL || 'http://127.0.0.1:5180'
const OUT = process.argv[2] || 'shots/dev.png'
// OPEN_PANEL=0 时只截页面本身、不展开机器人面板（便于看滚动条等页面级问题）
const OPEN_PANEL = process.env.OPEN_PANEL !== '0'
// 视口与滚动位置：截长页面（如 preview-mascot.html）时用得到
const SHOT_W = Number(process.env.SHOT_W) || 1280
const SHOT_H = Number(process.env.SHOT_H) || 800
const SHOT_SCROLL = Number(process.env.SHOT_SCROLL) || 0
const PROBE = process.env.SHOT_PROBE !== '0'
// OPEN_SETTINGS=1 时再点开设置浮层（设置按钮是普通 onClick，.click() 即可）
const OPEN_SETTINGS = process.env.OPEN_SETTINGS === '1'

app.commandLine.appendSwitch('no-sandbox')
app.commandLine.appendSwitch('disable-gpu')

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: SHOT_W,
    height: SHOT_H,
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
         ${SHOT_SCROLL ? `window.scrollTo(0, ${SHOT_SCROLL}); await sleep(260)` : ''}
         if (${!PROBE}) return { probe: 'skipped' }
         const launcher = document.querySelector('.robot-launcher')
         if (${OPEN_PANEL} && launcher) {
           const r = launcher.getBoundingClientRect()
           const cx = r.left + r.width / 2, cy = r.top + r.height / 2
           const opts = { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: cx, clientY: cy }
           launcher.dispatchEvent(new PointerEvent('pointerdown', opts))
           launcher.dispatchEvent(new PointerEvent('pointerup', opts))
           await sleep(1000)
         }
         if (${OPEN_SETTINGS}) {
           const gear = document.querySelector('.robot-icon-btn')
           if (gear) { gear.click(); await sleep(500) }
         }
         // 顺带报告滚动条：找出真正会出滚动条的容器（overflow auto/scroll 且内容溢出）
         const scrollers = []
         for (const el of [document.documentElement, document.body, ...document.querySelectorAll('*')]) {
           const cs = getComputedStyle(el)
           const vy = cs.overflowY === 'auto' || cs.overflowY === 'scroll'
           const vx = cs.overflowX === 'auto' || cs.overflowX === 'scroll'
           if ((vy && el.scrollHeight > el.clientHeight + 1) || (vx && el.scrollWidth > el.clientWidth + 1)) {
             scrollers.push((el.tagName + '.' + (el.className || '')).slice(0, 48) +
               ' [H ' + el.scrollHeight + '/' + el.clientHeight +
               ' W ' + el.scrollWidth + '/' + el.clientWidth + ']')
           }
         }
         return {
           launcher: !!launcher,
           panel: !!document.querySelector('.robot-panel'),
           head: !!document.querySelector('.robot-head'),
           welcome: !!document.querySelector('.robot-welcome'),
           mascot: !!document.querySelector('.robot-mascot'),
           aurora: !!document.querySelector('.newchat'),
           effects: !!document.querySelector('link[href*="effects.css"]') || !!document.styleSheets.length,
           scrollers,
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
