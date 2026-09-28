import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  IconAlert,
  IconBook,
  IconCheck,
  IconInfo,
  IconListChecks,
  IconSearch,
  IconSliders,
  IconSparkles,
  IconX,
} from './icons'

/**
 * 角色技能包 —— 「这个角色能帮你干哪些活」。
 *
 * 为什么要有这一页：角色工具集回答的是「建议开哪几个工具」（偏底层），
 * 用户真正想知道的是「所以你能帮我干什么」。技能就是这一层的翻译。
 *
 * 🔴 诚实边界（界面上必须写明）：
 *   技能是**能力说明**，不是权限。它声明「干这件事通常要用到这几个工具」，
 *   但**不等于已经授权**。真要用起来，仍需在「能力中心」授权、
 *   并且每次都过一次性审批。
 *
 *   所以这一页刻意**不提供**「一键开启技能所需工具」的按钮 ——
 *   那会让「点一个技能卡片」变成「悄悄扩权」，正是要避免的事。
 *   缺工具时只**提示**并给一个跳转入口，把决定权交回用户。
 *
 * 与「角色工具集」的分工：
 *   那一页管「角色建议开哪些工具」，是工具视角；
 *   这一页管「角色能干哪些活」，是能力视角。
 */

interface Skill {
  id: string
  name: string
  desc: string
  category: string
  requiresTools: string[]
  steps: string[]
}

const CATEGORY_META: Record<string, { label: string; hint: string }> = {
  read: { label: '读懂', hint: '看资料、找线索' },
  write: { label: '产出', hint: '写文档、出方案' },
  analyze: { label: '分析', hint: '算数、比对、挑问题' },
  organize: { label: '整理', hint: '归纳、成体系' },
}

/** 分类顺序：按「先用得上」排，不按字母 */
const CATEGORY_ORDER = ['read', 'write', 'analyze', 'organize']

function categoryIcon(category: string, size: number) {
  if (category === 'write') return <IconSparkles size={size} />
  if (category === 'analyze') return <IconSearch size={size} />
  if (category === 'organize') return <IconListChecks size={size} />
  return <IconBook size={size} />
}

