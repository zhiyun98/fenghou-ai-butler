/* ============================================================
 * 小助手形象（SVG 皮肤）
 * ------------------------------------------------------------
 * 造型参考「宇航员机器人」：亮面头盔 + 猫耳 + 深色面罩 + 发光竖瞳 +
 * 胸前控制面板 + 举小旗。
 *
 * 为什么用矢量自绘，而不是引一张位图 / 第三方开源形象：
 *   1) 要跟随 --robot-accent 换色（每个角色一套配色），位图做不到；
 *   2) 要会动（悬浮 / 眨眼 / 辉光呼吸），矢量才能按部件驱动；
 *   3) 零新增依赖、零外链请求 —— 本应用 CSP 是 img-src 'self' data: blob:，
 *      外链图片本来就会被拦；
 *   4) 不掺入第三方素材的授权问题（要商用，这点必须干净）。
 *
 * 想换外部形象（开源素材 / 自己出的图）：设置里上传即可，会转成 data URL
 * 存进本地配置（见 RobotCompanion 的 changeAvatar）。
 * ============================================================ */

export type MascotSkinId = 'astro' | 'pilot'

export interface MascotSkin {
  id: MascotSkinId
  name: string
  desc: string
}

export const MASCOT_SKINS: MascotSkin[] = [
  { id: 'astro', name: '星际喵', desc: '宇航头盔 · 猫耳 · 举旗' },
  { id: 'pilot', name: '先锋号', desc: '头盔 · 天线 · 轻装' },
]

/** 按尺寸决定画到哪一层，避免小头像里塞进糊成一团的细节。 */
const BUST_MIN = 32 // 到这个尺寸才画躯干 / 手臂 / 胸板
const FLAG_MIN = 52 // 到这个尺寸才画旗子

interface Props {
  size?: number
  skin?: MascotSkinId
  /** 自定义形象（data URL）。给了就直接渲染图片，忽略皮肤。 */
  avatar?: string
}

