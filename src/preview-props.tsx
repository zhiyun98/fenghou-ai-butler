/* ============================================================
 * 仅开发用：12 个职业道具逐个大图核对。
 *
 *   http://127.0.0.1:5181/preview-props.html
 *   http://127.0.0.1:5181/preview-props.html?theme=dark
 *
 * 为什么单独一页：3D 每实例占一个 WebGL 上下文（Chromium 上限约 16），
 * 12 个职业全铺出来再叠上 preview-mascot 的量就会超限
 * （表现为部分实例空白 / 截图报 UnknownVizError）。
 * 所以道具核对独立成页，一次只放 12 个。
 * ============================================================ */
import { createRoot } from 'react-dom/client'
import { RobotAvatar } from './RobotAvatar'
import { professionsByGroup } from './robot-professions'
import './styles.css'
import './effects.css'
import './robot.css'

const q = new URLSearchParams(location.search)
document.documentElement.dataset.theme = q.get('theme') === 'dark' ? 'dark' : 'light'

function App() {
  return (
    <div className="pv">
      {professionsByGroup().map(({ group, label, items }) => (
        <section key={group}>
          <h2>{label}</h2>
          <div className="pv-row">
            {items.map((p) => (
              <div className="pv-tile" key={p.id} style={{ ['--robot-accent' as string]: p.accent }}>
                <RobotAvatar
                  size={280}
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
        </section>
      ))}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
