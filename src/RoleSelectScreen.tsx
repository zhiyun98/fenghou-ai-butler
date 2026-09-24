import { useEffect, useState } from 'react'
import { IconInfo } from './icons'

/* ============================================================
 * 注册成功后 · 先选行业角色
 *
 * 用户选完行业角色，机器人助手才按这个角色换人格与形象。
 *
 * ⚠️ 这一步只做「选择 + 落盘」：
 *   - 角色数据来自后台（app/industry-roles.cjs），这里不写死任何角色；
 *   - `figure` 是形象标识，**助手具体长什么样由后续的样式设计决定**，
 *     这里只用后端给的 color / badge 做最朴素的占位，不做视觉发挥。
 *
 * 兜底很重要：这个界面是「进主界面前的一步」，一旦它挂了，
 * 用户就进不去应用了。所以读取失败必须给出**可继续**的出路，而不是死在那里。
 * ============================================================ */

export interface IndustryRole {
  id: string
  industry: string
  role: string
  assistant: {
    figure: string
    name: string
    badge: string
    color: string
    desc: string
    prompt?: string
  }
}

export function RoleSelectScreen({ onDone }: { onDone: (role: IndustryRole) => void }) {
  const api = window.fenghou
  const [roles, setRoles] = useState<IndustryRole[] | null>(null)
  const [picking, setPicking] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    if (!api || typeof api.industryRoleList !== 'function') {
      setErr('当前环境不支持行业角色，可直接继续。')
      setRoles([])
      return
    }
    api
      .industryRoleList()
      .then((list) => setRoles(Array.isArray(list) ? (list as IndustryRole[]) : []))
      .catch((e) => {
        setErr(e instanceof Error ? e.message : String(e))
        setRoles([])
      })
  }, [api])

  const choose = async (role: IndustryRole) => {
    if (picking) return
    setErr(null)
    setPicking(role.id)
    try {
      const r = await api!.industryRoleSelect(role.id)
      if (!r || r.ok === false) {
        setErr((r && r.message) || '选择失败，请重试')
        setPicking(null)
        return
      }
      onDone(role)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      setPicking(null)
    }
  }

  return (
    <div className="auth-screen role-select-screen">
      <div className="auth-card role-select-card">
        <div className="auth-brand">
          <div className="auth-mark">风</div>
          <div>
            <div className="auth-name">风候</div>
            <div className="auth-sub">AI 智能体管家</div>
          </div>
        </div>

        <div className="role-select-title">先选一个身份</div>
        <div className="role-select-sub">
          助手会按这个身份换人格与形象。以后可以在设置里随时更换。
        </div>

        {err && <div className="test-result err">{err}</div>}

        {roles === null && !err && <div className="auth-loading">正在读取可选角色…</div>}

        {roles !== null && roles.length > 0 && (
          <div className="role-grid">
            {roles.map((r) => (
              <button
                key={r.id}
                type="button"
                className={`role-card ${picking === r.id ? 'active' : ''}`}
                data-role-id={r.id}
                disabled={Boolean(picking)}
                onClick={() => void choose(r)}
              >
                <span
                  className="role-figure"
                  style={{ background: r.assistant.color }}
                  aria-hidden="true"
                >
                  {r.assistant.badge}
                </span>
                <span className="role-meta">
                  <span className="role-industry">{r.industry}</span>
                  <span className="role-name">{r.role}</span>
                  <span className="role-desc">{r.assistant.desc}</span>
                </span>
              </button>
            ))}
          </div>
        )}

        {roles !== null && roles.length === 0 && (
          <button className="send-btn auth-submit" type="button" onClick={() => onDone({ id: '', industry: '', role: '', assistant: { figure: 'assistant', name: '小候', badge: '通', color: '#2f6bff', desc: '' } })}>
            直接进入
          </button>
        )}

        <div className="auth-note">
          <span className="auth-note-icon">
            <IconInfo size={14} />
          </span>
          <div className="auth-note-body">
            这一步只影响助手的人格与形象，不改动你的任何数据。
          </div>
        </div>
      </div>
    </div>
  )
}
