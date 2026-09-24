// 滚动条诊断：找出「内容明明装得下、却出现滚动条」的容器。
//
// 运行（必须 unset ELECTRON_RUN_AS_NODE，见 shot-dev.cjs 头部说明）：
//   env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS \
//     node_modules/electron/dist/electron.exe scripts/diag-scroll.cjs
//
// 默认依次点击侧边栏每个视图，打印各自会真正出滚动条的容器（V=纵向 H=横向）。
// 只看当前（落地页）并附成因线索：DIAG_VIEW=current
const { app, BrowserWindow } = require('electron')

const DEV_URL = process.env.FENGHOU_DEV_URL || 'http://127.0.0.1:5180'
const VIEW = process.env.DIAG_VIEW || 'all'
app.commandLine.appendSwitch('no-sandbox')
app.commandLine.appendSwitch('disable-gpu')

// 精简：只报「overflow 为 auto/scroll 且内容溢出」的容器
const scan = `
  (() => {
    const out = []
    for (const el of [document.documentElement, document.body, ...document.querySelectorAll('*')]) {
      const cs = getComputedStyle(el)
      const vy = cs.overflowY === 'auto' || cs.overflowY === 'scroll'
      const vx = cs.overflowX === 'auto' || cs.overflowX === 'scroll'
      const vOver = vy && el.scrollHeight > el.clientHeight + 1
      const hOver = vx && el.scrollWidth > el.clientWidth + 1
      if (!vOver && !hOver) continue
      let sel = el.tagName.toLowerCase()
      if (el.id) sel += '#' + el.id
      const c = (el.getAttribute('class') || '').trim().split(/\\s+/)[0]
      if (c) sel += '.' + c
      out.push(sel + ' [' + (vOver ? 'V ' + el.scrollHeight + '/' + el.clientHeight : '') +
        (hOver ? ' H ' + el.scrollWidth + '/' + el.clientWidth : '') + ']')
    }
    return out
  })()
`

// 详情：当前视图所有「可见溢出」元素（含装饰层），给出尺寸与成因线索
const detail = `
  (async () => {
    await new Promise((r) => setTimeout(r, 200))
    const res = []
    for (const el of [document.documentElement, document.body, ...document.querySelectorAll('*')]) {
      const cs = getComputedStyle(el)
      const vOver = el.scrollHeight > el.clientHeight + 1
      const hOver = el.scrollWidth > el.clientWidth + 1
      if (!vOver && !hOver) continue
      if (el === document.documentElement || el === document.body) continue
      let sel = el.tagName.toLowerCase()
      if (el.id) sel += '#' + el.id
      const c = (el.getAttribute('class') || '').trim().split(/\\s+/)[0]
      if (c) sel += '.' + c
      res.push(sel + ' ovY=' + cs.overflowY + ' ovX=' + cs.overflowX +
        ' scroll=' + el.scrollWidth + 'x' + el.scrollHeight +
        ' client=' + el.clientWidth + 'x' + el.clientHeight)
    }
    return { vw: innerWidth, vh: innerHeight, items: res }
  })()
`

const clickItem = (i) => `
  (() => {
    const items = [...document.querySelectorAll('.product-menu .menu-item')]
    if (!items[${i}]) return { ok: false, n: items.length }
    items[${i}].click()
    return { ok: true, label: (items[${i}].textContent || '').trim().slice(0, 16), n: items.length }
  })()
`

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1280, height: 800, show: true, webPreferences: { contextIsolation: true } })
  win.webContents.on('console-message', (e) => { if (e.type === 'error') console.error('[page-error]', e.message) })
  await win.loadURL(DEV_URL)
  await new Promise((r) => setTimeout(r, 1600))

  if (VIEW === 'current') {
    const d = await win.webContents.executeJavaScript(detail)
    console.log('[diag] viewport=' + d.vw + 'x' + d.vh + ' overflowing=' + d.items.length)
    for (const it of d.items) console.log('  ' + it)
    app.quit()
    return
  }

  const first = await win.webContents.executeJavaScript(clickItem(0))
  console.log('[diag] menu-items=' + first.n)
  for (let i = 0; i < first.n; i++) {
    const info = await win.webContents.executeJavaScript(clickItem(i))
    await new Promise((r) => setTimeout(r, 800))
    const sc = await win.webContents.executeJavaScript(scan)
    console.log('=== [' + i + '] ' + info.label + ' => scrollers=' + sc.length)
    for (const s of sc) console.log('      ' + s)
  }
  app.quit()
})
