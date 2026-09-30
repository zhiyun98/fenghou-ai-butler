'use strict'

const DEFAULT_SERVER_URL = 'http://127.0.0.1:8080'
const DEFAULT_TIMEOUT_MS = 5000

function normalizeBaseUrl(value) {
  const raw = String(value || DEFAULT_SERVER_URL).trim().replace(/\/+$/, '')
  const parsed = new URL(raw)
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('平台地址只允许 HTTP/HTTPS，且不能包含账号密码')
  }
  return raw
}

class FenghouServerClient {
  constructor(options = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl)
    this.timeoutMs = Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS
    this.accessToken = ''
  }

  setAccessToken(token) {
    this.accessToken = String(token || '')
  }

  async request(pathname, options = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await fetch(this.baseUrl + pathname, {
        ...options,
        headers: {
          accept: 'application/json',
          ...(this.accessToken ? { authorization: `Bearer ${this.accessToken}` } : {}),
          ...(options.headers || {}),
        },
        signal: controller.signal,
      })
      const body = await response.json().catch(() => null)
      if (!response.ok) {
        throw new Error((body && body.message) || '平台请求失败（HTTP ' + response.status + '）')
      }
      return body
    } catch (error) {
      if (error && error.name === 'AbortError') throw new Error('连接平台超时')
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  async health() {
    return this.request('/api/v1/platform/health')
  }

  async post(pathname, payload) {
    return this.request(pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  register(payload) { return this.post('/api/v1/auth/register', payload) }
  login(payload) { return this.post('/api/v1/auth/login', payload) }
  refresh(refreshToken) { return this.post('/api/v1/auth/refresh', { refreshToken }) }
  logout(refreshToken) { return this.post('/api/v1/auth/logout', { refreshToken }) }
  me() { return this.request('/api/v1/me') }
  registerDevice(payload) { return this.post('/api/v1/devices', payload) }
  heartbeatDevice(deviceId) { return this.post(`/api/v1/devices/${encodeURIComponent(deviceId)}/heartbeat`, {}) }
  devices() { return this.request('/api/v1/devices') }
  members() { return this.request('/api/v1/tenant/members') }
  createInvitation(role) { return this.post('/api/v1/tenant/invitations', { role }) }
  acceptInvitation(code) { return this.post('/api/v1/tenant/invitations/accept', { code }) }
  switchTenant(tenantId) { return this.post('/api/v1/auth/switch-tenant', { tenantId }) }
  auditEvents(limit = 50, offset = 0) {
    return this.request(`/api/v1/audit-events?limit=${encodeURIComponent(limit)}&offset=${encodeURIComponent(offset)}`)
  }
  changePassword(currentPassword, newPassword) {
    return this.post('/api/v1/auth/change-password', { currentPassword, newPassword })
  }
  changeMemberRole(userId, role) {
    return this.request(`/api/v1/tenant/members/${encodeURIComponent(userId)}/role`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role }),
    })
  }
  removeMember(userId) {
    return this.request(`/api/v1/tenant/members/${encodeURIComponent(userId)}`, { method: 'DELETE' })
  }
  revokeDevice(deviceId) {
    return this.request(`/api/v1/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' })
  }
  agents() { return this.request('/api/v1/agents') }
  agent(agentId) { return this.request(`/api/v1/agents/${encodeURIComponent(agentId)}`) }
  createAgent(payload) { return this.post('/api/v1/agents', payload) }
  updateAgent(agentId, payload) {
    return this.request(`/api/v1/agents/${encodeURIComponent(agentId)}`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    })
  }
  publishAgent(agentId) { return this.post(`/api/v1/agents/${encodeURIComponent(agentId)}/publish`, {}) }
  archiveAgent(agentId) { return this.request(`/api/v1/agents/${encodeURIComponent(agentId)}`, { method: 'DELETE' }) }
  tasks(limit = 50) { return this.request(`/api/v1/tasks?limit=${encodeURIComponent(limit)}`) }
  taskEvents(taskId, limit = 100) {
    return this.request(`/api/v1/tasks/${encodeURIComponent(taskId)}/events?limit=${encodeURIComponent(limit)}`)
  }
  createTask(payload, idempotencyKey) {
    return this.request('/api/v1/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
      body: JSON.stringify(payload),
    })
  }
  cancelTask(taskId) { return this.post(`/api/v1/tasks/${encodeURIComponent(taskId)}/cancel`, {}) }
  retryTask(taskId) { return this.post(`/api/v1/tasks/${encodeURIComponent(taskId)}/retry`, {}) }
  claimTask(deviceId) { return this.post(`/api/v1/devices/${encodeURIComponent(deviceId)}/tasks/claim`, {}) }
  startTask(taskId, leaseToken) {
    return this.request(`/api/v1/tasks/${encodeURIComponent(taskId)}/start`, {
      method: 'POST', headers: { 'x-task-lease': leaseToken },
    })
  }
  renewTaskLease(taskId, leaseToken) {
    return this.request(`/api/v1/tasks/${encodeURIComponent(taskId)}/lease/renew`, {
      method: 'POST', headers: { 'x-task-lease': leaseToken },
    })
  }
  reportTaskEvent(taskId, leaseToken, eventType, summary, details) {
    return this.request(`/api/v1/tasks/${encodeURIComponent(taskId)}/events`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-task-lease': leaseToken },
      body: JSON.stringify({ eventType, summary, details }),
    })
  }
  completeTask(taskId, leaseToken, result) {
    return this.request(`/api/v1/tasks/${encodeURIComponent(taskId)}/complete`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-task-lease': leaseToken },
      body: JSON.stringify({ result }),
    })
  }
  failTask(taskId, leaseToken, errorCode, result) {
    return this.request(`/api/v1/tasks/${encodeURIComponent(taskId)}/fail`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-task-lease': leaseToken },
      body: JSON.stringify({ errorCode, result }),
    })
  }
  approvals(status = 'PENDING', limit = 50) {
    return this.request(`/api/v1/approvals?status=${encodeURIComponent(status)}&limit=${encodeURIComponent(limit)}`)
  }
  /* ---------------- 团队定义（联合会话） ----------------
     ⚠️ 这几个方法**读写的是团队配置**，不执行任何东西。
     成员用内置短 id（general/docs/…）或 UUID 都可以，服务端两侧都认。
     真正的编排仍在本机 `agent-runtime/orchestrator.cjs`。 */
  teams() { return this.request('/api/v1/teams') }
  team(teamId) { return this.request(`/api/v1/teams/${encodeURIComponent(teamId)}`) }
  createTeam(payload) { return this.post('/api/v1/teams', payload) }
  updateTeam(teamId, payload) {
    return this.request(`/api/v1/teams/${encodeURIComponent(teamId)}`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    })
  }
  archiveTeam(teamId) {
    return this.request(`/api/v1/teams/${encodeURIComponent(teamId)}`, { method: 'DELETE' })
  }
  decideApproval(approvalId, decision, note) {
    return this.post(`/api/v1/approvals/${encodeURIComponent(approvalId)}/decision`, { decision, note })
  }
  requestApproval(taskId, payload, idempotencyKey) {
    return this.request(`/api/v1/tasks/${encodeURIComponent(taskId)}/approvals`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
      body: JSON.stringify(payload),
    })
  }
  consumeApproval(approvalId, actionType, args) {
    return this.post(`/api/v1/approvals/${encodeURIComponent(approvalId)}/consume`, { actionType, arguments: args })
  }
}

module.exports = { FenghouServerClient, normalizeBaseUrl, DEFAULT_SERVER_URL }
