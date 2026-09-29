/* ============================================================
 * 收件箱来源分类 · 单测
 *
 * 重点钉住：
 *   1. 分类**受控**（非法值不当成合法类型）；
 *   2. 旧数据能**推断**，且推断**保守**（拿不准归 other，不猜）；
 *   3. 分组顺序稳定、空组不出现、`other` 永远最后；
 *   4. 绝不抛错（收件箱是老板的处置入口，不能因为一条脏数据崩掉）。
 * ============================================================ */

const test = require('node:test')
const assert = require('node:assert/strict')

const K = require('../app/inbox-kind.cjs')

test('显式 kind 合法时直接采用', () => {
  assert.equal(K.inferKind({ kind: 'task' }), K.KIND_TASK)
  assert.equal(K.inferKind({ kind: 'job' }), K.KIND_JOB)
  assert.equal(K.inferKind({ kind: 'team' }), K.KIND_TEAM)
  assert.equal(K.inferKind({ kind: 'approval' }), K.KIND_APPROVAL)
})

test('显式 kind 大小写/空格归一', () => {
  assert.equal(K.inferKind({ kind: '  TASK ' }), K.KIND_TASK)
})

test('🔴 非法 kind 不被当成合法类型，回落推断', () => {
  assert.equal(K.inferKind({ kind: '乱写的', source: '' }), K.KIND_OTHER)
  assert.equal(K.normalizeKind('乱写的'), '')
})

test('旧数据：按 sourceId 前缀推断（系统生成的 id 更可靠）', () => {
  assert.equal(K.inferKind({ sourceId: 'team-abc123' }), K.KIND_TEAM)
  assert.equal(K.inferKind({ sourceId: 'job-xyz' }), K.KIND_JOB)
  assert.equal(K.inferKind({ sourceId: 'job42' }), K.KIND_JOB)
  // 定时任务的 id 就是这个形状（main.cjs 投递时传的 taskId）
  assert.equal(K.inferKind({ sourceId: 'task-seed-2', source: '后台作业汇总' }), K.KIND_TASK)
  assert.equal(K.inferKind({ sourceId: 'task42' }), K.KIND_TASK)
})

test('旧数据：source 精确等于「后台作业」判为 job', () => {
  assert.equal(K.inferKind({ source: '后台作业' }), K.KIND_JOB)
  assert.equal(K.inferKind({ source: '  后台作业  ' }), K.KIND_JOB)
})

test('🔴 source 用全等而非包含 —— 用户任务名叫「后台作业汇总」不该被判成 job', () => {
  /* 这正是「不猜」的落点：用户自定义名字里含关键词，
     用 includes 会误判，导致老板按错误类型批量处置。 */
  assert.equal(K.inferKind({ source: '后台作业汇总' }), K.KIND_OTHER)
  assert.equal(K.inferKind({ source: '每日后台作业检查' }), K.KIND_OTHER)
})

test('🔴 认不出来一律 other —— 不猜成具体类型', () => {
  assert.equal(K.inferKind({}), K.KIND_OTHER)
  assert.equal(K.inferKind(null), K.KIND_OTHER)
  assert.equal(K.inferKind({ source: '我的定时任务' }), K.KIND_OTHER, '只有名字不能断定是定时任务')
})

test('🔴 sourceId 前缀优先于 source 全等 —— 系统 id 比用户起的名字可信', () => {
  /* 定时任务恰好叫「后台作业」时：source 全等会说 job，但它是 task 投递的。
     顺序错了就会把定时任务错分到后台作业组。 */
  assert.equal(K.inferKind({ sourceId: 'task-1', source: '后台作业' }), K.KIND_TASK)
  assert.equal(K.inferKind({ sourceId: 'team-1', source: '后台作业' }), K.KIND_TEAM)
  assert.equal(K.inferKind({ sourceId: 'job-1', source: '后台作业' }), K.KIND_JOB)
})

