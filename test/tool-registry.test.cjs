'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { ToolRegistry, actionFingerprint, canonicalize, validateArgs } = require('../app/tool-registry.cjs')

function registryWithTools() {
  const registry = new ToolRegistry()
  registry.register({
    name: 'workspace.read',
    description: '读取工作区文件',
    risk: 'READ',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
  }, async (args) => ({ content: `read:${args.path}` }))
  registry.register({
    name: 'workspace.write',
    description: '写入工作区文件',
    risk: 'HIGH',
  }, async (args) => ({ written: args.path }))
  return registry
}

test('canonicalizes nested object keys and creates stable fingerprints', () => {
  const first = { path: 'report.md', options: { overwrite: false, encoding: 'utf8' } }
  const second = { options: { encoding: 'utf8', overwrite: false }, path: 'report.md' }
  assert.deepEqual(canonicalize(first), canonicalize(second))
  assert.equal(actionFingerprint('workspace.write', first), actionFingerprint('workspace.write', second))
})

test('executes a granted read-only tool without approval', async () => {
  const registry = registryWithTools()
  const result = await registry.execute('workspace.read', { path: 'README.md' }, {
    grants: ['workspace.read'],
  })
  assert.deepEqual(result, { content: 'read:README.md' })
})

test('rejects a tool missing from the agent grants', async () => {
  const registry = registryWithTools()
  await assert.rejects(
    registry.execute('workspace.read', { path: 'README.md' }, { grants: [] }),
    /未获得工具授权/,
  )
})

test('requires an exact consumed approval for a high-risk action', async () => {
  const registry = registryWithTools()
  const args = { path: 'report.md', content: 'approved' }
  const grants = ['workspace.write']

  await assert.rejects(
    registry.execute('workspace.write', args, { grants }),
    (error) => error.code === 'TOOL_APPROVAL_REQUIRED' && error.risk === 'HIGH',
  )
  await assert.rejects(
    registry.execute('workspace.write', { ...args, content: 'changed' }, {
      grants,
      approval: { fingerprint: actionFingerprint('workspace.write', args), consumed: true },
    }),
    (error) => error.code === 'TOOL_APPROVAL_REQUIRED',
  )

  const result = await registry.execute('workspace.write', args, {
    grants,
    approval: { fingerprint: actionFingerprint('workspace.write', args), consumed: true },
  })
  assert.deepEqual(result, { written: 'report.md' })
})

/* ---------------- 入参校验 ----------------
 * inputSchema 此前只是「声明」：发给模型当 parameters，本地从不校验。
 * 这里把它变成真约束，重点是「非法参数必须在审批之前就被挡掉」。
 */

function strictRegistry() {
  const registry = new ToolRegistry()
  registry.register({
    name: 'workspace.write',
    description: '写入文件',
    risk: 'HIGH',
    inputSchema: {
      type: 'object',
      required: ['path', 'content'],
      additionalProperties: false,
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 200 },
        content: { type: 'string' },
        overwrite: { type: 'boolean' },
        mode: { type: 'string', enum: ['append', 'replace'] },
      },
    },
  }, async (args) => ({ written: args.path }))
  return registry
}

test('缺必填字段会被拒绝，且错误里指出了是哪个字段', async () => {
  const registry = strictRegistry()
  await assert.rejects(
    registry.execute('workspace.write', { path: 'a.md' }, { grants: ['workspace.write'] }),
    (error) => error.code === 'TOOL_ARGS_INVALID' && error.details.some((item) => item.includes('content')),
  )
})

test('类型不符会被拒绝', async () => {
  const registry = strictRegistry()
  await assert.rejects(
    registry.execute('workspace.write', { path: 'a.md', content: 123 }, { grants: ['workspace.write'] }),
    (error) => error.code === 'TOOL_ARGS_INVALID' && error.details.some((item) => item.includes('应为 string')),
  )
})

test('枚举外的取值会被拒绝', async () => {
  const registry = strictRegistry()
  await assert.rejects(
    registry.execute('workspace.write', { path: 'a.md', content: 'x', mode: 'delete' }, { grants: ['workspace.write'] }),
    (error) => error.code === 'TOOL_ARGS_INVALID' && error.details.some((item) => item.includes('只能是')),
  )
})

test('字符串长度上下限会生效', async () => {
  const registry = strictRegistry()
  await assert.rejects(
    registry.execute('workspace.write', { path: '', content: 'x' }, { grants: ['workspace.write'] }),
    (error) => error.code === 'TOOL_ARGS_INVALID' && error.details.some((item) => item.includes('不能少于')),
  )
  await assert.rejects(
    registry.execute('workspace.write', { path: 'a'.repeat(201), content: 'x' }, { grants: ['workspace.write'] }),
    (error) => error.code === 'TOOL_ARGS_INVALID' && error.details.some((item) => item.includes('不能超过')),
  )
})

test('夹带未声明字段会被拒绝，而不是静默忽略', async () => {
  // 静默忽略会让模型以为参数生效了；显式拒绝才能让模型改正
  const registry = strictRegistry()
  await assert.rejects(
    registry.execute('workspace.write', { path: 'a.md', content: 'x', sudo: true }, { grants: ['workspace.write'] }),
    (error) => error.code === 'TOOL_ARGS_INVALID' && error.details.some((item) => item.includes('sudo')),
  )
})

test('未声明 additionalProperties 的工具不限制未知字段', async () => {
  const registry = new ToolRegistry()
  registry.register({
    name: 'demo.ping', description: '演示', risk: 'READ',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  }, async (args) => ({ ok: true, text: args.text }))
  const result = await registry.execute('demo.ping', { text: 'hi', extra: 1 }, { grants: ['demo.ping'] })
  assert.deepEqual(result, { ok: true, text: 'hi' })
})

test('未声明 schema 的工具默认宽松（不约束参数）', async () => {
  const registry = new ToolRegistry()
  registry.register({ name: 'demo.loose', description: '演示', risk: 'READ' }, async () => ({ ok: true }))
  const result = await registry.execute('demo.loose', { anything: 1 }, { grants: ['demo.loose'] })
  assert.deepEqual(result, { ok: true })
})

test('入参不是对象会被拒绝', async () => {
  const registry = strictRegistry()
  for (const bad of ['a.md', 42, ['a.md'], true]) {
    await assert.rejects(
      registry.execute('workspace.write', bad, { grants: ['workspace.write'] }),
      (error) => error.code === 'TOOL_ARGS_INVALID',
      `入参 ${JSON.stringify(bad)} 应被拒绝`,
    )
  }
})

test('非法参数在请求审批之前就被挡下', async () => {
  // 让用户去批准一个参数本身就不合法的动作毫无意义，
  // 而且驳回理由应该是可读的参数问题，不是「用户拒绝了」。
  const registry = strictRegistry()
  await assert.rejects(
    registry.execute('workspace.write', { path: 'a.md' }, { grants: ['workspace.write'] }),
    (error) => error.code === 'TOOL_ARGS_INVALID',
  )
})

test('validateArgs 可直接用于展示，返回逐条原因', () => {
  const schema = { type: 'object', required: ['q'], properties: { q: { type: 'string' } }, additionalProperties: false }
  assert.equal(validateArgs(schema, { q: 'x' }).ok, true)
  const checked = validateArgs(schema, { q: 1, z: 2 })
  assert.equal(checked.ok, false)
  assert.equal(checked.errors.length, 2)
})
