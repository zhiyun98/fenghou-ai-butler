import { useCallback, useEffect, useMemo, useState } from 'react'
import { IconAlert, IconBook, IconFlag, IconSparkles, IconTerm, IconTemplate, IconX } from './icons'

/**
 * 行业速览 —— 选完行业角色后，「这一行该知道的事」。
 *
 * 为什么要有这一页：选完角色如果直接丢进一个空对话框，用户学不到任何东西，
 * 角色就只是一个换了配色和头像的主题皮肤。这里把角色背后的**行业知识**摊开：
 * 该知道的口径、常踩的坑、能套用的模板、术语速查。
 *
 * ⚠️ 诚实边界（界面上也写明）：
 *   这里的卡片是**给人看的资料**，不是给模型执行的指令。点「丢给助手」只是把
 *   这段文字填进输入框，走的是和你手打一样的通道 —— 该过审批门的照样要过。
 *   不存在「点了这个卡片就跳过了授权」这回事。
 *
 * 与「能力中心」的分工：能力中心管「有哪些工具能用」，这里管「这个行业怎么回事」。
 * 前者是开关，后者是资料，不重复。
 */

interface ProfileCard {
  type: 'knowledge' | 'pitfall' | 'template' | 'term'
  title: string
  items: string[]
  promptHint?: string
}

interface RoleProfile {
  roleId: string
  fallback: boolean
  headline: string
  intro: string
  cards: ProfileCard[]
}

/** 卡片类型 → 视觉与文案。四种类型刻意做出差异：坑要刺眼，模板要像能动手。 */
const TYPE_META: Record<ProfileCard['type'], { label: string; hint: string }> = {
  knowledge: { label: '该知道的事', hint: '这一行的口径与规则' },
  pitfall: { label: '常踩的坑', hint: '别人翻过车的地方' },
  template: { label: '可用模板', hint: '能直接套的骨架' },
  term: { label: '术语速查', hint: '开口不露怯' },
}

const TYPE_ORDER: Array<ProfileCard['type']> = ['knowledge', 'pitfall', 'template', 'term']

function typeIcon(type: ProfileCard['type'], size = 14) {
  if (type === 'pitfall') return <IconFlag size={size} />
  if (type === 'template') return <IconTemplate size={size} />
  if (type === 'term') return <IconTerm size={size} />
  return <IconBook size={size} />
}

export function RoleProfilePanel({
  onClose,
  onUseHint,
}: {
  onClose: () => void
  /** 把一段文本丢到对话输入框（走和手打完全一样的通道，不是快捷执行） */
  onUseHint?: (text: string, card: ProfileCard) => void
}) {
  const [profile, setProfile] = useState<RoleProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState('')
  const [filter, setFilter] = useState<'all' | ProfileCard['type']>('all')

  const reload = useCallback(async () => {
    const api = window.fenghou
    if (!api?.roleProfileGet) {
      setLoading(false)
      setNotice('当前环境不支持读取行业信息包。')
      return
    }
    try {
      const r = (await api.roleProfileGet()) as RoleProfile
      if (r && Array.isArray(r.cards)) {
        setProfile(r)
        setNotice('')
      } else {
        setProfile(null)
        setNotice('行业信息包格式异常。')
      }
    } catch (e) {
      setProfile(null)
      setNotice('读取失败：' + String((e as Error)?.message || e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const cards = profile?.cards ?? []
  const present = useMemo(() => TYPE_ORDER.filter((t) => cards.some((c) => c.type === t)), [cards])
  const visible = useMemo(
    () => (filter === 'all' ? cards : cards.filter((c) => c.type === filter)),
    [cards, filter],
  )

  /** 卡片 → 一段可读文本。拼成「背景 + 清单」而不是命令句，
   *  免得用户以为点一下就等于授权 AI 去干活。 */
  const textOf = (card: ProfileCard) => {
    const head = `【${TYPE_META[card.type].label}】${card.title}`
    const body = card.items.map((t) => '- ' + t).join('\n')
    return card.promptHint ? `${head}\n${body}\n\n${card.promptHint}` : `${head}\n${body}`
  }

  const use = (card: ProfileCard) => {
    if (!onUseHint) return
    onUseHint(textOf(card), card)
  }

  return (
    <div className="role-profile-panel">
      <div className="rp-head">
        <IconBook size={18} />
        <div className="rp-head-text">
          <h2>
            {profile?.headline || '行业速览'}
            {profile?.fallback && <span className="rp-fallback-tag">通用</span>}
          </h2>
          <p>{profile?.intro || '选一个行业角色后，这里会给出该行业的常用知识与提醒。'}</p>
        </div>
        <button className="icon-btn plain" onClick={onClose} title="关闭">
          <IconX size={15} />
        </button>
      </div>

      {/* 诚实说明：资料 ≠ 授权。防止用户以为点卡片就等于让 AI 自动干活 */}
      <div className="rp-disclaimer">
        <IconAlert size={13} />
        <span>
          这里的卡片是<strong>给你看的资料</strong>，不是给 AI 下的命令。
          「丢给助手」只是把这段文字填进输入框，和你自己手打一样 ——
          真要动文件或发消息，仍然会在审批门那里停下来等你点头。
        </span>
      </div>

      {notice && <div className="rp-notice">{notice}</div>}

      {present.length > 1 && (
        <div className="rp-tabs">
          <button
            className={`rp-tab ${filter === 'all' ? 'active' : ''}`}
            onClick={() => setFilter('all')}
          >
            全部
            <span className="rp-tab-count">{cards.length}</span>
          </button>
          {present.map((t) => (
            <button key={t} className={`rp-tab ${filter === t ? 'active' : ''}`} onClick={() => setFilter(t)}>
              {TYPE_META[t].label}
              <span className="rp-tab-count">{cards.filter((c) => c.type === t).length}</span>
            </button>
          ))}
        </div>
      )}

      <div className="rp-list">
        {loading && <div className="rp-empty">正在读取…</div>}
        {!loading && visible.length === 0 && !notice && (
          <div className="rp-empty">这个角色暂时没有收录行业信息。</div>
        )}
        {visible.map((card, i) => (
          <section key={card.type + ':' + card.title + ':' + i} className={`rp-card ${card.type}`}>
            <header className="rp-card-head">
              <span className="rp-card-icon">{typeIcon(card.type)}</span>
              <span className="rp-card-title">{card.title}</span>
              <span className="rp-card-tag">{TYPE_META[card.type].label}</span>
              <span className="rp-card-hint">{TYPE_META[card.type].hint}</span>
            </header>
            <ul className="rp-card-items">
              {card.items.map((t, j) => (
                <li key={j}>{t}</li>
              ))}
            </ul>
            {onUseHint && (
              <div className="rp-card-foot">
                <button className="ghost-btn sm" onClick={() => use(card)}>
                  <IconSparkles size={13} /> 丢给助手
                </button>
                <span className="rp-card-foot-note">会填进输入框，你可以改完再发</span>
              </div>
            )}
          </section>
        ))}
      </div>

      {!loading && cards.length > 0 && (
        <p className="rp-foot">
          这些内容是随客户端一起下发的静态资料，不联网、不上传。
          想换成别的角色，从右上角用户菜单里「更换行业角色」。
        </p>
      )}
    </div>
  )
}
