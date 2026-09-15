'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const zlib = require('node:zlib')
const { test } = require('node:test')

/**
 * 底部导航（自定义 tabBar）的验证。
 *
 * 本机跑不了小程序，但这件事里真正容易出错的都不是「渲染好不好看」，而是几处
 * 一旦写错就**不会报错**的一致性问题：
 *   * 下标和 app.json 的 list 顺序对不上 → 点会话、设备高亮；
 *   * 图标路径拼错 → 底部只剩文字（`<image>` 加载失败是静默的）；
 *   * 页面少垫一层底部留白 → 最后一张卡片被固定定位的底栏压住；
 *   * tab 页误留 .safe-bottom → 留白只剩 24rpx，内容同样被压住。
 * 这几条都能在这里断言，所以这里测的是「一致性」，不是像素。
 *
 * 小程序文件是 CommonJS，但仓库根 package.json 是 "type": "module"，直接 require
 * 会被当成 ESM，所以统一用 vm 按 CJS 语义加载（与 miniapp-sse / watch-task 两个测试一致）。
 */

const MINIAPP = path.join(__dirname, '..', 'miniapp')
const TABS = ['index', 'devices', 'mine']

/** 按 CJS 语义加载文件，并支持相对路径 require —— 这样页面文件里的 require 走的是真实模块。 */
function createLoader(globals) {
  const cache = new Map()

  function load(filename) {
    const resolved = path.resolve(filename)
    if (cache.has(resolved)) return cache.get(resolved).exports

    const record = { exports: {} }
    cache.set(resolved, record)

    const dir = path.dirname(resolved)
    const scope = Object.assign(Object.create(null), globals, {
      module: record,
      exports: record.exports,
      __filename: resolved,
      __dirname: dir,
      require(spec) {
        if (!spec.startsWith('.')) throw new Error('测试里未预料的模块：' + spec)
        const base = path.resolve(dir, spec)
        return load(fs.existsSync(base) ? base : base + '.js')
      },
    })
    vm.runInNewContext(fs.readFileSync(resolved, 'utf8'), scope, { filename: resolved })
    return record.exports
  }

  return load
}

/** 读 PNG 头拿到尺寸，并把像素数据解出来判断「不是一张全透明的空图」。 */
function inspectPng(file) {
  const buf = fs.readFileSync(file)
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.ok(buf.subarray(0, 8).equals(signature), `${file} 不是合法 PNG`)

  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  const bitDepth = buf[24]
  const colorType = buf[25]
  assert.equal(colorType, 6, `${file} 应为带透明通道的 RGBA`)
  assert.equal(bitDepth, 8, `${file} 位深应为 8`)

  // 拼接所有 IDAT 再解压：全透明的图会是「一串全零」，据此判断图标不是空的。
  const chunks = []
  let offset = 8
  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset)
    const type = buf.toString('ascii', offset + 4, offset + 8)
    if (type === 'IDAT') chunks.push(buf.subarray(offset + 8, offset + 8 + length))
    offset += 12 + length
  }
  const raw = zlib.inflateSync(Buffer.concat(chunks))
  assert.equal(raw.length, height * (1 + width * 4), `${file} 像素数据长度不符，文件可能损坏`)

  return { width, height, hasContent: raw.some((byte) => byte !== 0) }
}

const appJson = JSON.parse(fs.readFileSync(path.join(MINIAPP, 'app.json'), 'utf8'))

/** 造一份假的小程序运行环境。 */
function createWx(overrides = {}) {
  const calls = { switchTab: [], vibrateShort: [] }
  const wx = Object.assign(
    {
      switchTab(options) {
        calls.switchTab.push(options)
      },
      vibrateShort(options) {
        calls.vibrateShort.push(options)
      },
      getStorageSync: () => '',
      setStorageSync() {},
      request() {
        throw new Error('测试中不应真的发请求')
      },
    },
    overrides,
  )
  return { wx, calls }
}

/** 实例化 custom-tab-bar/index.js，跑完 attached 并返回实例。 */
function instantiateTabBar(wx) {
  let options = null
  const load = createLoader({ Component: (value) => { options = value }, wx, console })
  load(path.join(MINIAPP, 'custom-tab-bar', 'index.js'))

  assert.ok(options, 'custom-tab-bar/index.js 没有调用 Component()')
  const attached = (options.lifetimes && options.lifetimes.attached) || options.attached
  assert.equal(typeof attached, 'function', '组件缺少 attached 生命周期，图标列表不会生成')

  const instance = {
    data: Object.assign({}, options.data),
    setData(patch) {
      Object.assign(this.data, patch)
    },
  }
  for (const [name, fn] of Object.entries(options.methods || {})) instance[name] = fn
  attached.call(instance)
  return instance
}

/** 造一份带假 wx 的组件实例，连同这一轮的调用记录一起返回。 */
function createTabBar() {
  const { wx, calls } = createWx()
  return { instance: instantiateTabBar(wx), calls }
}

