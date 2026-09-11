import { useState } from 'react'
import {
  IconArrowUp,
  IconCheck,
  IconKey,
  IconMonitor,
  IconRefresh,
  IconSmartphone,
  IconTrash,
  IconX,
} from './icons'

/* ============================================================
 * 远控通道面板
 *
 * 让手机向这台电脑下达指令。本版落地的是「本机通道」（局域网 HTTP），
 * 它复用与企业微信完全相同的处理管线 —— 所以接入企微时只需再加一个
 * 通道适配器，会话、去重、回执、审计这些逻辑一行都不用改。
 * ============================================================ */

export interface ChannelSessionInfo {
  sessionKey: string
  channel: string
  userName?: string
  count: number
  lastAt?: number
  turns: number
}

export interface ChannelAuditEntry {
  at: number
  channel: string
  userId?: string
  userName?: string
  text?: string
  result: string
  elapsedMs?: number
  error?: string
}

export interface ChannelStatus {
  enabled: boolean
  lan: boolean
  host: string | null
  port: number | null
  lanIp: string | null
  token: string
  tokenPersisted: boolean
  timeoutSeconds: number
  snapshot: {
    stats: Record<string, number>
    sessions: ChannelSessionInfo[]
    audit: ChannelAuditEntry[]
  }
}

const RESULT_LABEL: Record<string, string> = {
  accepted: '已接受',
  done: '完成',
  failed: '失败',
  duplicate: '重复忽略',
  empty: '空消息',
}

function maskToken(token: string): string {
  const n = Math.min(28, token.length)
  let s = ''
  for (let i = 0; i < n; i++) s += '•'
  return s
}

function fmtTime(ts?: number): string {
  return ts ? new Date(ts).toLocaleTimeString('zh-CN', { hour12: false }) : '—'
}

