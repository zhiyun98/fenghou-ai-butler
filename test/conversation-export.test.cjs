/* ============================================================
 * 会话导出单测
 *
 * 重点钉住「导出内容被用户数据破坏」这类真事故：
 *   - 标题里的 `#` 不许多出一级标题
 *   - 正文里的 ``` 不许冲出围栏（助手回答带代码块是常态）
 *   - 文件名里的路径字符不许造成目录穿越
 * ============================================================ */

'use strict'

const test = require('node:test')
const assert = require('node:assert')
const {
  toMarkdown,
  toJson,
  suggestFileName,
  escapeInline,
  fmtTime,
} = require('../app/conversation-export.cjs')

function conv(o) {
  return {
    id: 'c1',
    title: '新会话',
    agentId: null,
    createdAt: Date.parse('2026-01-01T00:00:00Z'),
    updatedAt: Date.parse('2026-01-02T00:00:00Z'),
    messages: [],
    ...o,
  }
}

function msg(o) {
  return { id: 'm1', role: 'user', content: '', time: '2026-01-01T00:00:00Z', ...o }
}

test('🔴 标题以 # 开头时转义，不许多出一级标题', () => {
  const md = toMarkdown(conv({ title: '# 我的记录', messages: [msg({ content: 'x' })] }))
  const first = md.split('\n')[0]
  assert.strictEqual(first, '# \\# 我的记录')
  assert.ok(!first.startsWith('# #'), '不能变成 `# # ` 凭空多一级')
})

test('🔴 标题以 ##### 开头同样转义', () => {
  const md = toMarkdown(conv({ title: '##### 深度标题' }))
  assert.ok(md.split('\n')[0].startsWith('# \\#####'))
})

test('🔴 标题里的换行会被抹平（否则第二行掉进正文）', () => {
  const md = toMarkdown(conv({ title: '第一行\n第二行' }))
  assert.ok(!md.split('\n')[1].includes('第二行'))
  assert.ok(md.split('\n')[0].includes('第二行'))
})

test('🔴 正文含 ``` 时围栏自动加长，不许逃出围栏', () => {
  const content = '示例：\n```js\nconsole.log(1)\n```\n结束说明'
  const md = toMarkdown(conv({ messages: [msg({ role: 'assistant', content })] }))
  // 围栏必须比正文里最长反引号串更长
  assert.ok(md.includes('````'), '应当用 4 个反引号的围栏')
  assert.ok(md.includes('```js'), '正文里的内层代码块要原样保留')
  // 「结束说明」必须仍在围栏内 —— 用一个简单判据：它在围栏关闭行之前
  const fenceClose = md.lastIndexOf('````')
  assert.ok(md.indexOf('结束说明') < fenceClose, '结束说明不该跑到围栏外面')
})

test('正文含 4 连反引号时围栏用 5 个', () => {
  const content = '````\nx\n````'
  const md = toMarkdown(conv({ messages: [msg({ content })] }))
  assert.ok(md.includes('`````'), '应当是 5 个反引号')
})

test('普通正文仍用 3 个反引号（不要无谓加长）', () => {
  const md = toMarkdown(conv({ messages: [msg({ content: '普通文本' })] }))
  assert.ok(md.includes('```text'))
  assert.ok(!md.includes('````'))
})

test('🔴 正文以反引号开头也不会破坏围栏', () => {
  const md = toMarkdown(conv({ messages: [msg({ content: '`inline` 开头' })] }))
  // 刻意多一个空行：正文以反引号开头时，紧贴围栏会被当成围栏的一部分
  assert.ok(md.includes('```text\n\n`inline` 开头\n```'))
})

test('Markdown 基本结构：标题、元信息、分隔线', () => {
  const md = toMarkdown(conv({ title: '测试会话', messages: [msg({ content: '你好' })] }))
  assert.ok(md.startsWith('# 测试会话'))
  assert.ok(md.includes('---'))
  assert.ok(md.includes('- 消息条数：1'))
  assert.ok(md.includes('- 创建时间：'))
  assert.ok(md.includes('- 导出时间：'))
})

