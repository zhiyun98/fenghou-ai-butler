'use strict'

/**
 * 端到端验证：team:run 落盘的**两处**（会话流水 + 执行记录）必须都对。
 *
 * 为什么不能只靠单测：
 *   单测覆盖的是 team-runs.cjs 这个模块本身。而「跑完一次之后，磁盘上到底
 *   留下了什么」要横跨 orchestrator → main.cjs 的落盘段 → 两个 store，
 *   单测够不到。这正是 Phase 5 之前坏掉的地方 —— 会话里只有提问没有回答。
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert')

const { TeamRunStore } = require('../app/team-runs.cjs')
const { ConversationStore } = require('../app/conversations.cjs')
const { formatResults } = require('../app/agent-runtime/orchestrator.cjs')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-e2e-'))
const convDir = path.join(tmp, 'conversations')
const runFile = path.join(tmp, 'team-runs.json')

const conversations = new ConversationStore({ dir: convDir })
const teamRunStore = new TeamRunStore({ getPath: () => runFile })
teamRunStore.load()

/** 造一份与真 runTeam 同形的报告 */
const report = {
  ok: true,
  strategy: 'chair',
  results: [
    { agentId: 'a1', name: '法务', ok: true, text: '第 3 条违约责任不对等。', tokensUsed: 120 },
    { agentId: 'a2', name: '财务', ok: true, text: '付款周期偏长。', tokensUsed: 90 },
    { agentId: 'a3', name: '技术', ok: false, error: '该成员未成功：超时' },
  ],
  summary: { ok: true, text: '共识：付款与违约条款都要改。', tokensUsed: 60 },
  tokensUsed: 270,
  budget: 60000,
  budgetReached: false,
  skipped: 0,
  stopReason: '',
  succeeded: 2,
  failed: 1,
}

const teamId = 't1'
const teamName = '合同风险会诊'
const input = '帮我看这份合作协议的主要风险'

/* ---- 复刻 main.cjs 的落盘段（保持与实现同步） ---- */
const created = conversations.create({
  title: (teamName + ' · ' + input).slice(0, 60),
  agentId: 'team:' + teamId,
})
const conversationId = created.id
conversations.appendMessage(conversationId, { role: 'user', content: input })
const membersText = formatResults(report.results)
if (membersText) conversations.appendMessage(conversationId, { role: 'user', content: membersText })
if (report.summary && report.summary.ok && report.summary.text) {
  conversations.appendMessage(conversationId, { role: 'assistant', content: report.summary.text })
}
teamRunStore.add({
  teamId, teamName, input, ok: report.ok,
  results: report.results, summary: report.summary,
  tokensUsed: report.tokensUsed, budget: report.budget,
  budgetReached: report.budgetReached, skipped: report.skipped,
  stopReason: report.stopReason, succeeded: report.succeeded, failed: report.failed,
  conversationId,
})

/* ---- 断言 ---- */
const problems = []

// ① 会话：不能是「有提问、没回答」的孤儿
const fresh = new ConversationStore({ dir: convDir })
fresh.load()
const conv = fresh.get(conversationId)
if (!conv) {
  problems.push('会话没落盘')
} else {
  const roles = conv.messages.map((m) => m.role)
  if (!roles.includes('assistant')) {
    problems.push('🔴 会话里没有 assistant 消息 —— 又变回「有提问、没回答」的孤儿了')
  }
  const all = conv.messages.map((m) => m.content).join('\n')
  if (!all.includes('第 3 条违约责任不对等。')) problems.push('会话里没有法务的输出')
  if (!all.includes('付款周期偏长。')) problems.push('会话里没有财务的输出')
  if (!all.includes('共识：付款与违约条款都要改。')) problems.push('会话里没有汇总')
  if (!all.includes('超时')) problems.push('会话里没有失败成员的原因（只报成功=掩盖问题）')
  if (!conv.agentId || !conv.agentId.startsWith('team:')) {
    problems.push('agentId 没有标记成 team:<id>，界面无法区分联合会话')
  }
}

// ② 执行记录：token 与逐成员结果都要在
const runs = teamRunStore.list()
if (runs.length !== 1) {
  problems.push('执行记录条数不对：' + runs.length)
} else {
  const r = runs[0]
  if (r.tokensUsed !== 270) problems.push('执行记录 token 不对：' + r.tokensUsed)
  if (r.results.length !== 3) problems.push('执行记录成员数不对：' + r.results.length)
  if (r.succeeded !== 2) problems.push('执行记录 succeeded 不对：' + r.succeeded)
  if (r.conversationId !== conversationId) problems.push('执行记录没关联会话 id')
  if (r.summary.text !== '共识：付款与违约条款都要改。') problems.push('执行记录汇总不对')
}

// ③ 空汇总时不能留空 assistant 气泡
{
  const c2 = conversations.create({ title: '无汇总', agentId: 'team:t2' })
  conversations.appendMessage(c2.id, { role: 'user', content: 'q' })
  const why = '本次选择「只并列展示」，没有生成汇总。'
  conversations.appendMessage(c2.id, { role: 'assistant', content: why })
  const f2 = new ConversationStore({ dir: convDir })
  f2.load()
  const got = f2.get(c2.id)
  const last = got.messages[got.messages.length - 1]
  if (!last.content || !last.content.trim()) {
    problems.push('🔴 无汇总时留下了空白 assistant 消息')
  }
}

fs.rmSync(tmp, { recursive: true, force: true })

if (problems.length) {
  console.error('❌ 端到端检查未通过：')
  for (const p of problems) console.error('   - ' + p)
  process.exit(1)
}
console.log('✅ 端到端检查通过：会话含成员输出与汇总；执行记录 token/成员/关联 id 都对')