/* ------------------------------ 配置一致性 ------------------------------ */

test('app.json 已切到自定义 tabBar，且 list 顺序与路由都存在', () => {
  assert.equal(appJson.tabBar.custom, true, '未开启 custom，自定义组件不会生效')
  assert.equal(appJson.tabBar.list.length, 3)
  for (const item of appJson.tabBar.list) {
    assert.ok(appJson.pages.includes(item.pagePath), `${item.pagePath} 不在 pages 里`)
    for (const ext of ['js', 'wxml', 'wxss']) {
      const file = path.join(MINIAPP, `${item.pagePath}.${ext}`)
      assert.ok(fs.existsSync(file), `缺少 ${item.pagePath}.${ext}`)
    }
  }
})

/* -------------------------------- 图标资源 -------------------------------- */

test('组件生成的四套图标路径都真实存在，且都是非空的 96×96 透明 PNG', () => {
  const instance = createTabBar().instance
  assert.equal(instance.data.list.length, 3, '图标列表数量与 tab 数不符')

  const seen = new Set()
  for (const [index, tab] of instance.data.list.entries()) {
    // 顺序必须与 app.json 一致：syncTabBar 用下标定位，错位会「点会话、设备高亮」。
    assert.equal('/' + appJson.tabBar.list[index].pagePath, tab.pagePath, '组件里的顺序与 app.json 不一致')
    assert.ok(tab.text, `第 ${index} 个 tab 缺文案`)

    for (const key of ['icon', 'iconOn', 'iconDark', 'iconOnDark']) {
      const src = tab[key]
      assert.ok(src.startsWith('/images/tab/'), `${key} 路径不对：${src}`)
      const file = path.join(MINIAPP, src)
      assert.ok(fs.existsSync(file), `图标缺失：${src}`)

      const png = inspectPng(file)
      assert.equal(png.width, 96, `${src} 宽度应为 96`)
      assert.equal(png.height, 96, `${src} 高度应为 96`)
      assert.ok(png.hasContent, `${src} 是空白图，底部会看不到图标`)
      seen.add(src)
    }
  }
  assert.equal(seen.size, 12, '应有 3 个 tab × 4 张图 = 12 张（去重后）')
})

/* -------------------------------- 交互行为 -------------------------------- */

test('点击未选中的 tab 会 switchTab，并带上轻微触感', () => {
  const { instance, calls } = createTabBar()
  instance.onTap({ currentTarget: { dataset: { index: 1 } } })

  assert.equal(calls.switchTab.length, 1, '应触发一次 switchTab')
  assert.equal(calls.switchTab[0].url, '/pages/devices/devices')
  assert.equal(calls.vibrateShort.length, 1, '应有触感反馈')
  assert.equal(calls.vibrateShort[0].type, 'light')
})

test('点击当前已选中的 tab 不做任何事，避免白跑一次页面 onShow', () => {
  const { instance, calls } = createTabBar()
  instance.setData({ selected: 2 })
  instance.onTap({ currentTarget: { dataset: { index: 2 } } })

  assert.equal(calls.switchTab.length, 0, '重复点当前页不该再 switchTab')
  assert.equal(calls.vibrateShort.length, 0, '没有实际跳转就不该震一下')
})

test('下标越界时不跳转也不抛错', () => {
  const { instance, calls } = createTabBar()
  instance.onTap({ currentTarget: { dataset: { index: 9 } } })
  assert.equal(calls.switchTab.length, 0)
})

test('触感不可用（旧基础库）时切换仍然正常', () => {
  const { wx, calls } = createWx()
  delete wx.vibrateShort // 模拟旧基础库没有这个 API

  const instance = instantiateTabBar(wx)
  instance.onTap({ currentTarget: { dataset: { index: 1 } } })
  assert.equal(calls.switchTab.length, 1, '没有触感能力时仍应完成跳转')
})

/* ------------------------------ 页面侧的接线 ------------------------------ */

test('每个 tab 页在 onShow 时把正确的下标写回 tabBar', () => {
  const { wx } = createWx()

  for (const [expected, item] of appJson.tabBar.list.entries()) {
    const name = item.pagePath.split('/')[1]
    let options = null
    const pageLoader = createLoader({ Page: (value) => { options = value }, wx, console })
    pageLoader(path.join(MINIAPP, `${item.pagePath}.js`))
    assert.ok(options, `${item.pagePath}.js 没有调用 Page()`)
    assert.equal(typeof options.onShow, 'function', `${name} 缺少 onShow，切回该页时高亮不会更新`)

    const written = []
    const instance = Object.assign({}, options, {
      route: item.pagePath,
      data: Object.assign({}, options.data),
      setData(patch) {
        Object.assign(this.data, patch)
      },
      getTabBar: () => ({ data: {}, setData: (patch) => written.push(patch) }),
    })
    options.onShow.call(instance)

    assert.equal(written.length, 1, `${name} 的 onShow 没有同步 tabBar 高亮`)
    assert.equal(written[0].selected, expected, `${name} 应高亮第 ${expected} 项`)
  }
})

