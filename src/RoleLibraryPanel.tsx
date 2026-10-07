import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { IconAlert, IconBook, IconChevronRight, IconInfo, IconRefresh, IconSearch, IconSparkles, IconX } from './icons'

/**
 * 角色库 —— 把开源专家角色资料接进风候的这一页。
 *
 * 为什么要有这一页：内置的 14 个行业角色回答的是「你是哪一行的人」，
 * 但一个人真正要干的活远比 14 个格子细。这里摊开的是**外部公开角色库**
 * （agency-agents-zh，MIT）里的 260 多个专家角色，可以按分类翻、按关键词搜。
 *
 * 🔴 三条诚实边界（界面上必须写明，不是可有可无的装饰）
 *
 *   1. **这是外部资料，不是本平台内置角色。**
 *      内容逐字来自上游开源仓库，我们不改写。上游正文里出现的工具名、
 *      集成方式、命令示例，**本平台一个都没接入** —— 界面上要说清楚，
 *      否则用户会以为「选了这个角色就能自动发小红书」。
 *
 *   2. **选了角色 ≠ 拿到权限。**
 *      这一页刻意**没有**「开启该角色所需工具」这种按钮。外部角色的工具声明
 *      在主进程解析阶段就被剥掉了（`tools` 恒为空），扩权只能用户自己
 *      走「能力中心」那条路。点一下角色就等于扩权，正是要避免的事。
 *
 *   3. **署名是义务，不是装饰。**
 *      上游是 MIT 许可证，要求保留版权声明。「来源」那一栏必须显示得出来
 *      （仓库 / 提交 / 许可证）—— 少一个字段就等于没履行义务。
 *
 * 与「角色技能包」的分工：那一页是**我们为内置角色写的**能力清单（16 个技能），
 * 这一页是**外部专家的人格资料**（262 个角色）。两者的治理约束不一样，别混。
 */

export interface RoleLibrarySource {
  repo: string
  commit: string
  date: string
  license: string
  homepage: string
  count: number
}

export interface RoleLibraryStats {
  ok: boolean
  ready: boolean
  count: number
  categories: number
  source: RoleLibrarySource
  problems: string[]
}

export interface RoleLibraryCategory {
  id: string
  label: string
  count: number
}

export interface RoleLibraryCard {
  id: string
  category: string
  categoryLabel: string
  name: string
  description: string
  emoji: string
  color: string
  upstreamPath: string
}

export interface RoleLibraryDetail extends RoleLibraryCard {
  body: string
  source: RoleLibrarySource
}

export interface RoleLibraryListResult {
  ok: boolean
  total: number
  items: RoleLibraryCard[]
  hasMore: boolean
}

/** 每页取多少条。搜索/分类都走主进程的索引，60 条一次够用。 */
const PAGE = 60
/** 输入防抖：每个字符都发一次 IPC 没必要，索引在主进程里但仍是往返 */
const SEARCH_DEBOUNCE_MS = 200

