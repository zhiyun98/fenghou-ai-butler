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

/* ============================================================
 * 入参校验
 *
 * 此前 inputSchema 只是「声明」—— 它被发给模型当 parameters，但本地从不校验。
 * 于是模型的越界参数（类型不对、缺必填、夹带未声明字段）会一路走到处理器里，
 * 轻则行为诡异、重则被当成合法输入。这里把它补成真正的约束。
 *
 * 只实现本项目实际用到的关键字，不做完整的 JSON Schema ——
 * 覆盖面越大越容易和「我以为校验了」产生落差，不如小而明确。
 * ============================================================ */

const TYPE_CHECKS = {
  string: (value) => typeof value === 'string',
  number: (value) => typeof value === 'number' && Number.isFinite(value),
  integer: (value) => typeof value === 'number' && Number.isInteger(value),
  boolean: (value) => typeof value === 'boolean',
  object: (value) => value !== null && typeof value === 'object' && !Array.isArray(value),
  array: (value) => Array.isArray(value),
  null: (value) => value === null,
}

function describeType(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/** 位置前缀：顶层为空串，不能拼出一个多余的前导空格。 */
function at(where) {
  return where ? where + ' ' : ''
}

function validateValue(schema, value, where, errors) {
  if (!schema || typeof schema !== 'object') return
  if (schema.type && TYPE_CHECKS[schema.type] && !TYPE_CHECKS[schema.type](value)) {
    errors.push(`${at(where)}类型应为 ${schema.type}，实际为 ${describeType(value)}`)
    return
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${at(where)}只能是 ${schema.enum.map((item) => JSON.stringify(item)).join(' / ')}`)
  }
  if (typeof value === 'string') {
    if (Number.isFinite(schema.minLength) && value.length < schema.minLength) {
      errors.push(`${at(where)}长度不能少于 ${schema.minLength}`)
    }
    if (Number.isFinite(schema.maxLength) && value.length > schema.maxLength) {
      errors.push(`${at(where)}长度不能超过 ${schema.maxLength}`)
    }
  }
  if (typeof value === 'number') {
    if (Number.isFinite(schema.minimum) && value < schema.minimum) errors.push(`${at(where)}不能小于 ${schema.minimum}`)
    if (Number.isFinite(schema.maximum) && value > schema.maximum) errors.push(`${at(where)}不能大于 ${schema.maximum}`)
  }
  if (Array.isArray(value) && schema.items) {
    value.forEach((item, index) => validateValue(schema.items, item, `${where}[${index}]`, errors))
  }
  if (schema.properties && value !== null && typeof value === 'object' && !Array.isArray(value)) {
    validateProperties(schema, value, where, errors)
  }
}

function validateProperties(schema, value, where, errors) {
  const required = Array.isArray(schema.required) ? schema.required : []
  for (const key of required) {
    if (value[key] === undefined) errors.push(`${at(where)}缺少必填字段 ${key}`)
  }
  const declared = schema.properties || {}
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue
    const path = where ? where + '.' + key : key
    if (declared[key]) {
      validateValue(declared[key], item, path, errors)
      continue
    }
    // 只有显式声明 additionalProperties:false 才拒绝未知字段 —— 忠实于工具自己声明的契约。
    // 这样「模型夹带未声明参数」会变成一条可读错误回给模型，而不是被静默忽略。
    if (schema.additionalProperties === false) {
      errors.push(`${path} 不是该工具声明的参数`)
    }
  }
}

/**
 * 校验工具入参。返回 { ok, errors }，不抛错 —— 由调用方决定怎么呈现。
 * 不合法时**不能**靠「忽略多余字段」蒙过去：那会让模型以为参数生效了。
 */
function validateArgs(schema, args) {
  const value = args === undefined || args === null ? {} : args
  if (typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, errors: ['入参必须是一个对象，实际为 ' + describeType(value) + ''] }
  }
  const errors = []
  validateProperties(schema || {}, value, '', errors)
  return { ok: errors.length === 0, errors }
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
      // 默认宽松：没声明 schema 就不约束参数。
      // 不能默认 additionalProperties:false —— 那会让「未声明 schema 的工具拒绝一切参数」，
      // 而声明了 schema 的工具会自己写上 false，严格程度由工具自己决定。
      inputSchema: Object.freeze(definition.inputSchema || { type: 'object' }),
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
    // 先校验入参再谈审批：让用户去批准一个参数本身就不合法的动作没有意义，
    // 而且驳回理由应当是可读的参数问题，不是「用户拒绝了」。
    const checked = validateArgs(tool.inputSchema, args)
    if (!checked.ok) {
      const error = new Error('工具入参不合法：' + checked.errors.join('；'))
      error.code = 'TOOL_ARGS_INVALID'
      error.details = checked.errors
      throw error
    }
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

module.exports = { ToolRegistry, actionFingerprint, canonicalize, validateArgs, RISK_ORDER }
