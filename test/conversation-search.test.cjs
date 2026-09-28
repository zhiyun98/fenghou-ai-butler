/* ============================================================
 * 会话检索单测
 *
 * 重点钉住「不许倒退」的几条：
 *   - 空查询返回空（不是返回全部）
 *   - 用户输入的正则元字符按**字面**处理，不编译成正则（否则会抛错 / 卡死）
 *   - 脏数据（缺字段、类型不对）不炸
 * ============================================================ */

'use strict'

const test = require('node:test')
const assert = require('node:assert')
const {
  searchConversations,
  normalizeQuery,
  findOccurrences,
  limits,
} = require('../app/conversation-search.cjs')

function conv(o) {
  return {
    id: 'c1',
    title: '新会话',
    agentId: null,
    createdAt: 1000,
    updatedAt: 1000,
    messages: [],
    ...o,
  }
}

function msg(o) {
  return { id: 'm1', role: 'user', content: '', time: '2026-01-01T00:00:00Z', ...o }
}

test('空查询返回空结果 —— 不是「返回全部」', () => {
  const list = [conv({ id: 'c1', messages: [msg({ content: '有内容' })] })]
  const r = searchConversations(list, '')
  assert.strictEqual(r.ok, true)
  assert.strictEqual(r.hits.length, 0)
  assert.strictEqual(r.total, 0)
})

test('纯空白查询等同于空查询', () => {
  const list = [conv({ id: 'c1', messages: [msg({ content: '有内容' })] })]
  for (const q of ['   ', '\n\t ', '\u3000']) {
    const r = searchConversations(list, q)
    assert.strictEqual(r.hits.length, 0, '查询 ' + JSON.stringify(q) + ' 应当无命中')
  }
})

test('null / undefined 查询也返回空而不抛错', () => {
  const list = [conv({ id: 'c1', messages: [msg({ content: '有内容' })] })]
  assert.strictEqual(searchConversations(list, null).hits.length, 0)
  assert.strictEqual(searchConversations(list, undefined).hits.length, 0)
})

test('命中正文：返回会话、消息与片段', () => {
  const list = [
    conv({
      id: 'c1',
      title: '报销咨询',
      messages: [msg({ id: 'm1', content: '差旅费怎么报销？' })],
    }),
  ]
  const r = searchConversations(list, '报销')
  assert.strictEqual(r.total, 1)
  assert.strictEqual(r.hits[0].conversationId, 'c1')
  assert.strictEqual(r.hits[0].messages.length, 1)
  assert.strictEqual(r.hits[0].messages[0].messageId, 'm1')
  assert.ok(r.hits[0].messages[0].snippets.length >= 1)
  assert.ok(r.hits[0].messages[0].snippets[0].text.includes('报销'))
})

test('大小写不敏感', () => {
  const list = [conv({ id: 'c1', messages: [msg({ content: 'Kubernetes 部署' })] })]
  assert.strictEqual(searchConversations(list, 'kubernetes').total, 1)
  assert.strictEqual(searchConversations(list, 'KUBERNETES').total, 1)
  assert.strictEqual(searchConversations(list, 'KuBeRnEtEs').total, 1)
})

test('中文检索可用（不做分词，按子串匹配）', () => {
  const list = [conv({ id: 'c1', messages: [msg({ content: '帮我看看这份合同条款' })] })]
  assert.strictEqual(searchConversations(list, '合同').total, 1)
  assert.strictEqual(searchConversations(list, '条款').total, 1)
  // 不相邻的两个字不该命中（「同」「款」中间隔着「条」）
  assert.strictEqual(searchConversations(list, '同款').total, 0)
})

test('🔴 正则元字符按字面处理，不编译成正则', () => {
  const list = [
    conv({
      id: 'c1',
      messages: [
        msg({ id: 'm1', content: 'func(a) 的返回值' }),
        msg({ id: 'm2', content: 'a*b 是通配符' }),
        msg({ id: 'm3', content: '路径 C:\\Users\\x' }),
        msg({ id: 'm4', content: '[重要] 提醒' }),
      ],
    }),
  ]
  // 这些在正则里都是非法的或不匹配的，字面查找必须照常工作且不抛错
  assert.strictEqual(searchConversations(list, 'func(a)').total, 1)
  assert.strictEqual(searchConversations(list, 'a*b').total, 1)
  assert.strictEqual(searchConversations(list, 'C:\\Users').total, 1)
  assert.strictEqual(searchConversations(list, '[重要]').total, 1)
  // 反过来：不会把 `a*` 解释成「a 重复任意次」而命中 'ab' 之外的内容
  assert.strictEqual(searchConversations(list, 'a*').hits.length, 1)
})

