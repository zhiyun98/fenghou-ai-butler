import { useEffect, useMemo, useRef, useState } from 'react'
import {
  IconAlert,
  IconBook,
  IconCheck,
  IconChevronDown,
  IconCpu,
  IconInfo,
  IconListChecks,
  IconSparkles,
  IconX,
} from './icons'

/* ============================================================
 * 输入区上方的「角色与能力」勾选器 + 升级版模型选择器
 *
 * 为什么放在输入区上方，而不是放进设置页：
 *   角色和技能**每次对话都可能不一样**（这次读合同、下次写文案）。
 *   埋进设置页会变成「配一次管一辈子」，与它们「按需取用」的性质相反。
 *
 * 🔴 三条纪律（与 app/session-context.cjs 一一对应）
 *
 *   ① **默认不进上下文。** 开关关着、或一个技能都没勾 ⇒ 一个字都不送。
 *      界面上的「已带 N 项」徽标就是这个事实的可见化 ——
 *      用户必须能一眼看出「我现在给模型灌了什么」。
 *
 *   ② **勾选不等于授权。** 面板里**刻意不显示工具名、也没有「开启所需工具」**。
 *      技能只是「告诉模型按这个套路配合」，写文件之类的动作仍走审批门。
 *      一旦这里出现「一键开工具」，点一下卡片就能扩权，红线就破了。
 *
 *   ③ **预览必须是真的。** 展开「看看送了什么」显示的是主进程装配的原文，
 *      与实际发送走同一个函数 —— 不是界面另拼一份给人看着舒服的版本。
 * ============================================================ */

export interface ComposerContextProps {
  /** 当前角色 —— 来自 App 的角色状态 */
  role: { id: string; industry: string; role: string; assistant?: { name?: string; color?: string; badge?: string } }
  /** 该角色建议的技能包（已按角色过滤好） */
  skills: { id: string; name: string; desc: string; category: string; steps: string[] }[]
  /** 已勾选的技能 id（受控） */
  selectedIds: string[]
  onSelectedChange: (ids: string[]) => void
  /** 「带上角色与能力」总开关（受控）。**默认 false** —— 默认不进上下文 */
  enabled: boolean
  onEnabledChange: (v: boolean) => void
  /** 是否附带行业提醒 */
  includeProfile: boolean
  onIncludeProfileChange: (v: boolean) => void
  /** 主进程装配出来的预览原文（空串 = 不会注入任何内容） */
  preview: string
  /** 技能包还没加载出来时置灰，避免用户对着空列表点 */
  loading?: boolean
  /** 角色加载失败时的兜底文案 */
  roleFallback?: boolean
  /**
   * 本次会话从「角色库」挑的外部角色（null = 用注册时选的行业角色）。
   *
   * 🔴 它只改人格，**不带任何工具权限** —— 界面上要说清楚，
   *    否则用户会以为「选了这个专家角色，它就真的能发小红书」。
   */
  libraryRole?: { id: string; name: string } | null
  /** 挑的角色已不在角色库里（上游更新后下线）—— 要如实提示，不能装作没事 */
  libraryRoleMissing?: boolean
  /** 打开「角色库」去挑一个 */
  onOpenLibrary?: () => void
  /** 取消本次会话角色，回到行业角色 */
  onClearLibraryRole?: () => void
}

const CATEGORY_LABEL: Record<string, string> = {
  read: '读与理解',
  write: '写与产出',
  analyze: '分析与核对',
  organize: '整理与沉淀',
}

