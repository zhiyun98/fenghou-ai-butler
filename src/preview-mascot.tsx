/* ============================================================
 * 仅开发用：把小助手形象按 皮肤 / 尺寸 / 角色色 铺开，便于肉眼核对造型。
 *
 *   http://127.0.0.1:5180/preview-mascot.html
 *   http://127.0.0.1:5180/preview-mascot.html?theme=dark
 *
 * 截图：FENGHOU_DEV_URL=<上面任一地址> 跑 scripts/shot-dev.cjs
 * （vite 只以 index.html 为构建入口，本页不会进产物。）
 * ============================================================ */
import { createRoot } from 'react-dom/client'
import { MASCOT_SKINS, RobotMascot, type MascotSkinId } from './RobotMascot'
import './styles.css'
import './effects.css'
import './robot.css'

const theme = new URLSearchParams(location.search).get('theme') === 'dark' ? 'dark' : 'light'
document.documentElement.dataset.theme = theme

const SIZES = [128, 88, 56, 44, 34, 30, 18]
const ACCENTS = ['#2f6bff', '#16a34a', '#7a5af8', '#d97706', '#0891b2', '#e11d63']

function Tile({ skin, size, accent }: { skin: MascotSkinId; size: number; accent: string }) {
  return (
    <div className="pv-tile" style={{ ['--robot-accent' as string]: accent }}>
      <RobotMascot skin={skin} size={size} />
      <span>{size}</span>
    </div>
  )
}

function App() {
  return (
    <div className="pv">
      <section>
        <h2>大图核对（256px，看细节用）</h2>
        <div className="pv-row">
          {MASCOT_SKINS.map((s) => <Tile key={s.id} skin={s.id} size={256} accent="#2f6bff" />)}
        </div>
      </section>
      {MASCOT_SKINS.map((s) => (
        <section key={s.id}>
          <h2>{s.name} · {s.desc}</h2>
          <div className="pv-row">
            {SIZES.map((n) => <Tile key={n} skin={s.id} size={n} accent="#2f6bff" />)}
          </div>
          <div className="pv-row" style={{ marginTop: 10 }}>
            {ACCENTS.map((c) => <Tile key={c} skin={s.id} size={56} accent={c} />)}
          </div>
        </section>
      ))}
      <section>
        <h2>皮肤选择器实际样式（设置面板里的样子）</h2>
        <div className="pv-row">
          {MASCOT_SKINS.map((s, i) => (
            <div
              key={s.id}
              className={`robot-skin${i === 0 ? ' active' : ''}`}
              style={{
                ['--robot-accent' as string]: '#2f6bff',
                ['--robot-accent-soft' as string]: 'color-mix(in srgb, #2f6bff 14%, transparent)',
              }}
            >
              <span className="robot-skin-art"><RobotMascot size={40} skin={s.id} /></span>
              <span className="robot-skin-name">{s.name}</span>
            </div>
          ))}
          <div
            className="robot-skin"
            style={{ ['--robot-accent' as string]: '#2f6bff' }}
          >
            <span className="robot-skin-art"><span className="robot-skin-plus">+</span></span>
            <span className="robot-skin-name">自定义</span>
          </div>
        </div>
      </section>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
