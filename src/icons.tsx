/* ============================================================
 * 图标库
 *
 * 全部为内联 SVG，不引入任何图标依赖（图标库动辄几百 KB，
 * 且许可证各异，为一个客户端引进来不划算）。
 *
 * 统一约规：
 *   - 24×24 网格、描边式、`currentColor`
 *   - 颜色由父级 color 决定，因此深浅主题自动适配，无需两套图标
 *   - 默认 16px；按钮里用 16，菜单里用 18，空态用 28
 * ============================================================ */

import type { ReactNode } from 'react'

export interface IconProps {
  size?: number
  className?: string
  strokeWidth?: number
}

function make(node: ReactNode) {
  return function Icon({ size = 16, className, strokeWidth = 1.8 }: IconProps) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden="true"
        focusable="false"
      >
        {node}
      </svg>
    )
  }
}

/* ---------------- 布局与导航 ---------------- */

export const IconPanelLeft = make(
  <>
    <rect x="3" y="3" width="18" height="18" rx="2.5" />
    <path d="M9.5 3v18" />
  </>,
)

export const IconChevronDown = make(<path d="m6 9 6 6 6-6" />)

export const IconChevronRight = make(<path d="m9 6 6 6-6 6" />)

export const IconArrowUp = make(
  <>
    <path d="M12 19V5" />
    <path d="m5 12 7-7 7 7" />
  </>,
)

/* ---------------- 会话 ---------------- */

export const IconMessage = make(
  <path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z" />,
)

export const IconPlus = make(
  <>
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </>,
)

export const IconPencil = make(
  <>
    <path d="M17 3.5a2.6 2.6 0 0 1 3.7 3.7L7.8 20.1 2.5 21.5l1.4-5.3Z" />
    <path d="m15.5 5 3.5 3.5" />
  </>,
)

export const IconTrash = make(
  <>
    <path d="M3.5 6h17" />
    <path d="M8.5 6V4.2A1.2 1.2 0 0 1 9.7 3h4.6a1.2 1.2 0 0 1 1.2 1.2V6" />
    <path d="M18.5 6 17.7 19.8A2 2 0 0 1 15.7 21.6h-7.4A2 2 0 0 1 6.3 19.8L5.5 6" />
  </>,
)

export const IconSearch = make(
  <>
    <circle cx="11" cy="11" r="7" />
    <path d="m20.5 20.5-4.2-4.2" />
  </>,
)

export const IconX = make(
  <>
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  </>,
)

export const IconCheck = make(<path d="M20 6 9 17l-5-5" />)

/* ---------------- 智能体与资料 ---------------- */

export const IconSparkles = make(
  <>
    <path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z" />
    <path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8Z" />
  </>,
)

export const IconFolder = make(
  <path d="M3 7a2 2 0 0 1 2-2h3.6l2 3H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />,
)

export const IconFolderOpen = make(
  <>
    <path d="M3 7a2 2 0 0 1 2-2h3.6l2 3H19a2 2 0 0 1 2 2v1" />
    <path d="M3 9.5h17.2a1.4 1.4 0 0 1 1.35 1.78l-1.6 6.4A2 2 0 0 1 18 19.2H5a2 2 0 0 1-2-2Z" />
  </>,
)

export const IconFile = make(
  <>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
    <path d="M14 3v5h5" />
  </>,
)

export const IconFileText = make(
  <>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
    <path d="M14 3v5h5" />
    <path d="M9 13h6" />
    <path d="M9 17h4" />
  </>,
)

export const IconFilePlus = make(
  <>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
    <path d="M14 3v5h5" />
    <path d="M12 12.5v5" />
    <path d="M9.5 15h5" />
  </>,
)

export const IconDatabase = make(
  <>
    <ellipse cx="12" cy="6" rx="8" ry="3" />
    <path d="M4 6v6c0 1.66 3.58 3 8 3s8-1.34 8-3V6" />
    <path d="M4 12v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6" />
  </>,
)

export const IconRefresh = make(
  <>
    <path d="M20.5 12a8.5 8.5 0 0 1-14.6 5.9" />
    <path d="M3.5 12a8.5 8.5 0 0 1 14.6-5.9" />
    <path d="M18.4 2.6v4.2h-4.2" />
    <path d="M5.6 21.4v-4.2h4.2" />
  </>,
)