/** 渐变与滤镜。同皮肤实例共用同一套 id 且定义完全一致，重复无副作用。 */
function MascotDefs({ p }: { p: string }) {
  return (
    <defs>
      <linearGradient id={`${p}-shell`} x1="0.22" y1="0" x2="0.82" y2="1">
        <stop offset="0%" stopColor="#ffffff" />
        <stop offset="46%" stopColor="#f1f5fa" />
        <stop offset="100%" stopColor="#c9d5e3" />
      </linearGradient>
      <linearGradient id={`${p}-edge`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#e7eef6" />
        <stop offset="100%" stopColor="#aebbcb" />
      </linearGradient>
      <linearGradient id={`${p}-visor`} x1="0.1" y1="0" x2="0.75" y2="1">
        <stop offset="0%" stopColor="#0a0f16" />
        <stop offset="52%" stopColor="#141f2b" />
        <stop offset="100%" stopColor="#26343f" />
      </linearGradient>
      <linearGradient id={`${p}-suit`} x1="0.2" y1="0" x2="0.8" y2="1">
        <stop offset="0%" stopColor="#fdfefe" />
        <stop offset="58%" stopColor="#eaf0f7" />
        <stop offset="100%" stopColor="#cfd9e5" />
      </linearGradient>
      <linearGradient id={`${p}-panel`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#c3cfdd" />
        <stop offset="100%" stopColor="#94a3b6" />
      </linearGradient>
      <linearGradient id={`${p}-flag`} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#6a95ff" />
        <stop offset="100%" stopColor="#2b57d8" />
      </linearGradient>
      <radialGradient id={`${p}-shadow`} cx="0.5" cy="0.5" r="0.5">
        <stop offset="0%" stopColor="#0f172a" stopOpacity="0.34" />
        <stop offset="100%" stopColor="#0f172a" stopOpacity="0" />
      </radialGradient>
      {/* 竖瞳外发光 */}
      <filter id={`${p}-glow`} x="-90%" y="-90%" width="280%" height="280%">
        <feGaussianBlur stdDeviation="3.2" />
      </filter>
    </defs>
  )
}

/** 猫耳：先画耳再画头盔，耳根就被头盔盖住，接缝自然。 */
function CatEars({ p }: { p: string }) {
  const outer = 'M 41 32 Q 33 15 29 5 Q 48 12 58 20 Q 50 26 41 32 Z'
  const inner = 'M 41 28 Q 36 16 33 10 Q 45 15 52 20 Q 46 24 41 28 Z'
  return (
    <>
      <path d={outer} fill={`url(#${p}-shell)`} stroke={`url(#${p}-edge)`} strokeWidth="1.2" strokeLinejoin="round" />
      <path d={inner} fill="#c6d3e2" opacity="0.9" />
      <g transform="translate(128 0) scale(-1 1)">
        <path d={outer} fill={`url(#${p}-shell)`} stroke={`url(#${p}-edge)`} strokeWidth="1.2" strokeLinejoin="round" />
        <path d={inner} fill="#c6d3e2" opacity="0.9" />
      </g>
    </>
  )
}

export function RobotMascot({ size = 34, skin = 'astro', avatar }: Props) {
  /* 自定义形象：直接渲染图片（CSP 允许 data: / blob: / self） */
  if (avatar) {
    return (
      <img
        className="robot-mascot robot-mascot-img"
        src={avatar}
        alt=""
        width={size}
        height={size}
        style={{ width: size, height: size }}
      />
    )
  }

  const p = `fhrm-${skin}`
  const bust = size >= BUST_MIN
  const flag = skin === 'astro' && size >= FLAG_MIN
  // 只画头时收窄画布，否则头像在方框里会显得又小又偏
  const viewBox = bust ? '0 0 128 128' : '18 0 92 92'

  return (
    <svg
      className={`robot-mascot skin-${skin}`}
      width={size}
      height={size}
      viewBox={viewBox}
      aria-hidden="true"
    >
      <MascotDefs p={p} />

      {bust && (
        <ellipse className="rm-shadow" cx="64" cy="123" rx="29" ry="5" fill={`url(#${p}-shadow)`} />
      )}

      <g className="rm-body">
        {/* 旗子（画在最下层，随后躯干与手叠上去，形成「手握旗杆」）。
            杆贴着头盔左侧外沿走（x=24，头盔最左 28），旗面再往左展开，
            否则一定被头盔或耳舱吃掉。 */}
        {flag && (
          <g className="rm-flag">
            <rect x="22.4" y="52" width="3.2" height="64" rx="1.6" fill="#b6c2d0" />
            <rect x="2" y="61" width="22" height="17" rx="3.5" fill={`url(#${p}-flag)`} />
            {/* 折痕 + 上缘高光：不加这两笔，纯色圆角矩形会读成一块牌子 */}
            <path d="M 10 62 V 77" stroke="#ffffff" strokeOpacity="0.22" strokeWidth="1.2" />
            <path d="M 4.2 64.5 H 21.6" stroke="#ffffff" strokeOpacity="0.34" strokeWidth="1.5" strokeLinecap="round" />
          </g>
        )}

        {bust && (
          <>
            {/* 手臂：双描边（先深后浅）保证在白底上看得见，末端补圆形手掌，
                否则只是一根从躯干斜出去的小鳍，读不出「手」 */}
            <g className="rm-arms">
              {(() => {
                const hand = flag ? { x: 27, y: 106 } : { x: 37, y: 110 }
                return (
                  <>
                    <path d={`M 48 97 L ${hand.x} ${hand.y}`} stroke="#c6d2e0" strokeWidth="14" strokeLinecap="round" fill="none" />
                    <path d={`M 48 97 L ${hand.x} ${hand.y}`} stroke="#eef3f9" strokeWidth="11" strokeLinecap="round" fill="none" />
                    <circle cx={hand.x} cy={hand.y} r="6" fill="#eef3f9" stroke="#c6d2e0" strokeWidth="1.3" />
                  </>
                )
              })()}
              <path d="M 80 97 L 92 109" stroke="#c6d2e0" strokeWidth="14" strokeLinecap="round" fill="none" />
              <path d="M 80 97 L 92 109" stroke="#eef3f9" strokeWidth="11" strokeLinecap="round" fill="none" />
              <circle cx="92" cy="109" r="6" fill="#eef3f9" stroke="#c6d2e0" strokeWidth="1.3" />
            </g>
            {/* 躯干 */}
            <path
              className="rm-torso"
              d="M 49 93 Q 44 93 43 99 L 41 113 Q 40 121 47 121 L 81 121 Q 88 121 87 113 L 85 99 Q 84 93 79 93 Z"
              fill={`url(#${p}-suit)`}
              stroke={`url(#${p}-edge)`}
              strokeWidth="1.1"
            />
            {/* 胸前控制面板 */}
            <g className="rm-panel">
              <rect x="53" y="97" width="22" height="16" rx="4.5" fill={`url(#${p}-panel)`} stroke="#ffffff" strokeOpacity="0.55" strokeWidth="0.8" />
              <circle cx="58.5" cy="102.5" r="1.9" fill="#eef3f9" />
              <circle cx="63.5" cy="102.5" r="1.9" fill="#eef3f9" />
              <circle className="rm-led" cx="68.5" cy="102.5" r="1.9" />
              <rect x="57" y="107.5" width="15" height="2.6" rx="1.3" fill="#eef3f9" opacity="0.85" />
            </g>
          </>
        )}

        <g className="rm-head">
          {/* 颈环（顶段会被头盔盖住） */}
          <rect x="53" y="80" width="22" height="12" rx="5" fill={`url(#${p}-edge)`} />

          {/* 侧耳舱：对齐头盔中线(y=50)，并给旗杆让出下方空间 */}
          {bust && (
            <g className="rm-pods">
              <rect x="20" y="36" width="13" height="24" rx="6.5" fill={`url(#${p}-edge)`} />
              <rect x="95" y="36" width="13" height="24" rx="6.5" fill={`url(#${p}-edge)`} />
              <circle className="rm-led" cx="26.5" cy="48" r="3" />
              <circle className="rm-led" cx="101.5" cy="48" r="3" />
            </g>
          )}

          {skin === 'astro' ? (
            <CatEars p={p} />
          ) : (
            <g className="rm-antenna">
              <rect x="62.6" y="8" width="2.8" height="10" rx="1.4" fill="#b6c2d0" />
              <circle cx="64" cy="6.5" r="4" fill={`url(#${p}-shell)`} stroke={`url(#${p}-edge)`} strokeWidth="1" />
              <circle className="rm-led" cx="64" cy="6.5" r="1.9" />
            </g>
          )}

          {/* 头盔 */}
          <circle className="rm-helmet" cx="64" cy="50" r="36" fill={`url(#${p}-shell)`} stroke={`url(#${p}-edge)`} strokeWidth="1.2" />
          {/* 高光（画在面罩之前，越界部分会被面罩盖掉） */}
          <ellipse className="rm-spec" cx="49" cy="26" rx="14" ry="6.4" fill="#ffffff" opacity="0.82" transform="rotate(-24 49 26)" />
          <ellipse className="rm-spec" cx="66" cy="20" rx="5.2" ry="2.5" fill="#ffffff" opacity="0.6" transform="rotate(-24 66 20)" />

          {/* 面罩 */}
          <rect className="rm-visor" x="36" y="31" width="56" height="39" rx="19" fill={`url(#${p}-visor)`} />
          <path d="M 45 39 Q 62 30 83 37" stroke="#ffffff" strokeOpacity="0.15" strokeWidth="3" fill="none" strokeLinecap="round" />

          {/* 竖瞳（外发光 + 实心 + 一点反光） */}
          <g className="rm-eyes">
            <g filter={`url(#${p}-glow)`} opacity="0.85">
              <rect x="49.5" y="40.5" width="9" height="19" rx="4.5" className="rm-eye-core" />
              <rect x="69.5" y="40.5" width="9" height="19" rx="4.5" className="rm-eye-core" />
            </g>
            <rect x="50.5" y="42" width="7" height="17" rx="3.5" className="rm-eye-core" />
            <rect x="70.5" y="42" width="7" height="17" rx="3.5" className="rm-eye-core" />
            <rect x="52" y="44" width="2.4" height="6" rx="1.2" fill="#ffffff" opacity="0.55" />
            <rect x="72" y="44" width="2.4" height="6" rx="1.2" fill="#ffffff" opacity="0.55" />
          </g>
        </g>
      </g>
    </svg>
  )
}