/* ------------------------- syncTabBar 的边界与幂等 ------------------------- */

test('syncTabBar：非 tab 页跳过、无 getTabBar 跳过、同下标不重复 setData', () => {
  const { wx } = createWx()
  const { syncTabBar, TAB_INDEX } = createLoader({ wx, console })(path.join(MINIAPP, 'tabbar.js'))

  // 非 tab 页（登录页 / 聊天页）本来就没有 tabBar 要同步
  assert.equal(syncTabBar({ route: 'pages/chat/chat', getTabBar: () => ({ setData() {} }) }), null)

  // 降级回原生 tabBar 时 getTabBar 不存在，应静默跳过而不是抛错
  assert.equal(syncTabBar({ route: 'pages/index/index' }), null)

  // 同一项重复同步只写一次
  const written = []
  const page = { route: 'pages/mine/mine', getTabBar: () => ({ data: {}, setData: (p) => written.push(p) }) }
  assert.equal(syncTabBar(page), TAB_INDEX['pages/mine/mine'])
  const bar = { data: { selected: 2 }, setData: (p) => written.push(p) }
  page.getTabBar = () => bar
  assert.equal(syncTabBar(page), 2)
  assert.equal(written.length, 1, '已高亮同一项时不该重复 setData')
})

/* -------------------------------- 结构与样式 -------------------------------- */

test('组件 wxml 显式声明了 wx:for-item / wx:for-index', () => {
  const wxml = fs.readFileSync(path.join(MINIAPP, 'custom-tab-bar', 'index.wxml'), 'utf8')
  // 不声明时循环变量叫 item，模板里的 tab.* 全是 undefined —— 而且不报错，只渲染成空白。
  assert.match(wxml, /wx:for-item="tab"/, '缺少 wx:for-item，图标与文案会渲染成空白')
  assert.match(wxml, /wx:for-index="idx"/, '缺少 wx:for-index，选中态判断会失效')
  for (const key of ['tab.icon', 'tab.iconOn', 'tab.iconDark', 'tab.iconOnDark']) {
    assert.ok(wxml.includes(key), `wxml 未使用 ${key}`)
  }
})

test('底栏高度小于页面预留的留白，否则内容会被固定定位的底栏压住', () => {
  const barWxss = fs.readFileSync(path.join(MINIAPP, 'custom-tab-bar', 'index.wxss'), 'utf8')
  const barHeight = barWxss.match(/\.tb\s*\{[^}]*?height:\s*(\d+)rpx/)
  assert.ok(barHeight, '读不到底栏高度')
  assert.match(barWxss, /env\(safe-area-inset-bottom\)/, '底栏未处理全面屏安全区')
  assert.match(barWxss, /prefers-color-scheme:\s*dark/, '底栏未适配深色模式')

  for (const name of TABS) {
    const pageWxss = fs.readFileSync(path.join(MINIAPP, `pages/${name}/${name}.wxss`), 'utf8')
    const reserved = pageWxss.match(/^\.page\{[^}]*?calc\((\d+)rpx/gm)
    assert.ok(reserved, `${name} 的 .page 没预留底栏留白`)
    const value = Number(reserved[0].match(/calc\((\d+)rpx/)[1])
    assert.ok(
      value > Number(barHeight[1]),
      `${name} 预留 ${value}rpx 不大于底栏 ${barHeight[1]}rpx，最后一张卡片会被压住`,
    )

    // .safe-bottom 现在带 !important（只有 24rpx），tab 页必须去掉它，否则留白会被压回去。
    const wxml = fs.readFileSync(path.join(MINIAPP, `pages/${name}/${name}.wxml`), 'utf8')
    assert.ok(
      !/class="page\s+safe-bottom"/.test(wxml),
      `${name} 的根节点不该再有 safe-bottom：它会用 24rpx 覆盖掉底栏留白`,
    )
  }
})

test('.safe-bottom 必须带 !important，否则底部安全区形同虚设', () => {
  const wxss = fs.readFileSync(path.join(MINIAPP, 'app.wxss'), 'utf8')
  const rule = wxss.match(/\.safe-bottom\{[^}]*\}/)
  assert.ok(rule, 'app.wxss 里找不到 .safe-bottom')
  // 各页 .page 用的是 padding 简写，会整段覆盖 padding-bottom（同为单类选择器，
  // 页面样式又排在 app.wxss 之后），不加 !important 这个类等于没写。
  assert.match(rule[0], /!important/, '.safe-bottom 没有 !important，会被各页的 padding 简写覆盖')

  // 非 tab 页仍然依赖它来避开home 指示条
  for (const name of ['chat', 'login']) {
    const wxml = fs.readFileSync(path.join(MINIAPP, `pages/${name}/${name}.wxml`), 'utf8')
    assert.match(wxml, /class="page safe-bottom"/, `${name} 应保留 safe-bottom`)
  }
})