test('🔴 单独一个 `(` 不会抛错（正则会被编译失败）', () => {
  const list = [conv({ id: 'c1', messages: [msg({ content: '正常文本' })] })]
  assert.doesNotThrow(() => searchConversations(list, '('))
  assert.strictEqual(searchConversations(list, '(').total, 0)
  assert.doesNotThrow(() => searchConversations(list, '*'))
  assert.doesNotThrow(() => searchConversations(list, '\\'))
  assert.doesNotThrow(() => searchConversations(list, '(?!)'))
})

test('标题命中也会被搜到', () => {
  const list = [
    conv({ id: 'c1', title: '周报整理', messages: [msg({ content: '帮我写' })] }),
    conv({ id: 'c2', title: '别的', messages: [msg({ content: '写周报' })] }),
  ]
  const r = searchConversations(list, '周报')
  assert.strictEqual(r.total, 2)
  const c1 = r.hits.find((h) => h.conversationId === 'c1')
  assert.strictEqual(c1.titleHit, true)
  assert.strictEqual(c1.matchedMessages, 0, 'c1 只有标题命中，消息不该算命中')
})

test('无命中不返回该会话', () => {
  const list = [
    conv({ id: 'c1', title: '苹果', messages: [msg({ content: '香蕉' })] }),
    conv({ id: 'c2', title: '橘子', messages: [msg({ content: '梨' })] }),
  ]
  assert.strictEqual(searchConversations(list, '西瓜').total, 0)
})

test('思考内容命中会被标记 reasoningOnly', () => {
  const list = [
    conv({
      id: 'c1',
      messages: [msg({ id: 'm1', content: '正文没有这个词', reasoning: '内部有暗号' })],
    }),
  ]
  const r = searchConversations(list, '暗号')
  assert.strictEqual(r.total, 1)
  const m = r.hits[0].messages[0]
  assert.strictEqual(m.reasoningOnly, true)
  assert.strictEqual(m.snippets.length, 0, '思考内容不单独产生片段')
})

test('结果按最后更新时间倒序', () => {
  const list = [
    conv({ id: 'old', updatedAt: 100, messages: [msg({ content: '目标词' })] }),
    conv({ id: 'new', updatedAt: 999, messages: [msg({ content: '目标词' })] }),
    conv({ id: 'mid', updatedAt: 500, messages: [msg({ content: '目标词' })] }),
  ]
  const r = searchConversations(list, '目标词')
  assert.deepStrictEqual(
    r.hits.map((h) => h.conversationId),
    ['new', 'mid', 'old'],
  )
})

test('limit 生效，且 truncated 如实报告', () => {
  const list = []
  for (let i = 0; i < 10; i++) {
    list.push(conv({ id: 'c' + i, updatedAt: i, messages: [msg({ content: '命中' })] }))
  }
  const r = searchConversations(list, '命中', { limit: 3 })
  assert.strictEqual(r.hits.length, 3)
  assert.strictEqual(r.total, 10)
  assert.strictEqual(r.truncated, true)
})

test('limit 非法值退化为默认值', () => {
  const list = []
  for (let i = 0; i < 5; i++) {
    list.push(conv({ id: 'c' + i, updatedAt: i, messages: [msg({ content: '命中' })] }))
  }
  for (const bad of [0, -1, NaN, null, undefined, 'abc', {}]) {
    const r = searchConversations(list, '命中', { limit: bad })
    assert.strictEqual(r.hits.length, 5, 'limit=' + String(bad) + ' 应退化为默认')
  }
})

test('limit 超过上限时收敛到 MAX_LIMIT', () => {
  const list = []
  for (let i = 0; i < 5; i++) {
    list.push(conv({ id: 'c' + i, updatedAt: i, messages: [msg({ content: '命中' })] }))
  }
  const r = searchConversations(list, '命中', { limit: 99999 })
  assert.ok(r.hits.length <= limits.MAX_LIMIT)
})

