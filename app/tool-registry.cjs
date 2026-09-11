'use strict'

const crypto = require('node:crypto')

const RISK_ORDER = Object.freeze({ READ: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 })

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((out, key) => {
      out[key] = canonicalize(value[key])
      return out
    }, {})
  }
  return value
}

function actionFingerprint(toolName, args) {
  return crypto.createHash('sha256')
    .update(String(toolName) + '\n' + JSON.stringify(canonicalize(args || {})), 'utf8')
    .digest('hex')
}

class ToolRegistry {
  constructor() {
    this.tools = new Map()
  }

  register(definition, handler) {
    const name = String(definition && definition.name || '').trim()
    const risk = String(definition && definition.risk || '').toUpperCase()
    if (!/^[a-z][a-z0-9_.-]{2,79}$/.test(name)) throw new Error('工具名称不合法')
    if (!(risk in RISK_ORDER)) throw new Error('工具风险等级不合法')
    if (this.tools.has(name)) throw new Error('工具重复注册：' + name)
    if (typeof handler !== 'function') throw new Error('工具处理器缺失：' + name)
    const tool = Object.freeze({
      name,
      description: String(definition.description || ''),
      risk,
      requiresApproval: risk !== 'READ',
      inputSchema: Object.freeze(definition.inputSchema || { type: 'object', additionalProperties: false }),
      handler,
    })
    this.tools.set(name, tool)
    return tool
  }

  describe(grants = []) {
    const allowed = new Set(grants.map(String))
    return [...this.tools.values()].filter((tool) => allowed.has(tool.name)).map((tool) => ({
      name: tool.name,
      description: tool.description,
      risk: tool.risk,
      requiresApproval: tool.requiresApproval,
      inputSchema: tool.inputSchema,
    }))
  }

  catalog() {
    return [...this.tools.values()].map((tool) => ({
      name: tool.name, description: tool.description, risk: tool.risk,
      requiresApproval: tool.requiresApproval, inputSchema: tool.inputSchema,
    }))
  }

  get(name) {
    const tool = this.tools.get(String(name))
    if (!tool) throw new Error('未知工具：' + name)
    return tool
  }

  async execute(name, args, context = {}) {
    const tool = this.get(name)
    const grants = new Set((context.grants || []).map(String))
    if (!grants.has(tool.name)) throw new Error('智能体未获得工具授权：' + tool.name)
    if (tool.requiresApproval) {
      const expected = actionFingerprint(tool.name, args)
      if (!context.approval || context.approval.fingerprint !== expected || context.approval.consumed !== true) {
        const error = new Error('工具动作尚未获得一次性审批：' + tool.name)
        error.code = 'TOOL_APPROVAL_REQUIRED'
        error.fingerprint = expected
        error.risk = tool.risk
        throw error
      }
    }
    return tool.handler(args || {}, context)
  }
}

module.exports = { ToolRegistry, actionFingerprint, canonicalize, RISK_ORDER }
