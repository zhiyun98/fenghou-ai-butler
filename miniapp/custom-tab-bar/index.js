/**
 * 风候手机助手 · 自定义 tabBar
 *
 * 为什么不用原生 tabBar：
 *   ① 原生 tabBar 只能给文字上色，图标必须是成套的图片资源（工程里一直没有），
 *      所以底部长期只有三行光秃秃的文字；
 *   ② 原生 tabBar 不跟随深色模式 —— app.json 里的 backgroundColor 是写死的，
 *      页面已经切到 #171923 了，底部仍是一条纯白条，夜间看非常刺眼。
 * 自定义组件把这两件事一起解决，顺带补上安全区、点按反馈与触感。
 *
 * 图标策略（关键）：浅色/深色各一套「常规 / 选中」图，四张同时挂在 DOM 上，
 * 由 wxss 的媒体查询决定显示哪一张。
 *   为何不用 JS 读系统主题：wx.getSystemInfoSync().theme 与 onThemeChange 存在
 *   时序差 —— 用户切主题时 CSS 立刻生效、JS 要等一次回调 + setData，中间会闪一下
 *   旧图标。交给 CSS 就没有这个窗口期。
 *
 * 选中态一律用「实心」而不是「换个颜色」：底部栏尺寸小，实心/线框的差别才够醒目，
 * 也才能在不依赖颜色的前提下标出当前页（对色觉障碍同样友好）。
 */

/** 顺序必须与 app.json 的 tabBar.list 一致，否则 switchTab 会跳错页。 */
const TABS = [
  { pagePath: '/pages/index/index', text: '会话', icon: 'chat' },
  { pagePath: '/pages/devices/devices', text: '设备', icon: 'devices' },
  { pagePath: '/pages/mine/mine', text: '我的', icon: 'mine' },
]

/** 拼出四张图的路径，wxml 里就不必出现四段重复的字符串拼接。 */
function buildList() {
  return TABS.map((tab) => ({
    pagePath: tab.pagePath,
    text: tab.text,
    icon: '/images/tab/' + tab.icon + '.png',
    iconOn: '/images/tab/' + tab.icon + '-on.png',
    iconDark: '/images/tab/' + tab.icon + '-dark.png',
    iconOnDark: '/images/tab/' + tab.icon + '-dark-on.png',
  }))
}

Component({
  data: {
    // 由各页面在 onShow 里写回。自定义 tabBar 每个 tab 页各持一个实例，
    // 组件自己无法知道当前是哪一页 —— 这是使用自定义 tabBar 必须付的代价。
    selected: 0,
    list: [],
  },

  lifetimes: {
    attached() {
      this.setData({ list: buildList() })
    },
  },

  methods: {
    onTap(event) {
      const index = Number(event.currentTarget.dataset.index)
      const tab = this.data.list[index]
      if (!tab) return

      // 点当前页什么都不做 —— 与原生 tabBar 行为一致。
      // 否则会白跑一次 switchTab，触发页面 onShow 与一次无谓的连接检测。
      if (index === this.data.selected) return

      // 轻微触感，给「切页成功」一个物理确认。
      // 低版本基础库、或用户在系统里关掉触感时直接失败，这里静默忽略 ——
      // 它是锦上添花，不该让切页因此出错。
      if (typeof wx.vibrateShort === 'function') {
        wx.vibrateShort({ type: 'light', fail() {} })
      }

      wx.switchTab({ url: tab.pagePath })
    },
  },
})
