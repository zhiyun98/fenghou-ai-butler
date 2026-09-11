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
  }

  async request(pathname, options = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await fetch(this.baseUrl + pathname, {
        ...options,
        headers: {
          accept: 'application/json',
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
}

module.exports = { FenghouServerClient, normalizeBaseUrl, DEFAULT_SERVER_URL }
