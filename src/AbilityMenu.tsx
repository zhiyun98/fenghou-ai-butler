import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconCheckDot, IconChevronDown, IconSliders } from './icons'

/* ============================================================
 * 能力选择：输入框动作行里的一个小按钮
 *
 * 为什么把原来那排卡片换成这个：
 *   落地页的主人是**输入框**。五个能力卡片（默认四个标着「未配置」）
 *   横在输入框上方，把首屏最贵的位置占了，而绝大多数用户只是要打字。
 *   能力是「这次要做什么」的低频切换，收进一个小下拉即可 ——
 *   入口还在，噪音没了。
 *
 * 🔴 三条与卡片版**完全一致**的行为，换皮不换骨：
 *   ① 未配置的能力**照样可点**，点了打开设置面板（不静默失败）；
 *   ② 已配置的点一下即切换，并把起始文案填进输入框；
 *   ③ 已填的草稿**不被覆盖**（那段逻辑在 App.pickMode 里，与本组件无关）。
 *
 * ⚠️ 必须用 portal 渲染到 body。
 *   落地页 `.newchat` 是 `overflow-y:auto` 的滚动容器，菜单若作为它的子节点，
 *    超出内容高度的部分会**把滚动区撑长**（凭空多出一段可滚动空白）；
 *    换成 `overflow:hidden` 又会被直接裁掉。两种都是事故，portal 是唯一稳的路。
 *    定位靠 getBoundingClientRect，先向上弹（触发按钮在输入框底部，下方没位置）。
 * ============================================================ */

export interface AbilityOption {
  key: string
  label: string
  hint: string
  icon: ReactNode
  /** 该能力是否已在设置里配置好（未配置仍可点，点了去设置） */
  ready: boolean
}

export interface AbilityMenuProps {
  options: AbilityOption[]
  /** 当前选中的能力 key */
  mode: string
  onPick: (key: string) => void
  /** 菜单底部的「配置多模态能力」入口 */
  onOpenSettings: () => void
}

export function AbilityMenu({ options, mode, onPick, onOpenSettings }: AbilityMenuProps) {
  const [open, setOpen] = useState(false)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  /* 外部点击 / Esc / 滚动 / 改窗口大小一律收起。
   * ⚠️ 用 mousedown 不用 click：与 PopMenu 同一个理由 ——
   *    在菜单内按下、拖到外面松开时，click 不会落到外部，菜单就不关。 */
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (menuRef.current?.contains(t) || btnRef.current?.contains(t)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    const onScroll = () => setOpen(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, { passive: true, capture: true })
    window.addEventListener('resize', onScroll)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, { capture: true })
      window.removeEventListener('resize', onScroll)
    }
  }, [open])

  /* 定位：量**真实**尺寸再放，不用估算值 —— 估算会随字号/换行失准。
   * pos 为 null 时菜单以 visibility:hidden 渲染，仍参与布局所以量得到，
   * 且 useLayoutEffect 在绘制前跑，用户看不到闪烁。 */
  useLayoutEffect(() => {
    if (!open) {
      setPos(null)
      return
    }
    const btn = btnRef.current
    const menu = menuRef.current
    if (!btn || !menu) return
    const r = btn.getBoundingClientRect()
    const w = menu.offsetWidth
    const h = menu.offsetHeight
    const pad = 10
    const left = Math.max(pad, Math.min(window.innerWidth - w - pad, r.left))
    // 优先向上弹；上方放不下才向下
    let top = r.top - h - 8
    if (top < pad) top = Math.min(r.bottom + 8, Math.max(pad, window.innerHeight - h - pad))
    setPos({ top, left })
  }, [open, options.length])

  const current = options.find((o) => o.key === mode) || options[0]

  const menu = (
    <div
      className="am-menu"
      ref={menuRef}
      role="menu"
      style={
        pos
          ? { position: 'fixed', top: pos.top, left: pos.left }
          : { position: 'fixed', top: 0, left: 0, visibility: 'hidden' }
      }
    >
      <div className="am-menu-head">这次要做什么</div>
      {options.map((o) => {
        const on = o.key === mode
        return (
          <button
            key={o.key}
            type="button"
            role="menuitem"
            className={`am-item ${on ? 'on' : ''} ${o.ready ? '' : 'off'}`}
            title={o.ready ? o.hint : '该能力尚未配置，点击去设置里启用'}
            onClick={() => {
              // 先关再执行：动作可能触发重渲染，先关能避免菜单残留在原位
              setOpen(false)
              onPick(o.key)
            }}
          >
            <span className="am-item-icon">{o.icon}</span>
            <span className="am-item-text">
              <span className="am-item-name">{o.label}</span>
              <span className="am-item-desc">{o.ready ? o.hint : '尚未配置，点一下去设置'}</span>
            </span>
            {on && <IconCheckDot size={13} className="am-item-check" />}
            {!o.ready && <em className="am-item-flag">未配置</em>}
          </button>
        )
      })}
      <button
        type="button"
        className="am-menu-foot"
        onClick={() => {
          setOpen(false)
          onOpenSettings()
        }}
      >
        <IconSliders size={12} />
        <span>配置多模态能力</span>
      </button>
    </div>
  )

  return (
    <div className="am-wrap">
      <button
        type="button"
        ref={btnRef}
        className={`am-trigger ${open ? 'open' : ''} ${current && !current.ready ? 'off' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="选择这次要做什么（对话 / 生成图片 / 生成视频）"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <span className="am-trigger-icon">{current?.icon}</span>
        <span className="am-trigger-label">{current?.label || '对话'}</span>
        <IconChevronDown size={12} className={`am-caret ${open ? 'up' : ''}`} />
      </button>
      {open && createPortal(menu, document.body)}
    </div>
  )
}

export default AbilityMenu
