'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { ToolRegistry, actionFingerprint, canonicalize } = require('../app/tool-registry.cjs')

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