export function SkillPanel({
  onClose,
  onOpenAbilities,
}: {
  onClose: () => void
  /** 跳到「能力中心」去管理授权 —— 缺工具时给用户一条明路，但由他自己走过去 */
  onOpenAbilities?: () => void
}) {
  const [roleName, setRoleName] = useState('')
  const [skills, setSkills] = useState<Skill[]>([])
  const [issues, setIssues] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState('')
  /** 展开查看「怎么做」的技能 id —— 默认收起，避免一屏全是字 */
  const [expanded, setExpanded] = useState<string>('')

  const reload = useCallback(async () => {
    const api = window.fenghou
    if (!api?.skillsForRole) {
      setLoading(false)
      setNotice('当前环境不支持读取技能包。')
      return
    }
    try {
      const [skillRes, roleRes, settingsRes] = await Promise.all([
        api.skillsForRole(),
        api.industryRoleCurrent?.(),
        api.getSettings?.(),
      ])
      const list = (skillRes as { skills?: Skill[] } | undefined)?.skills
      setSkills(Array.isArray(list) ? list : [])
      setRoleName(String((roleRes as { role?: string } | undefined)?.role || ''))

      /* 哪些技能所需的工具还没被授权 —— 只提示，不代劳。
         这是「技能 ≠ 权限」在界面上的具体体现。 */
      const granted = new Set(
        ((settingsRes as { tools?: { allowed?: string[] } } | undefined)?.tools?.allowed) || [],
      )
      const missing = new Set<string>()
      for (const skill of Array.isArray(list) ? list : []) {
        for (const name of skill.requiresTools || []) {
          if (!granted.has(name)) missing.add(name)
        }
      }
      setIssues([...missing])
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

  /** 按分类分组，空分类不显示 */
  const grouped = useMemo(() => {
    const map = new Map<string, Skill[]>()
    for (const skill of skills) {
      const key = CATEGORY_META[skill.category] ? skill.category : 'read'
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push(skill)
    }
    return CATEGORY_ORDER.filter((c) => map.has(c)).map((c) => ({ category: c, items: map.get(c)! }))
  }, [skills])

  return (
    <div className="sk-panel">
      <div className="sk-head">
        <IconSparkles size={18} />
        <div className="sk-head-text">
          <h2>技能包{roleName ? ` · ${roleName}` : ''}</h2>
          <p>这个角色能帮你干哪些活。技能是能力说明，不是权限。</p>
        </div>
        <button className="icon-btn plain" onClick={onClose} title="关闭">
          <IconX size={15} />
        </button>
      </div>

      <div className="sk-disclaimer">
        <IconInfo size={13} />
        <span>
          技能只说明<strong>「这类活用得到哪几个工具」</strong>，本身不授予任何权限。
          真正调用工具时，仍要<strong>先授权、再逐次审批</strong>。
        </span>
      </div>

      {notice && <div className="sk-notice">{notice}</div>}

      {/* 缺工具时给提示 + 指路，但**不**提供代劳按钮 —— 扩权必须是用户的动作 */}
      {!loading && issues.length > 0 && (
        <div className="sk-warn">
          <IconAlert size={13} />
          <span>
            下面这几项工具<strong>尚未授权</strong>，相关技能暂时用不起来：
            {issues.map((t) => (
              <code key={t}>{t}</code>
            ))}
            请到「能力中心」按需开启；技能本身不会替你开权限。
          </span>
        </div>
      )}

      {loading ? (
        <div className="sk-empty">正在读取…</div>
      ) : skills.length === 0 ? (
        <div className="sk-empty">这个角色暂时没有配技能包。</div>
      ) : (
        <div className="sk-body">
          {grouped.map(({ category, items }) => (
            <section key={category} className="sk-group">
              <header className="sk-group-head">
                <span className="sk-group-icon">{categoryIcon(category, 14)}</span>
                <span className="sk-group-title">{CATEGORY_META[category].label}</span>
                <span className="sk-group-hint">{CATEGORY_META[category].hint}</span>
                <span className="sk-group-count">{items.length}</span>
              </header>

              <div className="sk-list">
                {items.map((skill) => {
                  const open = expanded === skill.id
                  const missing = (skill.requiresTools || []).filter((t) => issues.includes(t))
                  return (
                    <div key={skill.id} className={`sk-card ${open ? 'open' : ''}`}>
                      <button
                        className="sk-card-head"
                        onClick={() => setExpanded(open ? '' : skill.id)}
                        aria-expanded={open}
                      >
                        <span className="sk-card-main">
                          <span className="sk-card-name">{skill.name}</span>
                          <span className="sk-card-desc">{skill.desc}</span>
                        </span>
                        {/* 缺工具的技能要明确标出来，不能让人以为点了就能用 */}
                        {missing.length > 0 && <span className="sk-badge-miss">缺 {missing.length} 项工具</span>}
                        {missing.length === 0 && <span className="sk-badge-ok">可用</span>}
                      </button>

                      <div className="sk-card-meta">
                        <span className="sk-meta-label">要用到</span>
                        {(skill.requiresTools || []).map((name) => (
                          <code
                            key={name}
                            className={`sk-tool ${issues.includes(name) ? 'missing' : ''}`}
                            title={issues.includes(name) ? '尚未授权' : '已授权'}
                          >
                            {name}
                          </code>
                        ))}
                      </div>

                      {open && skill.steps.length > 0 && (
                        <div className="sk-steps">
                          <div className="sk-steps-title">
                            <IconCheck size={12} />
                            怎么做更省事
                          </div>
                          <ol className="sk-steps-list">
                            {skill.steps.map((step, i) => (
                              <li key={i}>{step}</li>
                            ))}
                          </ol>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </section>
          ))}

          <div className="sk-foot">
            <button className="ghost-btn" onClick={() => void reload()} disabled={loading}>
              重新读取
            </button>
            <button className="send-btn" onClick={onOpenAbilities}>
              <IconSliders size={14} />
              去能力中心管理授权
            </button>
          </div>
          <p className="sk-foot-hint">
            技能只描述「用得到哪些工具」。授权与审批是独立的两道门，不会被技能绕过去。
          </p>
        </div>
      )}
    </div>
  )
}