test('消息按角色分节：我 / 助手', () => {
  const md = toMarkdown(
    conv({
      messages: [
        msg({ id: 'm1', role: 'user', content: '问一句' }),
        msg({ id: 'm2', role: 'assistant', content: '答一句' }),
      ],
    }),
  )
  assert.ok(md.includes('## 我'))
  assert.ok(md.includes('## 助手'))
  assert.ok(md.indexOf('## 我') < md.indexOf('## 助手'))
})

test('消息时间被格式化为可读时间，且不是 Invalid Date', () => {
  const md = toMarkdown(conv({ messages: [msg({ time: '2026-03-05T10:20:30Z' })] }))
  assert.ok(!md.includes('Invalid Date'))
  assert.ok(md.includes('2026-03-05'))
})

test('非法时间原文返回，不显示 Invalid Date', () => {
  const md = toMarkdown(conv({ messages: [msg({ time: '不是时间' })] }))
  assert.ok(!md.includes('Invalid Date'))
})

test('空会话导出合法文档（有提示，不崩）', () => {
  const md = toMarkdown(conv({ messages: [] }))
  assert.ok(md.includes('还没有任何消息'))
  assert.ok(md.startsWith('# '))
})

test('无正文的消息显示占位而不是留空', () => {
  const md = toMarkdown(conv({ messages: [msg({ content: '' })] }))
  assert.ok(md.includes('（无正文）'))
})

test('思考内容放进可折叠块，且可用 includeReasoning 关掉', () => {
  const c = conv({ messages: [msg({ content: '正文', reasoning: '草稿思路' })] })
  assert.ok(toMarkdown(c).includes('草稿思路'))
  assert.ok(toMarkdown(c).includes('<details>'))
  assert.ok(!toMarkdown(c, { includeReasoning: false }).includes('草稿思路'))
})

test('出错的回复被显式标注', () => {
  const md = toMarkdown(conv({ messages: [msg({ role: 'assistant', error: true, content: 'x' })] }))
  assert.ok(md.includes('这条回复出错了'))
})

test('参考来源会被导出', () => {
  const md = toMarkdown(
    conv({ messages: [msg({ content: 'x', sources: [{ rel: 'docs/a.md', kind: 'md' }] })] }),
  )
  assert.ok(md.includes('参考来源'))
  assert.ok(md.includes('docs/a.md'))
})

test('耗时被保留', () => {
  const md = toMarkdown(conv({ messages: [msg({ content: 'x', durationMs: 1234 })] }))
  assert.ok(md.includes('1234'))
})

test('🔴 脏输入不崩：null / 非对象 / 缺字段', () => {
  for (const bad of [null, undefined, 42, 'x', {}, { messages: null }]) {
    const md = toMarkdown(bad)
    assert.ok(typeof md === 'string' && md.length > 0, String(bad) + ' 应产出字符串')
  }
})

test('🔴 消息是脏数据时跳过而不是炸（脏数据不产生内容）', () => {
  const md = toMarkdown(conv({ messages: [null, undefined, 5, {}, { role: 'user', content: '正常' }] }))
  assert.ok(md.includes('正常'))
})

test('标题里的表格竖线被转义（避免拆列）', () => {
  assert.ok(escapeInline('a|b').includes('\\|'))
})

test('标题里的引用符 / 列表符在行首被转义', () => {
  assert.ok(escapeInline('> 引用').startsWith('\\>'))
  assert.ok(escapeInline('- 列表').startsWith('\\-'))
  assert.ok(!escapeInline('中间-不是列表').includes('\\-'))
})

test('🔴 文件名清洗：路径分隔符与保留字符', () => {
  const bad = 'a\\b/c:d*e?f"g<h>i|j'
  const name = suggestFileName({ title: bad, updatedAt: Date.now() }, 'md')
  for (const ch of ['\\', '/', ':', '*', '?', '"', '<', '>', '|']) {
    assert.ok(!name.includes(ch), '文件名不该含 ' + ch)
  }
})

