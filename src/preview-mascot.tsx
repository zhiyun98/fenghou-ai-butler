/* ============================================================
 * 仅开发用：把小助手形象按 尺寸 / 角色色 / 状态 铺开，便于肉眼核对造型。
 *
 *   http://127.0.0.1:5181/preview-mascot.html
 *   http://127.0.0.1:5181/preview-mascot.html?theme=dark
 *
 * 截图：FENGHOU_DEV_URL=<上面任一地址> 跑 scripts/shot-dev.cjs
 * （vite 只以 index.html 为构建入口，本页不会进产物。）
 *
 * 注意：3D 引擎每个实例占一个 WebGL 上下文，Chromium 上限约 16 个，
 * 所以这一页刻意控制数量，别往这儿一次铺几十个 RobotAvatar。
 * ============================================================ */
import { createRoot } from 'react-dom/client'
import { MASCOT_SKINS, RobotMascot, type MascotSkinId } from './RobotMascot'
import { RobotAvatar, type RobotPose } from './RobotAvatar'
import { professionsByGroup } from './robot-professions'
import './styles.css'
import './effects.css'
import './robot.css'

const q = new URLSearchParams(location.search)
const theme = q.get('theme') === 'dark' ? 'dark' : 'light'
document.documentElement.dataset.theme = theme
const ACCENT = q.get('accent') || '#2f6bff'

const ACCENTS = ['#2f6bff', '#7a5af8', '#0891b2']
const POSES: RobotPose[] = ['idle', 'greeting', 'happy', 'thinking']

function Tile3D({
  size,
  accent,
  pose = 'idle',
  animated = false,
  yawDeg = 0,
  focus = 'full',
  ring,
  float,
  professionId,
  label,
}: {
  size: number
  accent: string
  pose?: RobotPose
  animated?: boolean
  yawDeg?: number
  focus?: 'bust' | 'full'
  ring?: boolean
  float?: boolean
  professionId?: string
  label?: string
}) {
  return (
    <div className="pv-tile" style={{ ['--robot-accent' as string]: accent }}>
      <RobotAvatar
        size={size}
        accent={accent}
        pose={pose}
        animated={animated}
        yawDeg={yawDeg}
        focus={focus}
        ring={ring}
        float={float}
        professionId={professionId}
      />
      <span>{label ?? size}</span>
    </div>
  )
}

