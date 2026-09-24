import { useEffect, useRef, useState } from 'react'
import type { AuthStatus, AuthUser } from './AuthScreen'
import type { IndustryRole } from './RoleSelectScreen'
import type { ThemeMode } from './theme'
import {
  IconCheck,
  IconChevronDown,
  IconCpu,
  IconKey,
  IconListChecks,
  IconLogOut,
  IconMonitor,
  IconMoon,
  IconSliders,
  IconSmartphone,
  IconSun,
  IconUserPlus,
} from './icons'

/* ============================================================
 * 左下角用户区
 *
 * 把原先散在顶栏的设置、远控等入口统一收进来：点用户才展开，
 * 平时只占一行，界面干净得多。
 *
 * 外观切换放在这里而不是顶栏：它是三态（浅色/深色/跟随系统），
 * 顶栏一个图标按钮表达不了三态，放菜单里用分段控件最清楚。
 * ============================================================ */

export function UserDock({
  user,
  localOnly,
  modelLine,
  keyState,
  channelOn,
  themeMode,
  onThemeChange,
  onOpenSettings,
  onOpenChannel,
  onOpenMiniapp,
  onOpenPlatform,
  onOpenTasks,
  onLogout,
  onNotice,
  onAuthChange,
}: {
  user: AuthUser
  localOnly: boolean
  /** 例如「DeepSeek · deepseek-chat」 */
  modelLine: string
  keyState: 'ok' | 'warn' | 'local'
  channelOn: boolean
  themeMode: ThemeMode
  onThemeChange: (m: ThemeMode) => void
  onOpenSettings: () => void
  onOpenChannel: () => void
  onOpenMiniapp: () => void
  onOpenPlatform: () => void
  onOpenTasks: () => void
  onLogout: () => void
  onNotice: (msg: string) => void
  onAuthChange: (s: AuthStatus) => void
}) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<'menu' | 'password' | 'role'>('menu')
  const [oldPwd, setOldPwd] = useState('')
  const [newPwd, setNewPwd] = useState('')
  const [confirmPwd, setConfirmPwd] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // 行业角色（换角色入口）：目录与当前选择
  const [roles, setRoles] = useState<IndustryRole[] | null>(null)
  const [currentRole, setCurrentRole] = useState<IndustryRole | null>(null)
  const [roleBusy, setRoleBusy] = useState(false)
  const [roleErr, setRoleErr] = useState<string | null>(null)

  const boxRef = useRef<HTMLDivElement>(null)
  const api = window.fenghou

  // 点空白处收起
  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false)
        setView('menu')
      }
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  /**
   * 展开菜单时拉一次目录与当前角色。
   * 展开才拉而不是常驻：换角色是低频操作，没必要平时也占着。
   */
  useEffect(() => {
    if (!open) return
    if (!api || typeof api.industryRoleList !== 'function') return
    api
      .industryRoleList()
      .then((list) => setRoles(Array.isArray(list) ? (list as IndustryRole[]) : []))
      .catch(() => setRoles([]))
    api
      .industryRoleCurrent()
      .then((cur) => setCurrentRole(cur && (cur as IndustryRole).id ? (cur as IndustryRole) : null))
      .catch(() => {})
  }, [open, api])

  /** 换角色：选中即落盘，成功才收起并提示 */
  const pickRole = async (role: IndustryRole) => {
    if (!api || roleBusy) return
    setRoleBusy(true)
    setRoleErr(null)
    try {
      const r = await api.industryRoleSelect(role.id)
      if (!r || r.ok === false) {
        setRoleErr((r && r.message) || '切换失败，请重试')
        return
      }
      setCurrentRole(role)
      setView('menu')
      setOpen(false)
      onNotice(`已切换到「${role.role}」。`)
    } catch (e) {
      setRoleErr(e instanceof Error ? e.message : String(e))
    } finally {
      setRoleBusy(false)
    }
  }

  const initial = user.name.slice(0, 1).toUpperCase()

  const keyLabel =
    keyState === 'ok' ? 'Key 已配置' : keyState === 'warn' ? 'Key 未配置' : '本地模型'

  const submitPassword = async () => {
    if (!api || busy) return
    setErr(null)
    if (newPwd !== confirmPwd) {
      setErr('两次输入的新密码不一致')
      return
    }
    setBusy(true)
    try {
      const r = localOnly
        ? await api.changePassword({ oldPassword: oldPwd, newPassword: newPwd })
        : await api.platformChangePassword({ currentPassword: oldPwd, newPassword: newPwd }) as { code?: string; message?: string }
      const succeeded = localOnly ? 'ok' in r && r.ok : 'code' in r && r.code === 'OK'
      if (!succeeded) {
        setErr(r.message || '修改失败')
        return
      }
      setOldPwd('')
      setNewPwd('')
      setConfirmPwd('')
      setView('menu')
      setOpen(false)
      onNotice('密码已修改。')
    } finally {
      setBusy(false)
    }
  }

  const themeOptions: Array<{ mode: ThemeMode; label: string; icon: React.ReactNode }> = [
    { mode: 'light', label: '浅色', icon: <IconSun size={14} /> },
    { mode: 'dark', label: '深色', icon: <IconMoon size={14} /> },
    { mode: 'system', label: '跟随', icon: <IconMonitor size={14} /> },
  ]

  return (
    <div className="dock" ref={boxRef}>
      {open && (
        <div className="dock-menu">
          {view === 'menu' ? (
            <>
              <div className="dock-model">
                <span className="dock-model-label">当前模型</span>
                <span className={`dock-model-value ${keyState}`}>
                  <IconCpu size={14} />
                  {modelLine}
                </span>
                <span className="dock-model-label">
                  {keyState === 'local' ? (
                    <IconCheck size={12} />
                  ) : (
                    <IconKey size={12} />
                  )}
                  <span style={{ marginLeft: 4 }}>{keyLabel}</span>
                </span>
              </div>

              <button
                className="dock-item"
                onClick={() => {
                  setOpen(false)
                  onOpenSettings()
                }}
              >
                <IconSliders size={16} />
                设置
              </button>
              <button className="dock-item" onClick={() => { setOpen(false); onOpenMiniapp() }}><IconSmartphone size={16} />智能助手</button>
              <button
                className="dock-item"
                onClick={() => {
                  setOpen(false)
                  onOpenChannel()
                }}
              >
                <IconSmartphone size={16} />
                远控通道
                <span className={`dock-tag ${channelOn ? 'on' : ''}`}>
                  {channelOn ? '已开启' : '未开启'}
                </span>
              </button>
              {!localOnly && <button className="dock-item" onClick={() => { setOpen(false); onOpenPlatform() }}>
                <IconMonitor size={16} />
                平台管理
              </button>}
              {!localOnly && <button className="dock-item" onClick={() => { setOpen(false); onOpenTasks() }}>
                <IconListChecks size={16} />
                执行中心
              </button>}
              <button
                className="dock-item"
                onClick={() => {
                  setView('role')
                  setRoleErr(null)
                }}
              >
                <IconUserPlus size={16} />
                更换行业角色
                {currentRole && <span className="dock-tag on">{currentRole.role}</span>}
              </button>
              <button
                className="dock-item"
                onClick={() => {
                  setView('password')
                  setErr(null)
                }}
              >
                <IconKey size={16} />
                修改密码
              </button>

              <div className="dock-sep" />

              <div className="dock-appearance">
                <span className="dock-model-label">外观</span>
                <div className="seg">
                  {themeOptions.map((opt) => (
                    <button
                      key={opt.mode}
                      className={`seg-item ${themeMode === opt.mode ? 'active' : ''}`}
                      onClick={() => onThemeChange(opt.mode)}
                      title={
                        opt.mode === 'system' ? '跟随系统设置自动切换' : `切换到${opt.label}主题`
                      }
                    >
                      {opt.icon}
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="dock-sep" />
              <button
                className="dock-item danger"
                onClick={() => {
                  setOpen(false)
                  onLogout()
                }}
              >
                <IconLogOut size={16} />
                退出登录
              </button>
            </>
          ) : view === 'password' ? (
            <div className="dock-pwd">
              <div className="dock-model-label" style={{ padding: '2px 4px 6px' }}>
                修改密码
              </div>
              <input
                type="password"
                placeholder="原密码"
                value={oldPwd}
                onChange={(e) => setOldPwd(e.target.value)}
                autoComplete="off"
              />
              <input
                type="password"
                placeholder="新密码（至少 8 位）"
                value={newPwd}
                onChange={(e) => setNewPwd(e.target.value)}
                autoComplete="off"
              />
              <input
                type="password"
                placeholder="确认新密码"
                value={confirmPwd}
                onChange={(e) => setConfirmPwd(e.target.value)}
                autoComplete="off"
              />
              {err && <div className="dock-err">{err}</div>}
              <div className="dock-pwd-actions">
                <button
                  className="ghost-btn sm"
                  onClick={() => {
                    setView('menu')
                    setErr(null)
                  }}
                >
                  返回
                </button>
                <button
                  className="send-btn sm"
                  disabled={busy || !oldPwd || !newPwd}
                  onClick={() => void submitPassword()}
                >
                  {busy ? '提交中…' : '确定'}
                </button>
              </div>
            </div>
          ) : (
            /* 换角色：与「修改密码」一样做成菜单内的内联视图，不弹独立窗口。
               助手形象视觉后续再设计，这里只做「选谁、谁是当前」。 */
            <div className="dock-pwd dock-role">
              <div className="dock-model-label" style={{ padding: '2px 4px 6px' }}>
                更换行业角色
              </div>
              {roles === null && <div className="dock-hint">正在读取可选角色…</div>}
              <div className="dock-role-list">
                {(roles || []).map((r) => (
                  <button
                    key={r.id}
                    className={`dock-item role-pick ${
                      currentRole && currentRole.id === r.id ? 'active' : ''
                    }`}
                    disabled={roleBusy}
                    onClick={() => void pickRole(r)}
                  >
                    <span
                      className="role-dot"
                      style={{ background: r.assistant.color }}
                      aria-hidden="true"
                    >
                      {r.assistant.badge}
                    </span>
                    <span className="role-pick-name">{r.role}</span>
                    {currentRole && currentRole.id === r.id && (
                      <span className="dock-tag on">当前</span>
                    )}
                  </button>
                ))}
              </div>
              {roleErr && <div className="dock-err">{roleErr}</div>}
              <div className="dock-pwd-actions">
                <button
                  className="ghost-btn sm"
                  onClick={() => {
                    setView('menu')
                    setRoleErr(null)
                  }}
                >
                  返回
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <button className={`dock-user ${open ? 'open' : ''}`} onClick={() => setOpen((v) => !v)}>
        <span className="dock-avatar">{initial}</span>
        <span className="dock-meta">
          <span className="dock-name">{user.name}</span>
          <span className="dock-sub">{localOnly ? '本机账户' : '平台账户'}</span>
        </span>
        <span className="dock-caret">
          <IconChevronDown
            size={14}
            className="ic"
            // 展开时翻转，给一个方向感
          />
        </span>
      </button>
    </div>
  )
}