export function ComposerContext({
  role,
  skills,
  selectedIds,
  onSelectedChange,
  enabled,
  onEnabledChange,
  includeProfile,
  onIncludeProfileChange,
  preview,
  loading,
  roleFallback,
  libraryRole,
  libraryRoleMissing,
  onOpenLibrary,
  onClearLibraryRole,
}: ComposerContextProps) {
  const [open, setOpen] = useState(false)
  const [showPreview, setShowPreview] = useState(false)
  const wrapRef = useRef<HTMLDivElement | null>(null)

  /* 点外面关面板。⚠️ 用 pointerdown 而不是 click：
   * 面板里有按钮，click 会在按钮的 onClick 之后才冒泡到这里，
   * 导致「点一下勾选项，面板顺手关了」—— 用户得重新打开才能勾第二个。 */
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open])

  useEffect(() => {
    if (!open) setShowPreview(false)
  }, [open])

  /* 按分类分组，但**保持技能包给的顺序**（那是「这个角色最常用的排前面」）。
   * 只在组内按原序保留，不重排。 */
  const groups = useMemo(() => {
    const order: string[] = []
    const map = new Map<string, typeof skills>()
    for (const skill of skills) {
      const key = skill.category || 'read'
      if (!map.has(key)) {
        map.set(key, [])
        order.push(key)
      }
      map.get(key)!.push(skill)
    }
    return order.map((key) => ({ key, label: CATEGORY_LABEL[key] || key, items: map.get(key)! }))
  }, [skills])

  const toggle = (id: string) => {
    const next = selectedIds.includes(id)
      ? selectedIds.filter((x) => x !== id)
      : [...selectedIds, id]
    onSelectedChange(next)
  }

  const count = selectedIds.length
  /* 「会不会真的进上下文」= 开关开着 **且** 至少有一次显式选择。
   * 🔴 判据必须与装配器一致（session-context 约束①）：
   *    勾了技能算一次显式选择，在角色库里**挑了一个角色**也算。
   *    行业角色不算 —— 它是注册时的身份，不是「这次要不要带」的意愿。
   *    两边判据不一致就会出现「界面说带了、实际没带」或反过来。 */
  const hasLibraryRole = Boolean(libraryRole)
  const active = enabled && (count > 0 || hasLibraryRole)

  const badgeText = !enabled
    ? '未开启'
    : count === 0 && !hasLibraryRole
      ? '未勾选'
      : hasLibraryRole && count === 0
        ? '已带角色'
        : count > 0 && hasLibraryRole
          ? `已带角色 +${count}`
          : `已带 ${count} 项`

  /** 触发器上显示谁 —— 挑了外部角色就显示它，免得用户以为没选上 */
  const triggerLabel = libraryRole?.name || role.assistant?.name || role.role || '当前角色'

  return (
    <div className="cc-wrap" ref={wrapRef}>
      <div className="cc-bar">
        <button
          type="button"
          className={`cc-trigger ${active ? 'on' : ''} ${open ? 'open' : ''}`}
          onClick={() => setOpen((v) => !v)}
          disabled={loading}
          title="选择本次对话要带上的角色与能力"
        >
          <IconSparkles size={12} />
          <span className="cc-trigger-role">{triggerLabel}</span>
          <span className={`cc-trigger-count ${active ? 'on' : ''}`}>{badgeText}</span>
          <IconChevronDown size={12} className={`cc-caret ${open ? 'up' : ''}`} />
        </button>

        {/* 🔴 总开关独立于面板：用户可以先勾好一串，再决定这次带不带。
            勾选**不会**因为开关关着而丢失 —— 下次打开接着用。 */}
        <label className={`cc-switch ${loading ? 'off' : ''}`} title="关掉后角色与技能一个字都不进上下文">
          <input
            type="checkbox"
            checked={enabled}
            disabled={loading}
            onChange={(e) => onEnabledChange(e.target.checked)}
          />
          <span>带上角色与能力</span>
        </label>

        {active && preview && (
          <button type="button" className="cc-preview-btn" onClick={() => setShowPreview((v) => !v)}>
            {showPreview ? '收起' : '看看送了什么'}
          </button>
        )}
      </div>

      {open && (
        <div className="cc-panel">
          <div className="cc-panel-head">
            <div className="cc-panel-title">
              <IconListChecks size={13} />
              <span>{role.industry || '通用'} · {role.role || '当前角色'}</span>
              {roleFallback && <em className="cc-fallback">（兜底角色）</em>}
            </div>
            <button type="button" className="cc-close" onClick={() => setOpen(false)} title="收起">
              <IconX size={12} />
            </button>
          </div>

          {/* 本次会话的角色 —— 可以来自「角色库」里的外部专家。
              🔴 这一块的存在本身就是一句声明：选了它只改**人格**，
                 不代表这个专家能干什么（工具该授权还得授权）。 */}
          <div className={`cc-librole ${libraryRole ? 'on' : ''}`}>
            <div className="cc-librole-main">
              <span className="cc-librole-label">本次会话角色</span>
              {libraryRole ? (
                <span className="cc-librole-name">{libraryRole.name}</span>
              ) : (
                <span className="cc-librole-name muted">跟随注册时选的行业角色</span>
              )}
            </div>
            <div className="cc-librole-actions">
              {onOpenLibrary && (
                <button type="button" className="cc-librole-btn" onClick={onOpenLibrary}>
                  {libraryRole ? '换一个' : '去角色库挑'}
                </button>
              )}
              {libraryRole && onClearLibraryRole && (
                <button type="button" className="cc-librole-btn" onClick={onClearLibraryRole}>
                  取消
                </button>
              )}
            </div>
          </div>
          {libraryRoleMissing && (
            <p className="cc-librole-warn">
              <IconAlert size={12} />
              <span>
                挑的这个角色<strong>已不在角色库里</strong>（上游更新后可能下线了），
                本次<strong>不会</strong>带上它 —— 请重新挑一个。
              </span>
            </p>
          )}

          {/* 🔴 这句是给人看的免责声明，不是客套：
              它明确区分「勾选 = 告诉模型按什么套路配合」与「授权 = 能不能动文件」。
              少了它，用户会以为勾了技能就等于开了工具。 */}
          <p className="cc-disclaimer">
            <IconInfo size={12} />
            <span>
              勾选只是<strong>告诉助手按这个套路配合</strong>，不会开启任何工具权限；
              写文件、发消息等动作仍需每次单独确认。
            </span>
          </p>

          {loading ? (
            <div className="cc-empty">正在读取能力清单…</div>
          ) : skills.length === 0 ? (
            <div className="cc-empty">这个角色暂时没有配能力清单</div>
          ) : (
            <div className="cc-groups">
              {groups.map((group) => (
                <div key={group.key} className="cc-group">
                  <div className="cc-group-head">
                    <span className="cc-group-title">{group.label}</span>
                    <span className="cc-group-count">
                      {group.items.filter((s) => selectedIds.includes(s.id)).length}/{group.items.length}
                    </span>
                  </div>
                  <div className="cc-list">
                    {group.items.map((skill) => {
                      const on = selectedIds.includes(skill.id)
                      return (
                        <button
                          key={skill.id}
                          type="button"
                          className={`cc-item ${on ? 'on' : ''}`}
                          onClick={() => toggle(skill.id)}
                          title={skill.desc}
                          aria-pressed={on}
                        >
                          <span className="cc-item-box">{on && <IconCheck size={11} />}</span>
                          <span className="cc-item-text">
                            <span className="cc-item-name">{skill.name}</span>
                            <span className="cc-item-desc">{skill.desc}</span>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="cc-panel-foot">
            <label className="cc-opt">
              <input
                type="checkbox"
                checked={includeProfile}
                disabled={!enabled}
                onChange={(e) => onIncludeProfileChange(e.target.checked)}
              />
              <span>附带行业提醒</span>
              <em>（会多占一点上下文）</em>
            </label>
            {count > 0 && (
              <button type="button" className="cc-clear" onClick={() => onSelectedChange([])}>
                全部取消
              </button>
            )}
          </div>
        </div>
      )}

      {showPreview && preview && (
        <div className="cc-preview">
          <div className="cc-preview-head">
            <IconBook size={12} />
            <span>下面这段会作为参考资料送进本次对话</span>
          </div>
          <pre className="cc-preview-body">{preview}</pre>
        </div>
      )}
    </div>
  )
}

/* ============================================================
 * 升级版模型选择器：按用途分组 + 标能力 + 给推荐
 *
 * 与旧版的关键差别：**用 optgroup 分组**而不是一长串平铺。
 * 平铺的五十项没人看得懂；分组之后至少知道「我现在要快的还是强的」。
 *
 * 🔴 认不出来的模型归到「其它」档并**原样列出** ——
 *    「列表里没有我的模型」比「档位标错了」严重得多。
 * ============================================================ */

export interface ModelPickerProps {
  model: string
  models: string[]
  onOpen: () => void
  onChange: (model: string) => void
  /** 主进程返回的分组结果；还没拉到就退化成平铺 */
  catalog?: {
    details: { key: string; label: string; hint: string; items: { name: string; badges: { key: string; label: string }[] }[] }[]
    recommend?: { model: string; reason: string; fallback: boolean }
  } | null
}

export function ModelPicker({ model, models, onOpen, onChange, catalog }: ModelPickerProps) {
  /* 分组结果拿不到时退化成原来的平铺 ——
   * ⚠️ 退化的关键：**当前选中的模型一定要在列表里**，否则 select 会显示成空白。
   *    `Array.from(new Set([model, ...models]))` 就是干这个的。 */
  const flat = Array.from(new Set([model, ...models].filter(Boolean)))
  const hasGroups = Boolean(catalog && catalog.details && catalog.details.length > 0)

  // 分组结果里也可能漏掉当前模型（比如刚换了 provider），补一个兜底分组
  const groups = useMemo(() => {
    if (!hasGroups) return null
    const items = catalog!.details
    const all = items.reduce<string[]>((acc, g) => acc.concat(g.items.map((i) => i.name)), [])
    if (model && !all.includes(model)) {
      return [...items, { key: 'current', label: '当前使用', hint: '', items: [{ name: model, badges: [] }] }]
    }
    return items
  }, [catalog, hasGroups, model])

  const recommend = catalog?.recommend
  const title = recommend && !recommend.fallback && recommend.model
    ? `选择本次会话使用的模型（推荐：${recommend.model} —— ${recommend.reason}）`
    : '选择本次会话使用的模型'

  /* 当前模型的徽标。从分组结果里找，找不到就用「未知」档的空数组 ——
   * 不做本地推断，否则界面上的标记会和主进程的判断不一致。 */
  const badges = useMemo(() => {
    if (!catalog?.details) return []
    for (const group of catalog.details) {
      const hit = group.items.find((i) => i.name === model)
      if (hit) return hit.badges
    }
    return []
  }, [catalog, model])

  return (
    <label className="composer-model" title={title}>
      <IconCpu size={14} />
      <select
        value={model}
        onFocus={onOpen}
        onMouseDown={onOpen}
        onChange={(e) => onChange(e.target.value)}
        aria-label="选择模型"
      >
        {groups
          ? groups.map((group) => (
              <optgroup key={group.key} label={group.label + (group.hint ? ' · ' + group.hint : '')}>
                {group.items.map((item) => (
                  /* ⚠️ **选项文字里不放能力徽标**。
                     select 的宽度有限，`deepseek-chat [工具 64K]` 会被截成
                     `deepseek-chat [工具 6…` —— 半截标记比不显示更让人困惑。
                     当前模型的徽标已挪到 select 外面（.composer-model-badges），
                     那里不会被截断。 */
                  <option key={item.name} value={item.name}>{item.name}</option>
                ))}
              </optgroup>
            ))
          : flat.length
            ? flat.map((item) => <option key={item} value={item}>{item}</option>)
            : <option value="">未配置模型</option>}
      </select>
      {badges.length > 0 && (
        <span className="composer-model-badges">
          {badges.map((b) => (
            <span key={b.key} className={'cmb cmb-' + b.key}>
              {b.label}
            </span>
          ))}
        </span>
      )}
    </label>
  )
}

export default ComposerContext