function App() {
  return (
    <div className="pv">
      <section>
        <h2>主形象 · 全身（大图，看材质与光环）</h2>
        <div className="pv-row">
          <Tile3D size={380} accent={ACCENT} animated label="全身 · 悬浮+光环" />
          <Tile3D size={380} accent={ACCENT} yawDeg={-22} animated label="全身 · 侧 22°" />
        </div>
      </section>

      <section>
        <h2>角色主题色（关节与眼睛辉光跟着换）</h2>
        <div className="pv-row">
          {ACCENTS.map((c) => (
            <Tile3D key={c} size={200} accent={c} animated label={c} />
          ))}
        </div>
      </section>

      <section>
        <h2>全身像的实际投放尺寸（悬浮气泡 / 欢迎区都要看）</h2>
        <div className="pv-row">
          <Tile3D size={200} accent={ACCENT} animated label="200" />
          <Tile3D size={130} accent={ACCENT} animated label="130" />
          <Tile3D size={92} accent={ACCENT} animated label="92 启动器" />
          <Tile3D size={72} accent={ACCENT} animated label="72" />
        </div>
      </section>

      <section>
        <h2>胸像（头部头像 / 消息小头像用）</h2>
        <div className="pv-row">
          <Tile3D size={96} accent={ACCENT} focus="bust" animated label="bust 96" />
          <Tile3D size={44} accent={ACCENT} focus="bust" animated label="bust 44" />
          <Tile3D size={30} accent={ACCENT} focus="bust" animated label="bust 30" />
          <Tile3D size={22} accent={ACCENT} focus="bust" animated label="bust 22" />
        </div>
      </section>

      <section>
        <h2>状态（idle / greeting / happy / thinking）</h2>
        <div className="pv-row">
          {POSES.map((p) => (
            <Tile3D key={p} size={150} accent={ACCENT} pose={p} animated label={p} />
          ))}
        </div>
      </section>

      {/* 工作态专项：Agent 在执行阶段的三种动作。
          与情绪态分区展示，因为这组要回答的是「它到底在不在做事」。 */}
      <section>
        <h2>工作态动作（working / reading / waiting）</h2>
        <div className="pv-row">
          <Tile3D size={220} accent={ACCENT} pose="working" animated label="working 处理事务" />
          <Tile3D size={220} accent={ACCENT} pose="reading" animated label="reading 读资料" />
          <Tile3D size={220} accent={ACCENT} pose="waiting" animated label="waiting 等回执" />
          <Tile3D size={220} accent={ACCENT} pose="waiting" animated yawDeg={-26} label="waiting 侧 26°" />
        </div>
      </section>

      <section>
        <h2>旧矢量皮肤（兜底方案，无 WebGL 时用）</h2>
        <div className="pv-row">
          {MASCOT_SKINS.map((s: { id: MascotSkinId; name: string; desc: string }) => (
            <div className="pv-tile" key={s.id} style={{ ['--robot-accent' as string]: ACCENT }}>
              <RobotMascot skin={s.id} size={72} />
              <span>{s.name}</span>
            </div>
          ))}
        </div>
      </section>

      {/* 行业形象：同一只形象按职业换点缀色。
          ⚠️ 3D 实例逐个占 WebGL 上下文（Chromium 上限约 16），
          所以这里用 size=130 的中等档，且一次只铺一组（每组 3 个），
          累计不超过 12 个 → 连同上面各区块的总量仍在安全线内。 */}
      <section>
        <h2>行业形象 · 全 12 职（同一只形象，换点缀色 + 职业道具）</h2>
        {professionsByGroup().map(({ group, label, items }) => (
          <div key={group} style={{ marginBottom: 18 }}>
            <h3 style={{ margin: '0 0 8px', fontSize: 12, opacity: 0.7 }}>{label}</h3>
            <div className="pv-row">
              {items.map((p) => (
                <div className="pv-tile" key={p.id} style={{ ['--robot-accent' as string]: p.accent }}>
                  <RobotAvatar
                    size={130}
                    accent={p.accent}
                    pose={p.pose ?? 'idle'}
                    animated
                    focus="full"
                    professionId={p.id}
                  />
                  <span>
                    <b style={{ color: p.accent }}>{p.badge}</b> {p.name}
                    <br />
                    <small style={{ opacity: 0.6 }}>{p.props.map((x) => x.name).join(' / ')}</small>
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </section>

      {/* 职业道具特写：只在全身大图上才看得清手里拿的是什么。
          ⚠️ 这一页 3D 实例已经很多（Chromium 上限约 16 个 WebGL 上下文），
          所以这里**只留 3 个**做代表核对，其余职业靠上面 12 职那排看整体。
          想看更多道具请用 ?props=1 那套单独页面（见 preview-props）。 */}
      <section>
        <h2>职业道具 · 特写（道具挂在手部 pivot，挥手时随身动）</h2>
        <div className="pv-row">
          {['student', 'accountant', 'developer'].map((id) => {
            const p = professionsByGroup().flatMap((g) => g.items).find((x) => x.id === id)!
            return (
              <Tile3D
                key={id}
                size={240}
                accent={p.accent}
                pose={p.pose ?? 'idle'}
                animated
                professionId={id}
                label={p.name}
              />
            )
          })}
        </div>
      </section>

      {/* 思考特效专项：thinking 姿态 + 头顶全息 */}
      <section>
        <h2>思考特效（thinking 姿态 · 头顶全息轨道 + 数据点）</h2>
        <div className="pv-row">
          <Tile3D size={260} accent={ACCENT} pose="thinking" animated label="thinking 全身" />
          <Tile3D size={260} accent={ACCENT} pose="thinking" animated yawDeg={-26} label="thinking 侧 26°" />
          <Tile3D size={260} accent="#0f766e" pose="thinking" animated label="thinking 换色" />
          <Tile3D size={150} accent={ACCENT} pose="thinking" animated focus="bust" label="thinking 胸像" />
        </div>
      </section>

      {/* 行业形象在真实投放尺寸下的可辨识度 —— 22px 还能不能看出职业色 */}
      <section>
        <h2>行业形象 · 小尺寸可辨识度（bust，菜单 / 头像位）</h2>
        <div className="pv-row">
          {professionsByGroup()[0].items.map((p) => (
            <div key={p.id} style={{ textAlign: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, justifyContent: 'center' }}>
                {[96, 44, 22].map((s) => (
                  <div key={s} className="pv-tile" style={{ ['--robot-accent' as string]: p.accent, padding: 4 }}>
                    <RobotAvatar size={s} accent={p.accent} animated focus="bust" />
                  </div>
                ))}
              </div>
              <span style={{ fontSize: 11, opacity: 0.7 }}>{p.name}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
