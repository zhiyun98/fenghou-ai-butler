// 小机器人自检：形象渲染 / 皮肤切换 / 自定义图片上传与持久化 / 恢复默认。
//
// 运行（必须先清掉 ELECTRON_RUN_AS_NODE，否则 electron 退化成 node，
// require('electron').app 为 undefined）：
//   env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS \
//     node_modules/electron/dist/electron.exe scripts/diag-robot.cjs
//
// 为什么要有它：文件选择框在无头窗口里点不到，自定义形象这条链路平时只能靠手点。
// 这里直接构造 File + DataTransfer 塞进 input，把整条链路（读文件 → data URL →
// 写 localStorage → 换成 <img>）真跑一遍。
const { app, BrowserWindow } = require('electron')

const DEV_URL = process.env.FENGHOU_DEV_URL || 'http://127.0.0.1:5180'
const STORAGE_KEY = 'fenghou.robot.v1'
// 1x1 透明 PNG
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='

app.commandLine.appendSwitch('no-sandbox')
app.commandLine.appendSwitch('disable-gpu')

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  })
  const pageErrors = []
  win.webContents.on('console-message', (e) => {
    if (e.type === 'error') pageErrors.push(e.message)
  })

  await win.loadURL(DEV_URL)
  await new Promise((r) => setTimeout(r, 1500))

  const result = await win.webContents.executeJavaScript(
    `(async () => {
       const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
       const read = () => { try { return JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEY)}) || 'null') } catch { return null } }
       const out = {}
       try { localStorage.removeItem(${JSON.stringify(STORAGE_KEY)}) } catch {}

       // 1) 悬浮气泡上的形象
       const launcher = document.querySelector('.robot-launcher')
       if (!launcher) return { fatal: 'launcher not found' }
       out.launcherSvg = !!launcher.querySelector('svg.robot-mascot.skin-astro')

       // 2) 点开面板（开合挂在 pointerdown/up 上，click() 打不开）
       const r = launcher.getBoundingClientRect()
       const opts = { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true,
                      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }
       launcher.dispatchEvent(new PointerEvent('pointerdown', opts))
       launcher.dispatchEvent(new PointerEvent('pointerup', opts))
       await sleep(700)
       out.panelOpened = !!document.querySelector('.robot-panel')

       // 3) 打开设置（普通 onClick，click() 可用）
       document.querySelector('.robot-icon-btn')?.click()
       await sleep(400)
       out.settingsOpened = !!document.querySelector('.robot-settings')
       const skins = [...document.querySelectorAll('.robot-skin')]
       out.skinTiles = skins.length

       // 4) 切到「先锋号」
       skins[1]?.click()
       await sleep(250)
       out.afterSkinClick = {
         svgClass: document.querySelector('.robot-panel svg.robot-mascot')?.getAttribute('class') || null,
         stored: read()?.skin || null,
       }

       // 5) 自定义图片：构造 File 塞进 input
       const input = document.querySelector('.robot-skin input[type="file"]')
       if (!input) { out.upload = 'input not found' } else {
         const bin = atob(${JSON.stringify(PNG_B64)})
         const bytes = new Uint8Array(bin.length)
         for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
         const dt = new DataTransfer()
         dt.items.add(new File([bytes], 'custom.png', { type: 'image/png' }))
         input.files = dt.files
         input.dispatchEvent(new Event('change', { bubbles: true }))
         await sleep(700)
         const stored = read()
         // 注意别用 .robot-panel 范围查 SVG：设置里的皮肤预览本身就是 SVG，
         // 那样断言永远为假。这里只盯「头部头像」这一处是否真的换成了 <img>。
         const headWrap = document.querySelector('.robot-head .robot-mascot-wrap')
         const welcomeArt = document.querySelector('.robot-welcome .robot-big')
         out.upload = {
           headImg: !!headWrap?.querySelector('img.robot-mascot-img'),
           headSvgGone: !headWrap?.querySelector('svg.robot-mascot'),
           welcomeImg: !!welcomeArt?.querySelector('img.robot-mascot-img'),
           storedIsDataUrl: typeof stored?.avatar === 'string' && stored.avatar.startsWith('data:image/png'),
           clearLinkShown: !!document.querySelector('.robot-link'),
           errText: document.querySelector('.robot-skin-hint.err')?.textContent || null,
         }
       }

       // 6) 恢复默认：自定义图片应被清掉、皮肤回到星际喵
       const beforeReset = read()
       document.querySelector('.robot-reset')?.click()
       await sleep(400)
       out.afterReset = {
         avatarBefore: typeof beforeReset?.avatar === 'string' && beforeReset.avatar.length > 0,
         avatarCleared: !read()?.avatar,
         skin: read()?.skin || null,
         headSvgBack: !!document.querySelector('.robot-head .robot-mascot-wrap svg.robot-mascot.skin-astro'),
       }
       return out
     })()`,
  )

  console.log('[diag-robot] ' + JSON.stringify(result, null, 2))
  if (pageErrors.length) console.log('[diag-robot] page-errors=' + JSON.stringify(pageErrors.slice(0, 5)))
  app.quit()
})
