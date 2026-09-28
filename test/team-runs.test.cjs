'use strict'

/**
 * 联合会话执行记录（team-runs.cjs）单测。
 *
 * 这个模块存在的理由只有一个：**跑过的分析不能丢**。
 * 所以断言的重点不是「字段对不对」，而是：
 *   - 落盘了没有（真的写进文件了吗）
 *   - 读回来还对不对（尤其是文本与 token）
 *   - 坏输入会不会污染数据（ok=true 但 text 为空的「绿标空白」）
 *   - 有没有偷偷多存不该存的东西
 */

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { TeamRunStore, limits } = require('../app/team-runs.cjs')

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fh-teamruns-'))

/** 造一条正常的报告（形状与 orchestrator.runTeam 的返回一致） */
function makeReport(over) {
  return {
    teamId: 't1',
    teamName: '合同风险会诊',
    input: '帮我看这份合作协议的主要风险',
    ok: true,
    results: [
      { agentId: 'a1', name: '法务', ok: true, text: '第 3 条违约责任不对等。', tokensUsed: 120 },
      { agentId: 'a2', name: '财务', ok: true, text: '付款周期偏长。', tokensUsed: 90 },
    ],
    summary: { ok: true, text: '共识：付款与违约条款都要改。', tokensUsed: 60 },
    tokensUsed: 270,
    budget: 60000,
    budgetReached: false,
    skipped: 0,
    stopReason: '',
    succeeded: 2,
    failed: 0,
    conversationId: 'cabc',
    ...(over || {}),
  }
}

test('落盘后再读回来，文本与 token 都对得上', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'team-runs.json')

  const s1 = new TeamRunStore({ getPath: () => file })
  s1.load()
  const saved = s1.add(makeReport())

  assert.ok(fs.existsSync(file), '必须真的写出文件')
  assert.equal(saved.tokensUsed, 270)

  // 换一个实例读，证明是从磁盘来的而不是内存残留
  const s2 = new TeamRunStore({ getPath: () => file })
  s2.load()
  const list = s2.list()
  assert.equal(list.length, 1)
  assert.equal(list[0].teamName, '合同风险会诊')
  assert.equal(list[0].input, '帮我看这份合作协议的主要风险')
  assert.equal(list[0].results.length, 2)
  assert.equal(list[0].results[0].text, '第 3 条违约责任不对等。')
  assert.equal(list[0].results[0].tokensUsed, 120)
  assert.equal(list[0].summary.text, '共识：付款与违约条款都要改。')
  assert.equal(list[0].tokensUsed, 270)
  assert.equal(list[0].conversationId, 'cabc')
})

test('最新的排最前 —— 回看时最想看的就是刚跑的那次', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'team-runs.json')
  const s = new TeamRunStore({ getPath: () => file })
  s.load()
  s.add(makeReport({ input: '第一次', createdAt: 1000 }))
  s.add(makeReport({ input: '第二次', createdAt: 2000 }))
  s.add(makeReport({ input: '第三次', createdAt: 3000 }))
  assert.deepEqual(
    s.list().map((r) => r.input),
    ['第三次', '第二次', '第一次'],
  )
})

test('🔴 ok=true 但正文为空的成员，必须转成失败', () => {
  // 一条「绿标 + 空白正文」的记录会让人以为是自己漏看了，实际是数据坏了。
  // 界面上它就是「跑过了但什么都没说」，比明确报失败更糟。
  const dir = tmpDir()
  const file = path.join(dir, 'team-runs.json')
  const s = new TeamRunStore({ getPath: () => file })
  s.load()
  const rec = s.add(
    makeReport({
      results: [
        { agentId: 'a1', name: '法务', ok: true, text: '   ', tokensUsed: 10 },
        { agentId: 'a2', name: '财务', ok: true, text: '', tokensUsed: 0 },
        { agentId: 'a3', name: '技术', ok: true, text: '正常输出', tokensUsed: 5 },
      ],
    }),
  )
  assert.equal(rec.results[0].ok, false, '空白正文不能算成功')
  assert.equal(rec.results[0].text, '')
  assert.ok(rec.results[0].error, '失败的必须带原因，不能是空')
  assert.equal(rec.results[1].ok, false)
  assert.equal(rec.results[2].ok, true, '正常的不能被误伤')

  // 重新读一遍也要是同样的判定 —— 不能只有内存里对、落盘后又变回成功
  const s2 = new TeamRunStore({ getPath: () => file })
  s2.load()
  assert.equal(s2.list()[0].results[0].ok, false)
  assert.equal(s2.list()[0].results[2].ok, true)
})

test('succeeded / failed 缺失时按实际结果推导', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'team-runs.json')
  const s = new TeamRunStore({ getPath: () => file })
  s.load()
  const rec = s.add({
    teamId: 't1',
    teamName: 'x',
    input: 'q',
    ok: true,
    results: [
      { agentId: 'a', name: 'A', ok: true, text: '好' },
      { agentId: 'b', name: 'B', ok: false, error: '炸了' },
    ],
  })
  assert.equal(rec.succeeded, 1)
  assert.equal(rec.failed, 1)
})

