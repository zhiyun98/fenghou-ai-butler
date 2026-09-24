/* ============================================================
 * 小助手形象的统一入口
 * ------------------------------------------------------------
 * 三选一，优先级从上到下：
 *   1. 自定义图片（用户自己传的，永远优先）
 *   2. 3D 引擎（RobotAvatar，three.js 渲染的开源模型）
 *   3. 矢量皮肤（RobotMascot，原有 SVG，留作兜底 / 无 WebGL 环境）
 *
 * 这样调用方只认一个组件，换形象实现不用动界面代码。
 * ============================================================ */
import { RobotAvatar, type RobotPose } from './RobotAvatar'
import { RobotMascot, type MascotSkinId } from './RobotMascot'

export type FigureEngine = '3d' | 'vector'

interface Props {
  size: number
  engine?: FigureEngine
  skin?: MascotSkinId
  avatar?: string
  /** 主题色：3D 形象的关节部件与眼睛辉光跟着它换 */
  accent?: string
  pose?: RobotPose
  focus?: 'bust' | 'full'
  /** 小图标 / 静态场景传 false，只渲染一帧，省掉每秒 60 次重绘 */
  animated?: boolean
  /** 脚下全息光环（仅全身像有效），默认开 */
  ring?: boolean
  /** 悬浮呼吸，默认开 */
  float?: boolean
  /** 展示角度（度），0 = 正脸 */
  yawDeg?: number
}

export function RobotFigure({
  size,
  engine = '3d',
  skin = 'astro',
  avatar = '',
  accent = '#2f6bff',
  pose = 'idle',
  focus = 'bust',
  animated = false,
  ring,
  float,
  yawDeg = 0,
}: Props) {
  // 自定义图片与矢量模式都走 RobotMascot（它内部已处理 avatar 的渲染）
  if (engine === 'vector' || avatar) {
    return <RobotMascot size={size} skin={skin} avatar={avatar} />
  }
  return (
    <RobotAvatar
      size={size}
      accent={accent}
      pose={pose}
      focus={focus}
      animated={animated}
      ring={ring}
      float={float}
      yawDeg={yawDeg}
    />
  )
}