export function ChannelPanel({
  status,
  onStatus,
  onClose,
}: {
  status: ChannelStatus
  onStatus: (s: ChannelStatus) => void
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [simText, setSimText] = useState('')
  const [simOut, setSimOut] = useState<string | null>(null)
  const [reveal, setReveal] = useState(false)

  const api = window.fenghou
  if (!api) return null

  const toggle = async (lan: boolean) => {
    setBusy(true)
    setErr(null)
    try {
      if (status.enabled) {
        const r = await api.disableChannel()
        onStatus(r.status)
      } else {
        const r = await api.enableChannel({ lan })
        if (r.status) onStatus(r.status)
        if (!r.ok) setErr(r.message || '开启失败')
      }
    } finally {
      setBusy(false)
    }
  }

  const renew = async () => {
    setBusy(true)
    setErr(null)
    try {
      const r = await api.renewChannelToken()
      onStatus(r.status)
      setReveal(true)
    } finally {
      setBusy(false)
    }
  }

  const clearLog = async () => {
    setBusy(true)
    try {
      const r = await api.resetChannelSessions()
      onStatus(r.status)
    } finally {
      setBusy(false)
    }
  }

  const simulate = async () => {
    const t = simText.trim()
    if (!t) return
    setBusy(true)
    setSimOut(null)
    try {
      const r = await api.simulateRemote(t)
      setSimOut(r.ok ? r.reply || '（空回复）' : '失败：' + (r.error || r.reason || '未知'))
      onStatus(await api.channelStatus())
    } finally {
      setBusy(false)
    }
  }

  const addr = status.lan ? status.lanIp || '<本机IP>' : '127.0.0.1'
  const accessUrl = status.enabled ? 'http://' + addr + ':' + status.port + '/' : ''

  const statRows: Array<[string, number]> = [
    ['收到', status.snapshot.stats.received || 0],
    ['完成', status.snapshot.stats.done || 0],
    ['失败', status.snapshot.stats.failed || 0],
    ['重复忽略', status.snapshot.stats.duplicates || 0],
  ]

  return (
    <div className="overlay" onClick={onClose}>
      <div className="panel panel-wide" onClick={(e) => e.stopPropagation()}>
        <div className="panel-head">
          <h2>远控通道</h2>
          <button className="icon-btn plain" onClick={onClose} title="关闭">
            <IconX size={15} />
          </button>
        </div>

        <div className="panel-body">
          <div className={`ch-state ${status.enabled ? 'on' : 'off'}`}>
            <div className="ch-state-line">
              <strong>{status.enabled ? '正在监听' : '未开启'}</strong>
              {status.enabled && <span className="ch-url">{accessUrl}</span>}
            </div>
            <div className="field-note">
              {status.enabled
                ? '手机连同一个网络，打开上面的地址，填入令牌即可下达指令。'
                : '开启后，手机可通过局域网向这台电脑下达指令。'}
            </div>
          </div>

          <div className="ch-actions">
            {!status.enabled ? (
              <>
                <button className="send-btn" disabled={busy} onClick={() => void toggle(false)}>
                  <IconMonitor size={14} />
                  仅本机开启
                </button>
                <button className="ghost-btn" disabled={busy} onClick={() => void toggle(true)}>
                  <IconSmartphone size={14} />
                  开放到局域网
                </button>
              </>
            ) : (
              <button className="ghost-btn" disabled={busy} onClick={() => void toggle(false)}>
                <IconX size={14} />
                关闭通道
              </button>
            )}
          </div>

          {status.lan && (
            <div className="danger-note">
              <strong>局域网模式已开启：</strong>
              同一网络内的其他设备都能打开这个页面（仍必须出示令牌才能下指令）。
              在公共 WiFi 或不信任的网络下，请立刻关闭。
            </div>
          )}

          <label className="field">
            <span className="field-label">
              访问令牌
              <button className="link-btn" onClick={() => setReveal((v) => !v)}>
                <IconKey size={12} />
                {reveal ? '隐藏' : '显示'}
              </button>
              <button className="link-btn" onClick={() => void renew()} disabled={busy}>
                <IconRefresh size={12} />
                重新生成
              </button>
            </span>
            <input
              readOnly
              value={reveal ? status.token : maskToken(status.token)}
              spellCheck={false}
            />
            <span className="field-note">
              填到手机页面上。
              {status.tokenPersisted
                ? '已加密保存在本机。'
                : '当前系统不支持加密存储，令牌仅在本次运行有效。'}
              换过令牌后，手机上需要重新填。
            </span>
          </label>

          {err && <div className="test-result err">{err}</div>}

          <div className="ch-sim">
            <div className="field-label">没有手机？在这里模拟一次</div>
            <div className="ch-sim-row">
              <input
                value={simText}
                onChange={(e) => setSimText(e.target.value)}
                placeholder="例如：总结资料库里关于部署的要点"
                spellCheck={false}
              />
              <button
                className="send-btn"
                disabled={busy || !simText.trim()}
                onClick={() => void simulate()}
              >
                <IconArrowUp size={14} />
                发指令
              </button>
            </div>
            {simOut && <div className="ch-sim-out">{simOut}</div>}
            <span className="field-note">
              这条链路与手机发来的完全一致（共用同一套管线），只是不经过网络。
            </span>
          </div>

          <div className="ch-stats">
            {statRows.map((row) => (
              <div key={row[0]} className="ch-stat">
                <span className="ch-stat-num">{row[1]}</span>
                <span className="ch-stat-key">{row[0]}</span>
              </div>
            ))}
          </div>

          {status.snapshot.audit.length > 0 && (
            <div className="ch-audit">
              <div className="field-label">
                指令记录
                <button className="link-btn danger" onClick={() => void clearLog()} disabled={busy}>
                  <IconTrash size={12} />
                  清空记录
                </button>
              </div>
              <div className="ch-audit-list">
                {status.snapshot.audit.map((a, i) => (
                  <div key={i} className="ch-audit-item">
                    <span className="ch-audit-time">{fmtTime(a.at)}</span>
                    <span className={`ch-audit-res ${a.result}`}>
                      {RESULT_LABEL[a.result] || a.result}
                    </span>
                    <span className="ch-audit-text" title={a.text || a.error || ''}>
                      {a.text || a.error || '—'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="ch-note">
            <strong>关于企业微信</strong>
            企微官方通道需要企业主体认证、自建应用凭据，以及可信 IP 或长连接配置，三样齐备才能接入。
            所以本版<strong>没有</strong>接入企微，也没有预先收集那些暂时用不上的密钥。
            接入时只需新增一个通道适配器 —— 管线、会话、去重、审计这些逻辑都已就绪，不用改动。
          </div>
        </div>

        <div className="panel-foot">
          <div className="spacer" />
          <button className="send-btn" onClick={onClose}>
            <IconCheck size={14} />
            完成
          </button>
        </div>
      </div>
    </div>
  )
}
