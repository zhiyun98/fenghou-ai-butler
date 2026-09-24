import { useEffect, useRef, useState } from 'react'

type TaskRecord = { at: number; ok: boolean; summary?: string; error?: string; durationMs?: number }
type LocalTask = {
  id: string
  name: string
  kind: 'daily' | 'interval'
  time?: string
  minutes?: number
  weekdays?: number[]
  prompt: string
  systemPrompt?: string
  /**
   * 是否允许这个任务调用工具。
   * 开了之后作业遇到需要审批的工具会**停下等你批准**（不是直接执行），
   * 批准后才从断点接着跑 —— 详见收件箱的「待批动作」。
   */
  allowTools?: boolean
  enabled: boolean
  lastRunAt?: number | null
  nextRunAt?: number | null
  records: TaskRecord[]
  createdAt: number
}

const WEEK_LABELS = ['日', '一', '二', '三', '四', '五', '六']

function scheduleSummary(t: LocalTask): string {
  if (t.kind === 'interval') return `每 ${t.minutes || 60} 分钟`
  const wd = Array.isArray(t.weekdays) && t.weekdays.length
    ? '每周' + t.weekdays.map((d) => '周' + WEEK_LABELS[d]).join('/') + ' '
    : '每天 '
  return wd + (t.time || '09:00')
}

function nextRunLabel(t: LocalTask): string {
  if (!t.enabled) return '已暂停'
  if (!t.nextRunAt) return '待计算'
  const diff = t.nextRunAt - Date.now()
  if (diff <= 0) return '即将执行'
  if (diff < 60_000) return '1 分钟内'
  if (diff < 3_600_000) return Math.round(diff / 60_000) + ' 分钟后'
  if (diff < 86_400_000) return Math.round(diff / 3_600_000) + ' 小时后'
  return Math.round(diff / 86_400_000) + ' 天后'
}

const blank = (): Partial<LocalTask> => ({
  name: '',
  kind: 'daily',
  time: '09:00',
  minutes: 60,
  weekdays: [],
  prompt: '',
  systemPrompt: '',
  allowTools: false,
})

