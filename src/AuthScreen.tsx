import { useEffect, useRef, useState } from 'react'
import { IconInfo, IconLogIn, IconUserPlus } from './icons'

/* ============================================================
 * 登录 / 注册
 *
 * 平台可用时默认使用联网账户；服务不可达时仍允许进入离线本机模式。
 * ============================================================ */

export interface AuthUser {
  id: string
  name: string
}

export interface AuthStatus {
  loggedIn: boolean
  user: AuthUser | null
  hasAnyAccount: boolean
  accounts: Array<{ id: string; name: string }>
  localOnly: boolean
  dataDir: string
}

export interface AuthResult {
  ok: boolean
  message?: string
  user?: AuthUser
  isFirst?: boolean
  migrated?: string[]
  status?: AuthStatus
  locked?: boolean
}

export function AuthScreen({
  status,
  onDone,
}: {
  status: AuthStatus
  onDone: (s: AuthStatus) => void
}) {
  // 一个账户都没有时，默认落在「注册」上
  const [mode, setMode] = useState<'login' | 'register'>(status.hasAnyAccount ? 'login' : 'register')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [remember, setRemember] = useState(true)
  const [accountKind, setAccountKind] = useState<'platform' | 'local'>('local')
  const [platformAvailable, setPlatformAvailable] = useState(false)
  const [displayName, setDisplayName] = useState('')
  const [tenantName, setTenantName] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [serverUrl, setServerUrl] = useState('http://127.0.0.1:8080')
  const [urlBusy, setUrlBusy] = useState(false)
  const [urlStatus, setUrlStatus] = useState<string | null>(null)

  const api = window.fenghou

  /**
   * 用户是否亲手选过账户类型。
   *
   * 后台的连接探测回来时会顺带把账户类型切到「平台账户」——那只是个更省事的**默认值**，
   * 不能盖掉用户已经做出的显式选择。否则用户点了「离线本机」，一两秒后又被悄悄翻回去，
   * 而界面上的输入框布局也跟着变，看起来就像点错了。
   */
  const accountKindPickedRef = useRef(false)

  useEffect(() => {
    api?.getPlatformConfig().then((r) => setServerUrl(r.baseUrl)).catch(() => {})
    api?.platformHealth().then((result) => {
      if (result.ok) {
        setPlatformAvailable(true)
        if (!accountKindPickedRef.current) setAccountKind('platform')
      }
    }).catch(() => {})
  }, [api])

  const pickAccountKind = (kind: 'platform' | 'local') => {
    accountKindPickedRef.current = true
    setAccountKind(kind)
  }

  const saveServerUrl = async (test = false) => {
    if (!api || urlBusy) return
    setUrlBusy(true); setUrlStatus(null)
    try {
      const saved = await api.setPlatformConfig(serverUrl)
      setServerUrl(saved.baseUrl)
      if (test) {
        const health = await api.platformHealth()
        if (!health.ok) throw new Error(health.message || '连接失败')
        setPlatformAvailable(true); setAccountKind('platform'); setUrlStatus('连接成功')
      } else setUrlStatus('已保存')
    } catch (e) { setUrlStatus(e instanceof Error ? e.message : String(e)) }
    finally { setUrlBusy(false) }
  }

  const submit = async () => {
    if (!api || busy) return
    setErr(null)

    if (mode === 'register') {
      if (password !== confirm) {
        setErr('两次输入的密码不一致')
        return
      }
    }

    setBusy(true)
    try {
      const r: AuthResult = accountKind === 'platform'
        ? mode === 'register'
          ? await api.platformRegister({
              username: name,
              password,
              displayName: displayName || name,
              tenantName: tenantName || `${displayName || name}的空间`,
            })
          : await api.platformLogin({ username: name, password })
        : mode === 'register'
          ? await api.register({ name, password, remember })
          : await api.login({ name, password, remember })

      if (!r.ok) {
        setErr(r.message || '操作失败')
        return
      }
      if (r.status) onDone(r.status)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') void submit()
  }

  const isFirstEver = !status.hasAnyAccount

  return (
    <div className="auth-screen">
      <div className="auth-card">
        <div className="auth-brand">
          <div className="auth-mark">风</div>
          <div>
            <div className="auth-name">风候</div>
            <div className="auth-sub">AI 智能体管家</div>
          </div>
        </div>

        <div className="auth-tabs">
          <button className={`auth-tab ${accountKind === 'platform' ? 'active' : ''}`}
            disabled={!platformAvailable}
            onClick={() => pickAccountKind('platform')}>
            平台账户
          </button>
          <button className={`auth-tab ${accountKind === 'local' ? 'active' : ''}`}
            onClick={() => pickAccountKind('local')}>
            离线本机
          </button>
        </div>

        {(status.accounts.length > 0 || accountKind === 'platform') && (
          <div className="auth-tabs">
            <button
              className={`auth-tab ${mode === 'login' ? 'active' : ''}`}
              onClick={() => {
                setMode('login')
                setErr(null)
              }}
            >
              <IconLogIn size={13} />
              登录
            </button>
            <button
              className={`auth-tab ${mode === 'register' ? 'active' : ''}`}
              onClick={() => {
                setMode('register')
                setErr(null)
              }}
            >
              <IconUserPlus size={13} />
              新建账户
            </button>
          </div>
        )}

        {isFirstEver && accountKind === 'local' && (
          <div className="auth-hint-strong">
            这是第一次使用，先创建一个本机账户。
          </div>
        )}

        <div className="auth-body">
          <label className="field">
            <span className="field-label">风候服务端地址</span>
            <input value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} placeholder="http://192.168.10.129:8080" spellCheck={false} />
          </label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
            <button className="auth-tab" type="button" disabled={urlBusy} onClick={() => void saveServerUrl(true)}>测试连接</button>
            <button className="auth-tab" type="button" disabled={urlBusy} onClick={() => void saveServerUrl(false)}>保存地址</button>
            {urlStatus && <span className="field-hint">{urlStatus}</span>}
          </div>
          <label className="field">
            <span className="field-label">用户名</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={onKey}
              placeholder="2-20 个字符"
              autoComplete="off"
              spellCheck={false}
            />
          </label>

          {mode === 'register' && accountKind === 'platform' && (
            <>
              <label className="field">
                <span className="field-label">显示名称</span>
                <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="你的称呼" />
              </label>
              <label className="field">
                <span className="field-label">团队或空间名称</span>
                <input value={tenantName} onChange={(e) => setTenantName(e.target.value)} placeholder="例如：我的工作室" />
              </label>
            </>
          )}

          <label className="field">
            <span className="field-label">密码</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={onKey}
              placeholder="至少 8 位"
              autoComplete="off"
            />
          </label>

          {mode === 'register' && (
            <label className="field">
              <span className="field-label">确认密码</span>
              <input
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                onKeyDown={onKey}
                autoComplete="off"
              />
            </label>
          )}

          {accountKind === 'local' && status.accounts.length > 1 && mode === 'login' && (
            <div className="auth-accounts">
              <span className="field-label">本机已有账户</span>
              <div className="auth-account-row">
                {status.accounts.map((a) => (
                  <button
                    key={a.id}
                    className={`auth-account-chip ${a.name === name ? 'active' : ''}`}
                    onClick={() => setName(a.name)}
                  >
                    {a.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {accountKind === 'local' && <label className="auth-remember">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
            />
            <span>记住我（下次打开直接进入）</span>
          </label>}

          {err && <div className="test-result err">{err}</div>}

          <button
            className="send-btn auth-submit"
            disabled={busy || !name || !password}
            onClick={() => void submit()}
          >
            {mode === 'register' ? <IconUserPlus size={14} /> : <IconLogIn size={14} />}
            {busy ? '处理中…' : mode === 'register' ? '创建账户' : '登录'}
          </button>
        </div>

        <div className="auth-note">
          <span className="auth-note-icon">
            <IconInfo size={14} />
          </span>
          <div className="auth-note-body">
          {accountKind === 'platform' ? (
            <>平台账户可跨设备管理身份、租户和执行节点；登录令牌由系统安全存储加密保存。</>
          ) : (
            <><strong>离线本机账户不会同步。</strong>账户数据只保存在这台电脑上，仅用于本地数据隔离。</>
          )}
          </div>
        </div>
      </div>
    </div>
  )
}