export function RoleLibraryPanel({
  onClose,
  onUseHint,
  onAdopt,
  adoptedId,
}: {
  onClose: () => void
  /** 把角色设定填进输入框。🔴 只填、不发送、不覆盖已有草稿 */
  onUseHint: (text: string) => void
  /** 用作本次会话的角色（传 null 取消）。🔴 只影响人格，不碰任何工具授权 */
  onAdopt: (id: string | null) => void
  /** 当前已选用的角色 id，用于显示「使用中」 */
  adoptedId: string | null
}) {
  const [stats, setStats] = useState<RoleLibraryStats | null>(null)
  const [cats, setCats] = useState<RoleLibraryCategory[]>([])
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [items, setItems] = useState<RoleLibraryCard[]>([])
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [detail, setDetail] = useState<RoleLibraryDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [notReady, setNotReady] = useState(false)

  const api = window.fenghou

  /* ---------------- 读取 ---------------- */

  const loadList = useCallback(
    async (opts: { query: string; category: string; offset: number; append: boolean }) => {
      if (!api) return
      if (!opts.append) setLoading(true)
      try {
        const r = await api.roleLibraryList({
          query: opts.query,
          category: opts.category,
          limit: PAGE,
          offset: opts.offset,
        })
        setTotal(r.total)
        setHasMore(r.hasMore)
        setItems((prev) => (opts.append ? [...prev, ...r.items] : r.items))
      } catch {
        // 主进程不抛；这里兜住「通道意外断开」这类情形，别让界面白屏
        if (!opts.append) setItems([])
      } finally {
        setLoading(false)
      }
    },
    [api],
  )

  const loadMeta = useCallback(async () => {
    if (!api) return
    const [s, c] = await Promise.all([api.roleLibraryStats(), api.roleLibraryCategories()])
    setStats(s)
    setCats(c.categories || [])
    if (!s.ready) setNotReady(true)
  }, [api])

  useEffect(() => {
    void loadMeta()
  }, [loadMeta])

  /* 搜索防抖。⚠️ 分类切换不防抖 —— 点一下就该立刻见效。 */
  const firstRun = useRef(true)
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false
      void loadList({ query, category, offset: 0, append: false })
      return
    }
    const t = window.setTimeout(() => {
      void loadList({ query, category, offset: 0, append: false })
    }, SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(t)
  }, [query, category, loadList])

  const openDetail = async (id: string) => {
    if (!api) return
    setDetailLoading(true)
    setNotice(null)
    try {
      const r = await api.roleLibraryDetail(id)
      if (!r.ok || !r.item) {
        // 上游更新后这条可能下线了 —— 如实说，别显示一张空白卡片
        setNotice(r.message || '这一条读不出来了，可能上游更新后已下线。')
        setDetail(null)
      } else {
        setDetail(r.item)
      }
    } finally {
      setDetailLoading(false)
    }
  }

  /* ---------------- 动作 ---------------- */

  const useAsDraft = () => {
    if (!detail) return
    // 🔴 只把原文填进输入框 —— 与「行业速览」的「丢给助手」同一条通道，
    //    不自动发送、不跳过审批门。
    onUseHint(`请按「${detail.name}」这个角色的方式来帮我：\n\n${detail.description}`)
  }

  const toggleAdopt = () => {
    if (!detail) return
    const next = adoptedId === detail.id ? null : detail.id
    onAdopt(next)
    setNotice(
      next
        ? `已设为本次会话角色。它只影响说话与做事的风格，**不会**带来任何工具权限。`
        : '已取消本次会话角色，回到你注册时选的行业角色。',
    )
  }

  /* ---------------- 渲染 ---------------- */

  const source = stats?.source

  const groupedChips = useMemo(
    () => [{ id: '', label: '全部', count: stats?.count || 0 }, ...cats],
    [cats, stats],
  )

  if (detail || detailLoading) {
    return (
      <div className="rl-panel">
        <div className="rl-head">
          <button className="icon-btn plain" onClick={() => setDetail(null)} title="返回列表">
            <span className="rl-back-icon">
              <IconChevronRight size={15} />
            </span>
          </button>
          <div className="rl-head-text">
            <h2>{detail ? detail.name : '正在读取…'}</h2>
            {detail && <p>{detail.categoryLabel} · 来自外部角色库</p>}
          </div>
          <button className="icon-btn plain" onClick={onClose} title="关闭">
            <IconX size={15} />
          </button>
        </div>

        {notice && <div className="rl-notice">{notice}</div>}

        {detail && (
          <div className="rl-detail">
            <div className="rl-detail-top">
              <span className="rl-detail-emoji">{detail.emoji || '🤖'}</span>
              <p className="rl-detail-desc">{detail.description}</p>
            </div>

            <div className="rl-warn">
              <IconAlert size={13} />
              <span>
                这是<strong>外部公开资料</strong>，逐字来自上游开源仓库。正文里可能出现第三方工具、
                服务或命令示例 —— 本平台<strong>均未接入</strong>，不构成可用能力。
                涉及写文件、发送这类操作，仍然要过授权与逐次审批。
              </span>
            </div>

            <div className="rl-actions">
              <button className="ghost-btn" onClick={useAsDraft}>
                <IconSparkles size={13} /> 丢给助手
              </button>
              <button
                className={`ghost-btn ${adoptedId === detail.id ? 'on' : ''}`}
                onClick={toggleAdopt}
              >
                {adoptedId === detail.id ? '取消本次会话角色' : '用作本次会话角色'}
              </button>
              <span className="rl-actions-note">「丢给助手」只填进输入框，你可以改完再发</span>
            </div>

            <div className="rl-source">
              <span className="rl-source-label">来源</span>
              <a href={detail.source.homepage} target="_blank" rel="noreferrer">
                {detail.source.repo}
              </a>
              <code>{detail.source.commit.slice(0, 7)}</code>
              <span className="rl-source-license">{detail.source.license}</span>
              <code className="rl-source-path">{detail.upstreamPath}</code>
            </div>

            <div className="rl-body">{detail.body}</div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="rl-panel">
      <div className="rl-head">
        <IconBook size={18} />
        <div className="rl-head-text">
          <h2>角色库{stats ? ` · ${stats.count} 个外部专家角色` : ''}</h2>
          <p>开源社区整理的中文专家角色资料，可以搜、可以看、可以用作本次会话的语气。</p>
        </div>
        <button
          className="icon-btn plain"
          onClick={() => {
            void loadMeta()
            void loadList({ query, category, offset: 0, append: false })
          }}
          title="重新读取"
        >
          <IconRefresh size={15} />
        </button>
        <button className="icon-btn plain" onClick={onClose} title="关闭">
          <IconX size={15} />
        </button>
      </div>

      <div className="rl-disclaimer">
        <IconInfo size={13} />
        <span>
          这里的角色是<strong>外部公开资料</strong>
          {source?.repo ? `（${source.repo} · ${source.license}）` : ''}
          ，不是本平台内置角色。选用它<strong>只影响说话与做事的风格</strong>，
          不会带来任何工具权限 —— 工具该授权还得授权，该审批还得审批。
        </span>
      </div>

      {notReady && (
        <div className="rl-notready">
          角色库还没有同步到本机。在项目目录跑一次：
          <code>node scripts/import-role-library.cjs</code>
          之后重启应用即可。
        </div>
      )}

      {notice && <div className="rl-notice">{notice}</div>}

      <div className="rl-tools">
        <div className="rl-search">
          <IconSearch size={14} />
          <input
            className="rl-search-input"
            placeholder="搜角色名、说明或文件名，例如「小红书」「code-reviewer」"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button className="icon-btn plain" onClick={() => setQuery('')} title="清空">
              <IconX size={13} />
            </button>
          )}
        </div>
        <div className="rl-chips">
          {groupedChips.map((c) => (
            <button
              key={c.id || 'all'}
              className={`rl-chip ${category === c.id ? 'on' : ''}`}
              onClick={() => setCategory(c.id)}
            >
              {c.label}
              <span className="rl-chip-count">{c.count}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="rl-result-bar">
        <span>
          {loading ? '正在读取…' : `共 ${total} 个角色，已显示 ${items.length}`}
        </span>
        {stats && stats.problems.length > 0 && (
          <span className="rl-problems" title={stats.problems.join('\n')}>
            {stats.problems.length} 条索引异常
          </span>
        )}
      </div>

      <div className="rl-list">
        {!loading && items.length === 0 && (
          <div className="rl-empty">
            {query || category ? '没有匹配的角色，换个关键词或分类试试。' : '角色库是空的。'}
          </div>
        )}
        {items.map((card) => (
          <button key={card.id} className="rl-card" onClick={() => void openDetail(card.id)}>
            <span className="rl-card-emoji">{card.emoji || '🤖'}</span>
            <span className="rl-card-main">
              <span className="rl-card-name">
                {card.name}
                {adoptedId === card.id && <span className="rl-card-badge">本次会话在用</span>}
              </span>
              <span className="rl-card-desc">{card.description}</span>
            </span>
            <span className="rl-card-cat">{card.categoryLabel}</span>
          </button>
        ))}
        {hasMore && (
          <button
            className="ghost-btn rl-more"
            onClick={() => void loadList({ query, category, offset: items.length, append: true })}
          >
            继续加载（还有 {total - items.length} 个）
          </button>
        )}
      </div>

      {source && source.repo && (
        <p className="rl-foot">
          资料来自开源项目{' '}
          <a href={source.homepage} target="_blank" rel="noreferrer">
            {source.repo}
          </a>
          （{source.license}），固定在上游提交 <code>{source.commit.slice(0, 7)}</code>。
          各角色版权归原作者，许可证原文见安装目录下的 <code>THIRD-PARTY-NOTICES.md</code>。
        </p>
      )}
    </div>
  )
}
