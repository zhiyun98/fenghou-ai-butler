import type { ReactNode } from 'react'
import { IconChevronDown } from './icons'

/* ============================================================
 * 侧边栏区块
 *
 * 三点设计约束：
 *
 * 1) 折叠触发器与操作按钮必须**并排**，不能嵌套。
 *    标题行做成 <button> 再往里放"新建/清空"按钮会产生嵌套 button，
 *    那是非法 HTML —— 浏览器会把内层按钮提到外层之前，DOM 结构错乱。
 *    所以标题行是普通 div，左侧一个 sec-toggle 按钮，右侧是操作区。
 *
 * 2) 折叠后内容**不渲染**（而不是 display:none）。
 *    列表可能很长，隐藏的内容仍会占用 DOM 与布局计算。
 *
 * 3) 收起时保留操作按钮会显得拥挤，所以给 sec-actions 加 hidden 状态，
 *    但不清空 —— 清空会让按钮在展开瞬间跳位。
 * ============================================================ */

export function SidebarSection({
  title,
  icon,
  collapsed,
  onToggle,
  actions,
  grow = false,
  children,
}: {
  title: string
  icon?: ReactNode
  collapsed: boolean
  onToggle: () => void
  /** 标题行右侧的操作按钮 */
  actions?: ReactNode
  /** 撑满剩余高度并可滚动（会话列表用） */
  grow?: boolean
  children: ReactNode
}) {
  return (
    <div className={`section ${grow ? 'grow' : ''} ${collapsed ? 'collapsed' : ''}`}>
      <div className="section-head">
        <button
          className="sec-toggle"
          onClick={onToggle}
          title={collapsed ? '展开' : '收起'}
          aria-expanded={!collapsed}
        >
          <IconChevronDown size={13} className="sec-caret" />
          {icon && <span className="sec-icon">{icon}</span>}
          <span className="sec-name">{title}</span>
        </button>
        {actions && <div className="sec-actions">{actions}</div>}
      </div>
      {!collapsed && <div className="sec-body">{children}</div>}
    </div>
  )
}

/* ============================================================
 * 功能菜单项
 *
 * 侧边栏顶部的常驻入口区（「新建聊天」在这里，后续可继续追加）。
 * 该区域刻意不可收起：它是产品的主要动作入口，藏起来会让新用户找不到。
 * ============================================================ */

export function MenuItem({
  icon,
  label,
  hint,
  badge,
  primary = false,
  active = false,
  blocked = false,
  blockedHint,
  onClick,
}: {
  icon: ReactNode
  label: string
  hint?: string
  /** 右侧小角标（如待处置条数 / 记录条数）。空则不渲染，避免出现空圈 */
  badge?: string
  primary?: boolean
  active?: boolean
  /**
   * 当前模式下这一项**明确不可用**（能力表判的）。
   * 🔴 只标注、**不隐藏**：藏掉入口会让用户以为功能没了、找不回来。
   * 🔴 仍可点击 —— 点进去看到的是能力表驱动的降级空态（有说明、有出口），
   *    比一个点不动的死按钮更有信息量。
   */
  blocked?: boolean
  /** 不可用时替换 hint 的说明 */
  blockedHint?: string
  onClick: () => void
}) {
  return (
    <button
      className={`menu-item ${primary ? 'primary' : ''} ${active ? 'active' : ''} ${blocked ? 'blocked' : ''}`}
      onClick={onClick}
      data-blocked={blocked ? '1' : undefined}
    >
      <span className="menu-icon">{icon}</span>
      <span className="menu-text">
        <span className="menu-label">{label}</span>
        {(blocked ? blockedHint : hint) && <span className="menu-hint">{blocked ? blockedHint : hint}</span>}
      </span>
      {badge && <span className="menu-badge">{badge}</span>}
    </button>
  )
}