test('🔴 文件名清洗：`..` 与开头的点（防目录穿越 / 隐藏文件）', () => {
  for (const t of ['..', '../etc', '...x', '.hidden']) {
    const name = suggestFileName({ title: t, updatedAt: Date.now() }, 'md')
    assert.ok(!name.includes('..'), t + ' 不该残留 ..')
    assert.ok(!name.startsWith('.'), t + ' 不该以点开头')
  }
})

test('文件名清洗：结尾的点与空格会被去掉（Windows 会静默吞掉）', () => {
  const name = suggestFileName({ title: '标题...   ', updatedAt: Date.now() }, 'md')
  assert.ok(!/[.\s]\.md$/.test(name))
  assert.ok(name.endsWith('.md'))
})

test('空标题 / 空白标题有兜底名', () => {
  for (const t of ['', '   ', null, undefined]) {
    const name = suggestFileName({ title: t, updatedAt: Date.now() }, 'md')
    assert.ok(name.endsWith('.md'))
    assert.ok(name.replace(/^\d+_/, '').replace('.md', '').length > 0)
  }
})

test('文件名带时间戳前缀，同名会话不互相覆盖', () => {
  const a = suggestFileName({ title: '同名', updatedAt: Date.parse('2026-01-01T00:00:00Z') }, 'md')
  const b = suggestFileName({ title: '同名', updatedAt: Date.parse('2026-06-01T00:00:00Z') }, 'md')
  assert.notStrictEqual(a, b)
})

test('文件名长度受限（防超长路径）', () => {
  const name = suggestFileName({ title: 'x'.repeat(300), updatedAt: Date.now() }, 'md')
  assert.ok(name.length <= 95, '实际 ' + name.length)
})

test('扩展名被清洗，防注入', () => {
  const name = suggestFileName({ title: 'x', updatedAt: Date.now() }, 'md"; rm -rf /')
  assert.ok(name.endsWith('.mdrmrf'), '实际：' + name)
  assert.ok(!name.includes('/'))
  assert.ok(!name.includes('"'))
})

test('JSON 导出结构与会话文件一致，可被解析', () => {
  const c = conv({
    title: '导出测试',
    messages: [msg({ role: 'user', content: '问' }), msg({ role: 'assistant', content: '答' })],
  })
  const parsed = JSON.parse(toJson(c))
  assert.strictEqual(parsed.title, '导出测试')
  assert.strictEqual(parsed.messages.length, 2)
  assert.ok(parsed.exportedAt)
  assert.ok(parsed.exportedBy)
})

test('JSON 导出保留 error / reasoning / sources / durationMs', () => {
  const c = conv({
    messages: [
      msg({
        role: 'assistant',
        content: '答',
        error: true,
        reasoning: '草稿',
        sources: [{ rel: 'a.md', kind: 'md' }],
        durationMs: 500,
      }),
    ],
  })
  const m = JSON.parse(toJson(c)).messages[0]
  assert.strictEqual(m.error, true)
  assert.strictEqual(m.reasoning, '草稿')
  assert.strictEqual(m.sources[0].rel, 'a.md')
  assert.strictEqual(m.durationMs, 500)
})

test('JSON 导出对脏输入不崩', () => {
  for (const bad of [null, undefined, 42, 'x', {}]) {
    const s = toJson(bad)
    assert.doesNotThrow(() => JSON.parse(s))
  }
})

test('fmtTime 对非法输入返回原文而不是 Invalid Date', () => {
  assert.strictEqual(fmtTime('不是时间'), '不是时间')
  assert.strictEqual(fmtTime(''), '')
  assert.strictEqual(fmtTime(null), '')
  assert.ok(!fmtTime('2026-01-01T00:00:00Z').includes('Invalid'))
})

test('导出内容不注入检索资料（sources 只保留引用，不含正文）', () => {
  const md = toMarkdown(
    conv({ messages: [msg({ content: 'x', sources: [{ rel: 'a.md', kind: 'md', score: 0.9 }] })] }),
  )
  assert.ok(md.includes('a.md'))
  assert.ok(!md.includes('score'))
})
