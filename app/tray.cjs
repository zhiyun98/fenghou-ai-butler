/**
 * 系统托盘（Phase 4 配套 · 让本地定时任务真正保活）
 *
 * 关窗不退出：窗口关闭时由主进程拦截并最小化到托盘，应用进程继续存活，
 * 30 秒粒度的定时任务调度循环才能到点触发。真正退出只走托盘菜单的「退出」。
 *
 * 设计约束：
 *  - 不依赖任何窗口实例，onShow / onQuit 由主进程注入，模块保持可单测；
 *  - 任何一步失败都返回 null，绝不因为托盘而影响主流程启动；
 *  - 图标优先用项目自带 build/icon.png，缺失/失败则退回透明空图。
 */

const { Tray, Menu, nativeImage } = require('electron')
const path = require('path')

function loadTrayIcon() {
  try {
    const img = nativeImage.createFromPath(path.join(__dirname, '..', 'build', 'icon.png'))
    if (!img.isEmpty()) {
      // Windows 托盘推荐 16/32px，高分屏下更清晰、不会被系统拉伸糊掉
      return img.resize({ width: 32, height: 32 })
    }
  } catch (e) {
    console.warn('[tray] 图标加载失败：', e && e.message)
  }
  return nativeImage.createEmpty()
}

function createTray({ onShow, onQuit }) {
  let tray
  try {
    tray = new Tray(loadTrayIcon())
  } catch (e) {
    console.warn('[tray] 创建失败，跳过托盘：', e && e.message)
    return null
  }
  tray.setToolTip('风候')

  const rebuild = () => {
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '打开风候', click: () => onShow() },
        { type: 'separator' },
        { label: '退出', click: () => onQuit() },
      ]),
    )
  }
  rebuild()

  // Windows / Linux：单击托盘图标即唤出主窗口（macOS 走右键菜单）
  tray.on('click', () => onShow())

  return tray
}

module.exports = { createTray }