test('🔴 脏数据不炸：null / 非对象 / 缺字段 / 错误类型', () => {
  const list = [
    null,
    undefined,
    42,
    'string',
    {},
    { id: 'c1' },
    { id: 'c2', messages: 'not array' },
    { id: 'c3', messages: [null, undefined, 5, {}] },
    { id: 'c4', messages: [{ role: 'user' }] },
    conv({ id: 'c5', messages: [msg({ content: '真正的命中' })] }),
  ]
  const r = searchConversations(list, '命中')
  assert.strictEqual(r.ok, true)
  assert.strictEqual(r.total, 1)
  assert.strictEqual(r.hits[0].conversationId, 'c5')
})

test('conversations 不是数组时返回空而不抛错', () => {
  for (const bad of [null, undefined, 42, 'x', {}]) {
    const r = searchConversations(bad, 'x')
    assert.strictEqual(r.ok, true)
    assert.strictEqual(r.hits.length, 0)
  }
})

test('超长查询被截断后仍能工作', () => {
  const long = '甲'.repeat(500)
  const list = [conv({ id: 'c1', messages: [msg({ content: '甲'.repeat(500) })] })]
  const r = searchConversations(list, long)
  assert.strictEqual(r.ok, true)
  assert.ok(r.query.length <= limits.MAX_QUERY_CHARS)
  assert.strictEqual(r.total, 1)
})

test('片段带前后文，且用省略号标出截断', () => {
  const filler = '乙'.repeat(200)
  const list = [
    conv({ id: 'c1', messages: [msg({ content: filler + '目标' + filler })] }),
  ]
  const r = searchConversations(list, '目标')
  const sn = r.hits[0].messages[0].snippets[0]
  assert.ok(sn.text.startsWith('…'), '前面被截断应当有省略号')
  assert.ok(sn.text.endsWith('…'), '后面被截断应当有省略号')
  assert.ok(sn.text.includes('目标'))
})

test('同一条消息内多次命中不会刷屏（有上限）', () => {
  const content = ('目标' + '填'.repeat(200)).repeat(20)
  const list = [conv({ id: 'c1', messages: [msg({ content })] })]
  const r = searchConversations(list, '目标')
  assert.ok(
    r.hits[0].messages[0].snippets.length <= limits.MAX_SNIPPETS_PER_MESSAGE,
    '片段数应受限',
  )
})

test('scanned 如实报告扫过的会话与消息数', () => {
  const list = [
    conv({ id: 'c1', messages: [msg({ content: 'a' }), msg({ content: 'b' })] }),
    conv({ id: 'c2', messages: [msg({ content: 'c' })] }),
  ]
  const r = searchConversations(list, '不存在')
  assert.strictEqual(r.scanned.conversations, 2)
  assert.strictEqual(r.scanned.messages, 3)
})

test('findOccurrences 允许重叠命中', () => {
  assert.deepStrictEqual(findOccurrences('aaa', 'aa'), [0, 1])
  assert.deepStrictEqual(findOccurrences('abc', 'z'), [])
  assert.deepStrictEqual(findOccurrences('', 'a'), [])
  assert.deepStrictEqual(findOccurrences('abc', ''), [])
})

test('normalizeQuery 压缩空白并限长', () => {
  assert.strictEqual(normalizeQuery('  a   b  '), 'a b')
  assert.strictEqual(normalizeQuery(null), '')
  assert.strictEqual(normalizeQuery(123), '123')
  assert.ok(normalizeQuery('x'.repeat(300)).length <= limits.MAX_QUERY_CHARS)
})

test('role 被归一化（非 user 一律 assistant）', () => {
  const list = [
    conv({
      id: 'c1',
      messages: [
        msg({ id: 'm1', role: 'user', content: '命中' }),
        msg({ id: 'm2', role: 'weird', content: '命中' }),
      ],
    }),
  ]
  const r = searchConversations(list, '命中')
  assert.strictEqual(r.hits[0].messages[0].role, 'user')
  assert.strictEqual(r.hits[0].messages[1].role, 'assistant')
})

test('空会话（0 条消息）不会命中正文查询', () => {
  const list = [conv({ id: 'c1', messages: [] })]
  assert.strictEqual(searchConversations(list, '任何词').total, 0)
})

test('messageCount 与 matchedMessages 分别报告总数与命中数', () => {
  const list = [
    conv({
      id: 'c1',
      messages: [
        msg({ id: 'm1', content: '命中' }),
        msg({ id: 'm2', content: '没中' }),
        msg({ id: 'm3', content: '命中' }),
      ],
    }),
  ]
  const r = searchConversations(list, '命中')
  assert.strictEqual(r.hits[0].messageCount, 3)
  assert.strictEqual(r.hits[0].matchedMessages, 2)
})
