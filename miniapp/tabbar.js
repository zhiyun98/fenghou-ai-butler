/**
 * 风候手机助手 · 自定义 tabBar 的同步助手
 *
 * 使用自定义 tabBar 之后，组件不再知道当前是哪一页 —— 每个 tab 页各持一个
 * 组件实例，必须在页面 onShow 里把下标写回去。三个页面要做同一件事，且下标
 * 与 app.json 的 tabBar.list 顺序必须严格一致，所以集中在这里。
 *
 * 下标不是由页面自己传进来的，而是从 page.route 反查：
 * 手写下标一旦和 app.json 顺序对不上，就会出现「点会话、设备高亮」这种
 * 很难一眼看出的错位，而路由名写错至少是显式的。
 */

/** 与 app.json 的 tabBar.list 顺序一一对应。 */
const TAB_INDEX = {
  'pages/index/index': 0,
  'pages/devices/devices': 1,
  'pages/mine/mine': 2,
}

/**
 * 在页面的 onShow 里调用。
 *
 * @param {object} page 页面实例，也就是页面方法里的 this
 * @returns {number|null} 实际写入的下标；页面不是 tab 页或写入被跳过时返回 null
 */
function syncTabBar(page) {
  const route = (page && page.route) || ''
  const index = TAB_INDEX[route]
  // 不是 tab 页（例如登录页、聊天页），本来就没有 tabBar 要同步。
  if (index === undefined) return null

  // getTabBar 只在自定义 tabBar 下存在。基础库过低、或被降级回原生 tabBar 时
  // 该方法不存在 —— 此时原生 tabBar 自己会处理高亮，这里静默跳过即可。
  if (typeof page.getTabBar !== 'function') return null
  const tabBar = page.getTabBar()
  if (!tabBar || typeof tabBar.setData !== 'function') return null

  // 已高亮同一项就不重复 setData：切页回来时能省掉一次无意义的渲染。
  if (tabBar.data && tabBar.data.selected === index) return index
  tabBar.setData({ selected: index })
  return index
}

module.exports = { syncTabBar, TAB_INDEX }
