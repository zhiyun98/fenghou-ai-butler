import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/* ============================================================
 * 轻量弹出菜单（portal 渲染到 document.body）
 *
 * 用于会话条目的「⋯」操作。三个容易出错的地方：
 *
 * 1) **外部点击的绑定必须延后一拍**。
 *    打开菜单的那次点击此刻还在冒泡，若立即注册 document 监听，
 *    它会立刻把刚打开的菜单关掉（表现为"点了没反应"）。
 *    因此用 setTimeout(…, 0) 推迟注册。
 *
 * 2) **用 mousedown 而非 click 判断外部点击**。
 *    用 click 时，如果用户在菜单内按下、拖到外面松开，菜单不会关闭；
 *    原生菜单的行为是按下即关闭，mousedown 才一致。
 *
 * 3) **绝对不能放在 overflow:auto 的父容器里**。
 *    会话列表区 `.sec-body` 是可滚动的，菜单若作为列表项的子节点渲染，
 *    会被滚动容器裁剪。因此必须用 portal 渲染到 document.body，并通过
 *    getBoundingClientRect 把菜单定位到触发按钮旁边。
 * ============================================================ */

export interface PopMenuItem {
  key: string
  label: string
  icon?: ReactNode
  /** 危险操作：红色显示，并带一层视觉分隔 */
  danger?: boolean
  disabled?: boolean
  onClick: () => void
}

/** 查找当前打开的触发按钮（调用方通过 `.menu-open` 类标记当前条目） */
function findAnchor() {
  const open = document.querySelector('.conv-item.menu-open')
  if (!open) return null
  return open.querySelector('.conv-op') as HTMLElement | null
}

export function PopMenu({
  items,
  onClose,
  align = 'right',
}: {
  items: PopMenuItem[]
  onClose: () => void
  align?: 'left' | 'right'
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  useLayoutEffect(() => {
    const anchor = findAnchor()
    if (!anchor) return
    const rect = anchor.getBoundingClientRect()
    const menuWidth = 150
    const pad = 8
    let left =
      align === 'right'
        ? rect.right - menuWidth
        : rect.left
    // 贴到视口边缘时回退到左对齐，避免右侧被截断
    if (left + menuWidth + pad > window.innerWidth) {
      left = Math.max(pad, rect.left - menuWidth + rect.width)
    }
    left = Math.max(pad, Math.min(window.innerWidth - menuWidth - pad, left))
    const top = Math.min(rect.bottom + 4, window.innerHeight - 100)
    setPos({ top, left })
  }, [align])

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    const onScroll = () => onClose()
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', onDocDown)
      document.addEventListener('keydown', onKey)
      window.addEventListener('scroll', onScroll, { passive: true, capture: true })
      window.addEventListener('resize', onClose)
    }, 0)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('mousedown', onDocDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, { capture: true })
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])

  const menu = (
    <div
      className={`popmenu ${align === 'left' ? 'left' : ''}`}
      ref={ref}
      role="menu"
      style={
        pos
          ? { position: 'fixed', top: pos.top, left: pos.left, margin: 0, right: 'auto' }
          : undefined
      }
      onClick={(e) => e.stopPropagation()}
    >
      {items.map((it, i) => (
        <button
          key={it.key}
          className={`popmenu-item ${it.danger ? 'danger' : ''} ${
            it.danger && i > 0 ? 'divided' : ''
          }`}
          role="menuitem"
          disabled={it.disabled}
          onClick={() => {
            // 先关闭再执行：动作里可能触发重渲染，先关能避免菜单残留
            onClose()
            it.onClick()
          }}
        >
          {it.icon && <span className="popmenu-icon">{it.icon}</span>}
          <span className="popmenu-label">{it.label}</span>
        </button>
      ))}
    </div>
  )

  return createPortal(menu, document.body)
}