export function LocalTaskScheduler({ onClose }: { onClose: () => void }) {
  const api = window.fenghou
  const [tasks, setTasks] = useState<LocalTask[]>([])
  const [loading, setLoading] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState<Partial<LocalTask>>(blank())
  const [expanded, setExpanded] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const timerRef = useRef<number | null>(null)

  const reload = async () => {
    if (!api) return
    try {
      const list = (await api.tasksList()) as LocalTask[]
      setTasks(list || [])
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  useEffect(() => {
    void reload().catch(() => {})
    timerRef.current = window.setInterval(() => void reload().catch(() => {}), 5_000)
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const openCreate = () => {
    setEditingId(null)
    setForm(blank())
    setFormOpen(true)
    setError('')
    setNotice('')
  }

  const openEdit = (t: LocalTask) => {
    setEditingId(t.id)
    setForm({
      name: t.name,
      kind: t.kind,
      time: t.time || '09:00',
      minutes: t.minutes || 60,
      weekdays: t.weekdays ? t.weekdays.slice() : [],
      prompt: t.prompt,
      systemPrompt: t.systemPrompt || '',
      allowTools: t.allowTools === true,
    })
    setFormOpen(true)
    setError('')
    setNotice('')
  }

  const save = async () => {
    if (!api || loading) return
    setLoading(true)
    setError('')
    setNotice('')
    try {
      if (editingId) await api.tasksUpdate(editingId, form)
      else await api.tasksCreate(form)
      setFormOpen(false)
      setNotice(editingId ? '任务已更新。' : '任务已创建。')
      await reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  const toggle = async (t: LocalTask) => {
    if (!api) return
    try {
      await api.tasksToggle(t.id, !t.enabled)
      await reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const runNow = async (t: LocalTask) => {
    if (!api || loading) return
    setLoading(true)
    setNotice('已提交执行，结果稍后出现在运行记录中。')
    try {
      await api.tasksRunNow(t.id)
      await reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  const remove = async (t: LocalTask) => {
    if (!api || loading) return
    if (!window.confirm(`确认删除任务「${t.name}」？`)) return
    setLoading(true)
    try {
      await api.tasksDelete(t.id)
      setNotice('任务已删除。')
      await reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  const toggleWeekday = (d: number) => {
    const cur = Array.isArray(form.weekdays) ? form.weekdays.slice() : []
    const i = cur.indexOf(d)
    if (i >= 0) cur.splice(i, 1)
    else cur.push(d)
    setForm({ ...form, weekdays: cur })
  }

  return (
    <div className="workspace-view local-tasks-view">
      <div className="panel-head">
        <div>
          <h2>定时任务（本地）</h2>
          <p>在本机按时间或周期自动执行指令；任务配置与记录都存在你这台电脑上。</p>
        </div>
        <button className="icon-btn" onClick={onClose}>×</button>
      </div>

      <div className="local-tasks-body">
        <div className="local-tasks-notice">
          <strong>诚实说明：</strong>定时任务只在风候<strong>后台运行</strong>时才会触发；退出或关闭应用后到点的任务不会执行。如需常驻，请保持风候在后台运行（不要彻底退出）。
        </div>

        <div className="local-tasks-actions">
          <button className="send-btn sm" disabled={loading} onClick={openCreate}>新建任务</button>
          <button className="ghost-btn sm" disabled={loading} onClick={() => void reload()}>刷新</button>
          {notice && <span className="local-tasks-notice-inline ok">{notice}</span>}
          {error && <span className="local-tasks-notice-inline err">{error}</span>}
        </div>

        {formOpen && (
          <div className="local-task-form workspace-card">
            <h3>{editingId ? '编辑任务' : '新建任务'}</h3>
            <div className="field">
              <label className="field-label">任务名称</label>
              <input
                type="text"
                value={form.name || ''}
                maxLength={60}
                placeholder="例如：每天早上整理资料摘要"
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>

            <div className="field">
              <label className="field-label">执行频率</label>
              <div className="seg">
                <button className={form.kind === 'daily' ? 'seg-on' : ''} onClick={() => setForm({ ...form, kind: 'daily' })}>每天 / 指定星期</button>
                <button className={form.kind === 'interval' ? 'seg-on' : ''} onClick={() => setForm({ ...form, kind: 'interval' })}>每隔几分钟</button>
              </div>
            </div>

            {form.kind === 'daily' ? (
              <>
                <div className="field">
                  <label className="field-label">执行时间</label>
                  <input type="time" value={form.time || '09:00'} onChange={(e) => setForm({ ...form, time: e.target.value })} />
                </div>
                <div className="field">
                  <label className="field-label">限定星期（不选 = 每天）</label>
                  <div className="weekday-row">
                    {WEEK_LABELS.map((l, d) => (
                      <label key={d} className={'weekday-chip' + (Array.isArray(form.weekdays) && form.weekdays.includes(d) ? ' on' : '')}>
                        <input type="checkbox" checked={Array.isArray(form.weekdays) && form.weekdays.includes(d)} onChange={() => toggleWeekday(d)} />
                        {l}
                      </label>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <div className="field">
                <label className="field-label">间隔（分钟，1–43200）</label>
                <input
                  type="number"
                  min={1}
                  max={43200}
                  value={form.minutes || 60}
                  onChange={(e) => setForm({ ...form, minutes: Math.max(1, Math.min(43200, Number(e.target.value) || 1)) })}
                />
              </div>
            )}

            <div className="field">
              <label className="field-label">任务指令</label>
              <textarea
                value={form.prompt || ''}
                maxLength={8000}
                rows={4}
                placeholder="交给模型执行的指令，例如：读取资料目录，总结今天新增的文件要点。"
                onChange={(e) => setForm({ ...form, prompt: e.target.value })}
              />
            </div>

            <div className="field">
              <label className="field-label">系统提示词（可选）</label>
              <textarea
                value={form.systemPrompt || ''}
                maxLength={4000}
                rows={2}
                placeholder="可选：为这个任务设定角色或约束，例如「你是一名严谨的编辑」。留空则使用全局设定。"
                onChange={(e) => setForm({ ...form, systemPrompt: e.target.value })}
              />
            </div>

            {/* 开工具 = 允许作业真的动手。必须讲清楚不是「放开随便用」：
                它会停在需要审批的动作前等老板点头，一次只批「这一次、这些参数」。 */}
            <label className="task-allow-tools">
              <input
                type="checkbox"
                checked={form.allowTools === true}
                onChange={(e) => setForm({ ...form, allowTools: e.target.checked })}
              />
              <span>
                <strong>允许调用工具</strong>
                <em>关着时只产出文字；开着时遇到写文件等动作会停下，到收件箱等你批准后才继续。</em>
              </span>
            </label>

            <div className="local-task-form-actions">
              <button className="send-btn sm" disabled={loading} onClick={() => void save()}>{loading ? '保存中…' : '保存'}</button>
              <button className="ghost-btn sm" disabled={loading} onClick={() => setFormOpen(false)}>取消</button>
            </div>
          </div>
        )}

        <div className="local-task-list workspace-card">
          <div className="workspace-card-title"><h3>任务列表 <small>（{tasks.length}）</small></h3></div>
          {tasks.length === 0 ? (
            <div className="task-empty">还没有定时任务。点「新建任务」让风候在后台帮你按时做事。</div>
          ) : (
            tasks.map((t) => (
              <div className="task-card" key={t.id}>
                <div className="task-card-head">
                  <strong>{t.name}</strong>
                  <label className="tool-toggle"><input type="checkbox" checked={t.enabled} disabled={loading} onChange={() => void toggle(t)} /><span>{t.enabled ? '运行中' : '已暂停'}</span></label>
                </div>
                <div className="task-meta">
                  <span className="task-schedule">{scheduleSummary(t)} · 下次 {nextRunLabel(t)}</span>
                  {t.allowTools && <span className="task-badge tools">可调工具（需批准）</span>}
                </div>
                <div className="task-row-actions">
                  <button className="link-btn" disabled={loading} onClick={() => void runNow(t)}>立即执行</button>
                  <button className="link-btn" disabled={loading} onClick={() => openEdit(t)}>编辑</button>
                  <button className="link-btn" disabled={loading} onClick={() => void toggle(t)}>{t.enabled ? '暂停' : '启用'}</button>
                  <button className="link-btn danger" disabled={loading} onClick={() => void remove(t)}>删除</button>
                  <button className="link-btn" onClick={() => setExpanded(expanded === t.id ? '' : t.id)}>{expanded === t.id ? '收起记录' : '运行记录'}</button>
                </div>
                {expanded === t.id && (
                  <div className="task-records">
                    {t.records.length === 0 ? (
                      <div className="task-empty">暂无运行记录</div>
                    ) : (
                      t.records.slice(0, 10).map((r, i) => (
                        <div className={'task-record ' + (r.ok ? 'ok' : 'err')} key={i}>
                          <span className="rec-time">{new Date(r.at).toLocaleString()}</span>
                          <span className="rec-state">{r.ok ? '成功' : '失败'}{r.durationMs != null ? ' · ' + r.durationMs + 'ms' : ''}</span>
                          <span className="rec-text">{r.ok ? (r.summary || '（无输出）') : (r.error || '执行失败')}</span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