export const IconUndo = make(
  <>
    <path d="M3.5 8.5v5.6h5.6" />
    <path d="M3.9 13.6A8.6 8.6 0 1 0 6 6.9L3.5 8.7" />
  </>,
)

/* ---------------- 功能入口 ---------------- */

export const IconSliders = make(
  <>
    <path d="M4 7h8" />
    <path d="M17 7h3" />
    <path d="M4 12h3" />
    <path d="M12 12h8" />
    <path d="M4 17h9" />
    <path d="M18 17h2" />
    <circle cx="14.5" cy="7" r="2" />
    <circle cx="9.5" cy="12" r="2" />
    <circle cx="15.5" cy="17" r="2" />
  </>,
)

export const IconSmartphone = make(
  <>
    <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
    <path d="M11 18.5h2" />
  </>,
)

export const IconKey = make(
  <>
    <circle cx="7.8" cy="15.7" r="4.3" />
    <path d="m10.9 12.6 8.1-8.1" />
    <path d="m16.5 5 2.5 2.5" />
    <path d="m14 7.5 2.5 2.5" />
  </>,
)

export const IconLogOut = make(
  <>
    <path d="M9.5 21H5.5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <path d="m16 16.5 4.5-4.5L16 7.5" />
    <path d="M20.5 12H9.5" />
  </>,
)

export const IconUser = make(
  <>
    <circle cx="12" cy="8" r="4" />
    <path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" />
  </>,
)

/* ---------------- 外观 ---------------- */

export const IconSun = make(
  <>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2.5v2" />
    <path d="M12 19.5v2" />
    <path d="M4.9 4.9 6.3 6.3" />
    <path d="m17.7 17.7 1.4 1.4" />
    <path d="M2.5 12h2" />
    <path d="M19.5 12h2" />
    <path d="m4.9 19.1 1.4-1.4" />
    <path d="m17.7 6.3 1.4-1.4" />
  </>,
)

export const IconMoon = make(
  <path d="M20.5 14.2A8.6 8.6 0 1 1 9.8 3.5a6.8 6.8 0 0 0 10.7 10.7Z" />,
)

export const IconMonitor = make(
  <>
    <rect x="2.5" y="3.5" width="19" height="13" rx="2" />
    <path d="M8.5 20.5h7" />
    <path d="M12 16.5v4" />
  </>,
)

/* ---------------- 状态 ---------------- */

export const IconStop = make(<rect x="6.5" y="6.5" width="11" height="11" rx="2" />)

export const IconAlert = make(
  <>
    <path d="M10.3 4 2.2 18a2 2 0 0 0 1.7 3h16.2a2 2 0 0 0 1.7-3L13.7 4a2 2 0 0 0-3.4 0Z" />
    <path d="M12 9.5v4" />
    <path d="M12 17.2h.01" />
  </>,
)

export const IconInfo = make(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v5" />
    <path d="M12 8h.01" />
  </>,
)

/* ---------------- 列表操作 ---------------- */

/* 「⋯」更多操作。注意：make() 默认 fill="none"，实心圆点必须显式覆盖，
   否则三个点会变成三个空心圆（描边渲染）。 */
export const IconMoreHorizontal = make(
  <>
    <circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
    <circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none" />
  </>,
)

export const IconListChecks = make(
  <>
    <path d="m3 16 2 2 4-4" />
    <path d="m3 6 2 2 4-4" />
    <path d="M13 6h8" />
    <path d="M13 16h8" />
    <path d="M13 11h8" />
  </>,
)

export const IconInbox = make(
  <>
    <path d="M22 12h-6l-2 3h-4l-2-3H2" />
    <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
  </>,
)

/* ---------------- 认证与连接 ---------------- */

export const IconLogIn = make(
  <>
    <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
    <path d="m10 17 5-5-5-5" />
    <path d="M15 12H3" />
  </>,
)

export const IconUserPlus = make(
  <>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M19 8v6" />
    <path d="M22 11h-6" />
  </>,
)

