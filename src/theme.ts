/* ============================================================
 * 主题
 *
 * 三种模式：浅色 / 深色 / 跟随系统。
 *
 * 为什么用 data-theme 属性而不是给 body 加类名：
 * 属性可以直接写在 <html> 上，CSS 用 :root[data-theme="dark"] 覆盖变量，
 * 天然具备最高优先级，不用和任何组件类名打架。
 *
 * 为什么用 localStorage 而不是走主进程存设置文件：
 * 主题是「这台设备看起来舒服」的偏好，不是账户数据。
 * 放在渲染进程侧读写，启动时无需等 IPC 返回，也就不会先闪一下浅色再变深色。
 * ============================================================ */

import { useEffect, useState } from 'react'

export type ThemeMode = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

const STORAGE_KEY = 'fenghou.theme'

const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)')

export function readMode(): ThemeMode {
  try {
    const v = localStorage.getItem(STORAGE_KEY)
    if (v === 'light' || v === 'dark' || v === 'system') return v
  } catch {
    /* 存储不可用时退回跟随系统 */
  }
  return 'system'
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === 'system') return darkQuery().matches ? 'dark' : 'light'
  return mode
}

function applyToDom(theme: ResolvedTheme) {
  const root = document.documentElement
  root.dataset.theme = theme
  // 让原生滚动条、日期选择器、自动填充等浏览器控件也跟随主题
  root.style.colorScheme = theme
}

/** 启动时调用：在 React 挂载前就把主题定好，避免首屏白闪 */
export function initTheme() {
  applyToDom(resolveTheme(readMode()))
}

export function useTheme() {
  const [mode, setModeState] = useState<ThemeMode>(() => readMode())

  useEffect(() => {
    applyToDom(resolveTheme(mode))
    try {
      localStorage.setItem(STORAGE_KEY, mode)
    } catch {
      /* 存不下也不影响本次使用 */
    }
  }, [mode])

  // 跟随系统时，系统主题切换要实时反映
  useEffect(() => {
    if (mode !== 'system') return
    const q = darkQuery()
    const onChange = () => applyToDom(resolveTheme('system'))
    q.addEventListener('change', onChange)
    return () => q.removeEventListener('change', onChange)
  }, [mode])

  return { mode, setMode: setModeState }
}