test('分组：按 KIND_META 顺序，空组不出现', () => {
  const groups = K.groupByKind([
    { id: '1', kind: 'job' },
    { id: '2', kind: 'task' },
    { id: '3', kind: 'task' },
  ])
  assert.deepEqual(groups.map((g) => g.kind), [K.KIND_TASK, K.KIND_JOB], 'task 应排在 job 前，且没有空组')
  assert.equal(groups[0].items.length, 2)
  assert.equal(groups[1].items.length, 1)
})

test('🔴 approval 组排在最前（它更紧急）', () => {
  const groups = K.groupByKind([
    { id: '1', kind: 'task' },
    { id: '2', kind: 'approval' },
  ])
  assert.equal(groups[0].kind, K.KIND_APPROVAL, '待批动作必须排在定时任务之前')
})

test('other 永远排在最后', () => {
  const groups = K.groupByKind([
    { id: '1', source: '认不出来的' },
    { id: '2', kind: 'task' },
    { id: '3', kind: 'job' },
  ])
  assert.equal(groups[groups.length - 1].kind, K.KIND_OTHER, 'other 必须在最后，不能插在中间')
})

test('🔴 分组不丢条目 —— 每组之和等于输入条数', () => {
  const input = [
    { id: '1', kind: 'task' },
    { id: '2', sourceId: 'team-1' },
    { id: '3', source: '后台作业' },
    { id: '4' },
    { id: '5', kind: 'task' },
  ]
  const groups = K.groupByKind(input)
  const total = groups.reduce((n, g) => n + g.items.length, 0)
  assert.equal(total, input.length, '分完组条数不能变少 —— 丢了条目老板就看不见了')
})

test('每组都带 label 与 hint（界面直接渲染）', () => {
  const groups = K.groupByKind([{ id: '1', kind: 'task' }])
  assert.ok(groups[0].label, '缺 label')
  assert.ok(groups[0].hint, '缺 hint')
})

test('pendingByKind：只数待处置，按 KIND_META 顺序', () => {
  const out = K.pendingByKind([
    { id: '1', kind: 'task', status: 'pending' },
    { id: '2', kind: 'task', status: 'accepted' },
    { id: '3', kind: 'job', status: 'pending' },
    { id: '4', kind: 'approval', status: 'pending' },
  ])
  assert.deepEqual(out.map((o) => o.kind), [K.KIND_APPROVAL, K.KIND_TASK, K.KIND_JOB])
  assert.equal(out.find((o) => o.kind === K.KIND_TASK).count, 1, '已采纳的不该计入待处置')
})

test('pendingByKind：没有待处置时返回空数组', () => {
  assert.deepEqual(K.pendingByKind([{ id: '1', kind: 'task', status: 'accepted' }]), [])
  assert.deepEqual(K.pendingByKind([]), [])
})

test('🔴 脏输入不抛错', () => {
  assert.doesNotThrow(() => K.groupByKind(null))
  assert.doesNotThrow(() => K.groupByKind(undefined))
  assert.doesNotThrow(() => K.groupByKind([null, undefined, 1, 'x', []]))
  assert.doesNotThrow(() => K.pendingByKind(null))
  assert.doesNotThrow(() => K.inferKind(42))
  assert.doesNotThrow(() => K.inferKind('x'))
  // 非对象条目应被跳过，而不是让整组炸掉
  const groups = K.groupByKind([null, { id: '1', kind: 'task' }, 'x'])
  assert.equal(groups.reduce((n, g) => n + g.items.length, 0), 1)
})

test('KIND_META 覆盖全部受控类型', () => {
  const kinds = K.KIND_META.map((m) => m.kind)
  for (const k of [K.KIND_TASK, K.KIND_JOB, K.KIND_TEAM, K.KIND_APPROVAL, K.KIND_OTHER]) {
    assert.ok(kinds.includes(k), 'KIND_META 漏了 ' + k)
  }
  assert.equal(new Set(kinds).size, kinds.length, 'KIND_META 有重复项')
})
