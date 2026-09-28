import { useCallback, useEffect, useState } from 'react'
import { IconAlert, IconCheck, IconPlug, IconX } from './icons'

/**
 * 角色工具集 —— 「这个角色建议开哪几个工具」。
 *
 * 为什么要有这一页：选完角色如果工具授权完全不变，角色就只是换了配色和头像的
 * 主题皮肤。「角色 = 人格 + 形象 + **能力分包**」里的第三块就落在这里。
 *
 * 🔴 诚实边界（界面上必须写明，别让人误解）：
 *   这里的工具集是**建议**，不是权限。分包**只预选、不自动放行** ——
 *   没点「应用」之前，一个工具都不会放行。点了之后 `allowed` **完全重算**，
 *   旧角色留下的授权（包括你手动开的写入权限）**会被覆盖掉**。
 *   这一点必须提前说清楚，否则用户会以为「切角色很安全」。
 *
 * 与「能力中心」的分工：能力中心管「有哪些工具、各自什么风险」；
 * 这里管「当前这个角色建议用哪几个」。前者是总目录，后者是角色的推荐。
 */

interface ToolGrant {
  enabled: boolean
  allowed: string[]
}

export function RoleToolsPanel({
  onClose,
  onApplied,
}: {
  onClose: () => void
  /** 应用成功后回调，让外层刷新 settings（allowed 变了） */
  onApplied?: () => void
}) {
  const [roleName, setRoleName] = useState('')
  const [recommended, setRecommended] = useState<string[]>([])
  const [current, setCurrent] = useState<ToolGrant>({ enabled: true, allowed: [] })
  const [catalog, setCatalog] = useState<Record<string, { description: string; risk: string }>>({})
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  /** 应用后给一条明确的反馈 —— 授权是安全开关，不能「看起来变了」就算 */
  const [applied, setApplied] = useState('')

  const reload = useCallback(async () => {
    const api = window.fenghou
    if (!api?.industryRoleTools) {
      setLoading(false)
      setNotice('当前环境不支持读取角色工具集。')
      return
    }
    try {
      const [toolsRes, roleRes, settingsRes, catalogRes] = await Promise.all([
        api.industryRoleTools(),
        api.industryRoleCurrent?.(),
        api.getSettings?.(),
        api.platformToolCatalog?.(),
      ])
      setRecommended(Array.isArray(toolsRes?.tools) ? toolsRes.tools : [])
      setRoleName(String((roleRes as { role?: string } | undefined)?.role || ''))
      const grant = (settingsRes as { tools?: ToolGrant } | undefined)?.tools
      setCurrent({ enabled: grant?.enabled !== false, allowed: Array.isArray(grant?.allowed) ? grant.allowed : [] })
      const list = (catalogRes as { tools?: Array<{ name: string; description: string; risk: string }> } | undefined)?.tools
      if (Array.isArray(list)) {
        setCatalog(Object.fromEntries(list.map((t) => [t.name, { description: t.description, risk: t.risk }])))
      }
      setNotice('')
    } catch (e) {
      setNotice('读取失败：' + String((e as Error)?.message || e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const apply = async () => {
    const api = window.fenghou
    if (!api?.industryRoleApplyTools) return
    setBusy(true)
    setApplied('')
    try {
      const res = (await api.industryRoleApplyTools()) as { ok?: boolean; tools?: ToolGrant; message?: string }
      if (res?.ok) {
        setCurrent({ enabled: res.tools?.enabled !== false, allowed: Array.isArray(res.tools?.allowed) ? res.tools.allowed : [] })
        setApplied('已应用。工具授权已按该角色重算 —— 旧角色的授权（含手动开启的写入）已清除。')
        onApplied?.()
      } else {
        setNotice(res?.message || '应用失败')
      }
    } catch (e) {
      setNotice('应用失败：' + String((e as Error)?.message || e))
    } finally {
      setBusy(false)
    }
  }

  const allowedSet = new Set(current.allowed)
  const recSet = new Set(recommended)
  /** 有差异才需要点「应用」 —— 没差异时按钮没意义，反而让人以为系统坏了 */
  const differs =
    recommended.length !== current.allowed.length ||
    recommended.some((t) => !allowedSet.has(t))
  /** 当前开着、但不在建议里的工具（多半是手动开的写入）—— 应用后会消失，得提前警告 */
  const willRemove = current.allowed.filter((t) => !recSet.has(t))

  return (
    <div className="rt-panel">
      <div className="rt-head">
        <IconPlug size={18} />
        <div className="rt-head-text">
          <h2>角色工具集{roleName ? ` · ${roleName}` : ''}</h2>
          <p>这个角色干活时建议开哪几个工具。选角色只带来建议，不带来权限。</p>
        </div>
        <button className="icon-btn plain" onClick={onClose} title="关闭">
          <IconX size={15} />
        </button>
      </div>

      <div className="rt-disclaimer">
        <IconAlert size={13} />
        <span>
          这里的工具集是<strong>建议</strong>，不是权限。在你点「应用」之前，
          一个工具都不会被放行 —— 分包<strong>只预选、不自动放行</strong>。
        </span>
      </div>

      {willRemove.length > 0 && differs && (
        <div className="rt-warn">
          <IconAlert size={13} />
          <span>
            应用后会<strong>清除</strong>这几项手动开启的授权：
            {willRemove.map((t) => <code key={t}>{t}</code>)}
            —— 换角色是<strong>重算</strong>而不是叠加，旧的授权不会被带过来。
          </span>
        </div>
      )}

      {notice && <div className="rt-notice">{notice}</div>}
      {applied && <div className="rt-ok">{applied}</div>}

      {loading ? (
        <div className="rt-empty">正在读取…</div>
      ) : (
        <>
          <div className="rt-section-title">建议开启（{recommended.length}）</div>
          <div className="rt-list">
            {recommended.map((name) => {
              const meta = catalog[name]
              return (
                <div key={name} className="rt-row">
                  <div className="rt-row-main">
                    <code className="rt-name">{name}</code>
                    {meta?.description && <span className="rt-desc">{meta.description}</span>}
                  </div>
                  <span className="rt-badge">{allowedSet.has(name) ? '已开启' : '未开启'}</span>
                </div>
              )
            })}
          </div>

          {willRemove.length > 0 && (
            <>
              <div className="rt-section-title">当前开着、但不属于该角色（{willRemove.length}）</div>
              <div className="rt-list">
                {willRemove.map((name) => (
                  <div key={name} className="rt-row rt-row-stale">
                    <div className="rt-row-main">
                      <code className="rt-name">{name}</code>
                      {catalog[name]?.description && <span className="rt-desc">{catalog[name].description}</span>}
                    </div>
                    <span className="rt-badge rt-badge-warn">应用后清除</span>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* 没有差异时，光靠一个灰按钮是看不出「当前就已正确」的 —— 给一句正向确认，
              否则用户会怀疑功能没生效。（默认角色 general 的建议集恰好等于初始授权，
              这是**最常见**的首屏状态，必须讲清楚。） */}
          {!differs && !loading && (
            <div className="rt-sync">
              <IconCheck size={13} />
              <span>
                当前授权<strong>已与这个角色的建议一致</strong>，无需改动。
                换一个行业角色，或去「能力中心」手动调整后，这里就会出现差异。
              </span>
            </div>
          )}

          <div className="rt-foot">
            <button className="ghost-btn" onClick={() => void reload()} disabled={busy}>重新读取</button>
            <button className="send-btn" onClick={() => void apply()} disabled={busy || !differs}>
              {differs ? '应用该角色的工具集' : '已与建议一致'}
            </button>
          </div>
          <p className="rt-foot-hint">
            应用只是改「允许调用哪些工具」。真正动文件时，审批门照样会拦下来让你确认。
          </p>
        </>
      )}
    </div>
  )
}
