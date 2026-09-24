// 诊断：找出 scrollWidth 超过 clientWidth 的按钮，并列出是哪个子节点撑大的。
// 用法（必须先 unset ELECTRON_RUN_AS_NODE）：
//   env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS \
//     node_modules/electron/dist/electron.exe scripts/diag-btn.cjs
const { app, BrowserWindow } = require('electron')

const DEV_URL = process.env.FENGHOU_DEV_URL || 'http://127.0.0.1:5180/'

app.commandLine.appendSwitch('no-sandbox')
app.commandLine.appendSwitch('disable-gpu')

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1280, height: 820, show: true, webPreferences: { contextIsolation: true } })
  await win.loadURL(DEV_URL)
  await new Promise((r) => setTimeout(r, 2500))
  const out = await win.webContents.executeJavaScript(`(() => {
    const res = []
    for (const b of document.querySelectorAll('button')) {
      if (!(b.scrollWidth > b.clientWidth + 2 && b.clientWidth > 0)) continue
      const children = [...b.children].map((c) => {
        const r = c.getBoundingClientRect()
        const cs = getComputedStyle(c)
        return {
          cls: c.className && c.className.toString().slice(0, 40),
          w: Math.round(r.width), h: Math.round(r.height),
          pos: cs.position, left: cs.left, right: cs.right, width: cs.width,
        }
      })
      res.push({
        cls: (b.className || '').toString().slice(0, 40),
        text: (b.textContent || '').trim().slice(0, 10),
        clientW: b.clientWidth, scrollW: b.scrollWidth,
        clientH: b.clientHeight, scrollH: b.scrollHeight,
        rect: (() => { const r = b.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] })(),
        children,
      })
    }
    return JSON.stringify(res, null, 1)
  })()`)
  console.log(out)
  app.exit(0)
})