export const IconPlug = make(
  <>
    <path d="M12 22v-5" />
    <path d="M9 8V2" />
    <path d="M15 8V2" />
    <path d="M18 8v5a6 6 0 0 1-12 0V8Z" />
  </>,
)

export const IconCpu = make(
  <>
    <rect x="7" y="7" width="10" height="10" rx="2" />
    <path d="M10 2.5v3M14 2.5v3M10 18.5v3M14 18.5v3" />
    <path d="M2.5 10h3M2.5 14h3M18.5 10h3M18.5 14h3" />
  </>,
)

/* ---------------- 多模态能力 ---------------- */

/* 基础图片：相框 + 圆形太阳 + 山形路径，描边即可识别为图像 */
export const IconImage = make(
  <>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
    <circle cx="9" cy="10" r="1.6" />
    <path d="m4 17 5-5 4 4 3-3 4 4" />
  </>,
)

/* 图生图：基础图片 + 右下角一个「+」叠加，提示「在图上再加东西」 */
export const IconImagePlus = make(
  <>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
    <circle cx="9" cy="10" r="1.6" />
    <path d="m4 17 5-5 4 4 3-3 4 4" />
    <path d="M18 7v3" />
    <path d="M16.5 8.5h3" />
  </>,
)

/* 视频：播放器形态。矩形主体 + 三角播放图标，描边足以表达 */
export const IconVideo = make(
  <>
    <rect x="3" y="6" width="13" height="12" rx="2" />
    <path d="m16 10 5-2.5v9L16 14" />
  </>,
)

/* 图生视频：播放器 + 「+」，与图生图保持一致的视觉语言 */
export const IconVideoPlus = make(
  <>
    <rect x="3" y="6" width="13" height="12" rx="2" />
    <path d="m16 10 5-2.5v9L16 14" />
    <path d="M14 7v3" />
    <path d="M12.5 8.5h3" />
  </>,
)

/* 「+」号小圆点：作为能力卡片的选中态指示，比勾选更克制 */
export const IconCheckDot = make(
  <>
    <circle cx="12" cy="12" r="9" fill="currentColor" stroke="none" opacity="0.18" />
    <path d="m8.5 12.5 2.5 2.5 4.5-5" />
  </>,
)

/* 「回形针」：附资料按钮（虽然当前 composer 没有 attach 按钮，
   但留着以后接入「从工作区拖拽附件」时直接可用） */
export const IconPaperclip = make(
  <>
    <path d="M21 11.5 12.2 20.3a5 5 0 0 1-7-7L13.7 4.7a3.5 3.5 0 0 1 5 5L10.2 18.2a2 2 0 0 1-2.8-2.8l8.1-8.1" />
  </>,
)

/* ---------------- 行业速览 ---------------- */

/* 「摊开的书」：行业速览入口（这是该行业该知道的事，不是功能模块） */
export const IconBook = make(
  <>
    <path d="M12 6.5C10.4 5.3 8.6 4.8 6.3 4.8H3.5v12.7h3c2.2 0 3.9.5 5.5 1.7" />
    <path d="M12 6.5c1.6-1.2 3.4-1.7 5.7-1.7h2.8v12.7h-3c-2.2 0-3.9.5-5.5 1.7" />
    <path d="M12 6.5v12.7" />
  </>,
)

/* 「旗标」：关键提醒 / 坑位标记 */
export const IconFlag = make(
  <>
    <path d="M5 21V4.5" />
    <path d="M5 5h11l-1.6 3.2L16 11.5H5" />
  </>,
)

/* 「模板 / 版式」：可套用的骨架 */
export const IconTemplate = make(
  <>
    <rect x="3" y="3.5" width="18" height="17" rx="2.5" />
    <path d="M3 9h18" />
    <path d="M9.5 9v11.5" />
  </>,
)

/* 「字典 / 词条」：术语速查 */
export const IconTerm = make(
  <>
    <path d="M4.5 5.5A2 2 0 0 1 6.5 3.5H19v17H6.5a2 2 0 0 1-2-2z" />
    <path d="M8 7.5h7" />
    <path d="M8 11h5" />
  </>,
)