test('跳过的成员保留 skipped 标记 —— 「有几个没跑」是必须让人看见的', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'team-runs.json')
  const s = new TeamRunStore({ getPath: () => file })
  s.load()
  const rec = s.add(
    makeReport({
      skipped: 2,
      budgetReached: true,
      stopReason: 'TOKEN_BUDGET_REACHED',
      results: [{ agentId: 'a1', name: '法务', ok: false, skipped: true, error: '预算到顶，未启动' }],
    }),
  )
  assert.equal(rec.skipped, 2)
  assert.equal(rec.budgetReached, true)
  assert.equal(rec.results[0].skipped, true)
  assert.equal(rec.stopReason, 'TOKEN_BUDGET_REACHED')
})

test('坏输入不炸：null / 非对象 / 缺字段都兜得住', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'team-runs.json')
  const s = new TeamRunStore({ getPath: () => file })
  s.load()

  const a = s.add(null)
  assert.equal(a.results.length, 0)
  assert.equal(a.teamName, '未命名团队')
  assert.equal(a.input, '')
  assert.equal(a.summary, null)

  const b = s.add({ results: 'not-an-array', tokensUsed: 'abc', skipped: -5 })
  assert.equal(b.results.length, 0)
  assert.equal(b.tokensUsed, 0, '非法数字要落到 0，不能 NaN 写进文件')
  assert.equal(b.skipped, 0)

  const c = s.add({ summary: 'nope' })
  assert.equal(c.summary, null)
})

test('文件损坏 / 不存在时不抛错，退化成空列表', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'team-runs.json')

  const s1 = new TeamRunStore({ getPath: () => file })
  assert.deepEqual(s1.load(), [], '文件不存在属首次运行')

  fs.writeFileSync(file, '{ 这不是 JSON', 'utf8')
  const s2 = new TeamRunStore({ getPath: () => file })
  assert.deepEqual(s2.load(), [], '坏文件宁可丢掉也不能带着跑')

  fs.writeFileSync(file, '[1, 2, "x"]', 'utf8')
  const s3 = new TeamRunStore({ getPath: () => file })
  assert.equal(s3.load().length, 3, '元素不是对象也要能兜住')
  assert.equal(s3.list()[0].teamName, '未命名团队')
})

test('clear() 只清内存，不动磁盘 —— 切账户时不能被误当成删除', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'team-runs.json')
  const s = new TeamRunStore({ getPath: () => file })
  s.load()
  s.add(makeReport())
  s.clear()
  assert.equal(s.list().length, 0, '内存已清空')
  assert.ok(fs.existsSync(file), '磁盘上的文件还在')
  assert.equal(s.load().length, 1, '重新 load 能拿回来')
})

test('remove / clearAll 真的删掉，且落盘后不复活', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'team-runs.json')
  const s = new TeamRunStore({ getPath: () => file })
  s.load()
  const a = s.add(makeReport({ input: 'A' }))
  s.add(makeReport({ input: 'B' }))

  assert.equal(s.remove([a.id]), 1)
  assert.equal(s.remove(['不存在的 id']), 0)

  const s2 = new TeamRunStore({ getPath: () => file })
  s2.load()
  assert.equal(s2.list().length, 1, '删掉的不能复活')
  assert.equal(s2.list()[0].input, 'B')

  assert.equal(s2.clearAll(), 1)
  const s3 = new TeamRunStore({ getPath: () => file })
  s3.load()
  assert.equal(s3.list().length, 0)
})

test('条数上限：超出后丢最旧的，不无限增长', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'team-runs.json')
  const s = new TeamRunStore({ getPath: () => file })
  s.load()
  for (let i = 0; i < limits.MAX_RUNS + 10; i += 1) {
    s.add(makeReport({ input: 'q' + i, createdAt: 1000 + i }))
  }
  assert.equal(s.count(), limits.MAX_RUNS)
  // 留下的是最新的那批
  assert.equal(s.list()[0].input, 'q' + (limits.MAX_RUNS + 9))
})

test('超长文本被截断，不会把文件撑爆', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'team-runs.json')
  const s = new TeamRunStore({ getPath: () => file })
  s.load()
  const huge = 'x'.repeat(limits.MAX_TEXT + 5000)
  const rec = s.add(makeReport({ results: [{ agentId: 'a', name: 'A', ok: true, text: huge }] }))
  assert.equal(rec.results[0].text.length, limits.MAX_TEXT)
})

test('按 teamId 过滤', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'team-runs.json')
  const s = new TeamRunStore({ getPath: () => file })
  s.load()
  s.add(makeReport({ teamId: 't1' }))
  s.add(makeReport({ teamId: 't2' }))
  s.add(makeReport({ teamId: 't1' }))
  assert.equal(s.list({ teamId: 't1' }).length, 2)
  assert.equal(s.list({ teamId: 't2' }).length, 1)
  assert.equal(s.list({ teamId: 't3' }).length, 0)
  assert.equal(s.list().length, 3)
})

test('🔴 记录里不许出现「可执行」味道的字段', () => {
  // 这个 store 是记录层，不是执行层。若有人往里加 tools / execute / 自动重跑
  // 这类字段，就等于给「用记录绕过审批门」开了口子。
  const dir = tmpDir()
  const file = path.join(dir, 'team-runs.json')
  const s = new TeamRunStore({ getPath: () => file })
  s.load()
  const rec = s.add(makeReport({ tools: ['workspace.write'], execute: true, autoRun: true }))
  for (const bad of ['tools', 'execute', 'autoRun', 'requiresTools', 'allowed']) {
    assert.equal(Object.hasOwn(rec, bad), false, `不该有 ${bad} 字段`)
  }
  // 也不该存成员的 prompt —— 那是配置，在 teams.cjs 里
  assert.equal(Object.hasOwn(rec, 'prompt'), false)
})
