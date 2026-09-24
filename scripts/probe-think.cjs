// 思考特效像素级探针：直接读目标 tile 的 <canvas>，统计「头顶上方区域」
// 的非背景像素数量与最亮点，判定全息特效到底有没有被画出来。
//
// 背景是浅灰白（约 #f6f8fc），全息环/点是 accent 系蓝/白。
// 判据：取 canvas 上部 1/3、左右各内缩 15% 的区域，
//   - 统计「明显偏离背景」的像素数（>阈值）→ 有环必有几百个
//   - 报出最亮像素与最蓝像素的坐标 → 验证点在不在环上
//
//   env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS \
//     node_modules/electron/dist/electron.exe scripts/probe-think.cjs
const { app, BrowserWindow } = require('electron')

const DEV_URL = process.env.FENGHOU_DEV_URL || 'http://127.0.0.1:5180/preview-mascot.html'
const TARGET_LABEL = process.env.TARGET_LABEL || 'thinking 胸像'

app.commandLine.appendSwitch('no-sandbox')
app.commandLine.appendSwitch('disable-gpu')

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1400,
    height: 1000,
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true, offscreen: false },
  })
  await win.loadURL(DEV_URL)
  await new Promise((r) => setTimeout(r, 2500))

  const res = await win.webContents.executeJavaScript(
    `(async () => {
       const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
       const wanted = ${JSON.stringify(TARGET_LABEL)}
       const labels = [...document.querySelectorAll('*')].filter(
         (el) => el.children.length === 0 && el.textContent.trim() === wanted
       )
       if (!labels.length) return { ok: false, reason: 'label not found', want: wanted }
       const tile = labels[0].closest('.tile') || labels[0].parentElement
       const src = tile.querySelector('canvas')
       if (!src) return { ok: false, reason: 'no canvas in tile' }
       const W = src.width, H = src.height
       // 把 canvas 内容读进一个离屏 2D canvas（3D 实例本身是 2D canvas，可直接画）
       const c = document.createElement('canvas')
       c.width = W; c.height = H
       const g = c.getContext('2d')
       g.drawImage(src, 0, 0)
       const { data } = g.getImageData(0, 0, W, H)

       // 背景基准：取四个角的中位数亮度
       const lum = (i) => 0.299*data[i] + 0.587*data[i+1] + 0.114*data[i+2]
       const corners = [0, (W-1)*4, (H-1)*W*4, ((H-1)*W + W-1)*4]
       const bgLum = corners.map(lum).sort((a,b)=>a-b)[1]

       // 头顶区域：上 1/3，左右内缩 15%
       const x0 = Math.floor(W*0.15), x1 = Math.floor(W*0.85)
       const y0 = 0, y1 = Math.floor(H*0.36)
       let hit = 0, bright = -1, brightAt = null, blue = -1, blueAt = null
       for (let y = y0; y < y1; y++) {
         for (let x = x0; x < x1; x++) {
           const i = (y*W + x)*4
           const L = lum(i)
           const delta = Math.abs(L - bgLum)
           if (delta > 12) hit++
           if (L > bright) { bright = L; brightAt = [x, y] }
           // 「蓝度」：B 明显高于 R 且整体不太暗
           const bl = data[i+2] - data[i] + (L > 120 ? 30 : 0)
           if (bl > blue && L > 90) { blue = bl; blueAt = [x, y] }
         }
       }
       return {
         ok: true,
         canvas: W + 'x' + H,
         bgLum: Math.round(bgLum),
         headRegion: { x0, x1, y0, y1, px: (x1-x0)*(y1-y0) },
         nonBgPixels: hit,
         brightnessPeak: { lum: Math.round(bright), at: brightAt },
         bluestPixel: { score: blue, at: blueAt },
       }
     })()`,
  )
  console.log('[probe-think] ' + JSON.stringify(res, null, 2))
  app.quit()
})
