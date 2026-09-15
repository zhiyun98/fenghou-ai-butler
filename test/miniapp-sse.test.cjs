'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')

/**
 * 小程序目录下的文件必须是 CommonJS（微信运行时只认它），
 * 但仓库根的 package.json 是 "type": "module" —— Node 会把 miniapp/*.js 当成 ESM，
 * 直接 require 会报 "module is not defined in ES module scope"。
 *
 * 这里用 vm 按 CJS 语义加载真实文件：既不改动小程序工程结构（不往 miniapp/ 塞 package.json，
 * 免得干扰开发者工具），测的也仍然是真正跑在小程序里的那份代码。
 *
 * ⚠️ 注意跨 realm：vm 里造出来的数组用的是另一个 Array.prototype，
 * `assert.deepEqual(返回值, [])` 会因为原型不同而失败 —— 所以下面一律用长度与逐项断言，
 * 少一个「测试自己骗自己」的陷阱。
 */
function loadCommonJs(relative) {
  const filename = path.join(__dirname, '..', relative)
  const sandbox = { module: { exports: {} } }
  sandbox.exports = sandbox.module.exports
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename })
  return sandbox.module.exports
}

const { createSseParser, createUtf8Decoder, parseBlock } = loadCommonJs('miniapp/sse.js')

const encode = (text) => new Uint8Array(Buffer.from(text, 'utf8'))
const eventNames = (events) => {
  const names = []
  for (let i = 0; i < events.length; i += 1) names.push(events[i].event)
  return names.join(',')
}

/* ---------------- 增量 UTF-8 解码：小程序最容易写错的地方 ---------------- */

test('纯 ASCII 与中文都能正确解码', () => {
  const decoder = createUtf8Decoder()
  assert.equal(decoder.push(encode('data: hello')), 'data: hello')
  assert.equal(decoder.push(encode('正在读取资料')), '正在读取资料')
})

test('中文在任意字节边界被切开都能还原（穷举所有切点）', () => {
  // 微信的 onChunkReceived 不保证分片落在字符边界上。
  // 逐片解码必然出乱码，所以把「切成两片」的所有可能位置都试一遍。
  const text = '任务「端到端验证」已完成 · 结果已送达 🚀'
  const bytes = encode(text)
  for (let cut = 0; cut <= bytes.length; cut += 1) {
    const decoder = createUtf8Decoder()
    const first = decoder.push(bytes.slice(0, cut))
    const second = decoder.push(bytes.slice(cut))
    assert.equal(first + second, text, `切点 ${cut} 处还原失败`)
  }
})

test('逐字节喂入也能还原（模拟极端碎片化）', () => {
  const text = '正在读取资料：知识库/合同.pdf'
  const bytes = encode(text)
  const decoder = createUtf8Decoder()
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) out += decoder.push(bytes.slice(i, i + 1))
  assert.equal(out, text)
})

test('一个坏字节不会毁掉后面的内容', () => {
  const decoder = createUtf8Decoder()
  // 0xff 不可能是合法的 UTF-8 起始字节，应当被跳过而不是终止解码
  const broken = new Uint8Array([0xff, ...encode('之后仍可读')])
  assert.equal(decoder.push(broken), '之后仍可读')
})

test('reset 会清掉残留字节', () => {
  const decoder = createUtf8Decoder()
  const bytes = encode('中')
  decoder.push(bytes.slice(0, 1))
  decoder.reset()
  // 残留被清掉后，剩下的半个字符无从补全 —— 不应拼出错误内容
  assert.equal(decoder.push(bytes.slice(1)), '')
})

test('传入字符串时原样返回（部分基础库直接给文本）', () => {
  const decoder = createUtf8Decoder()
  assert.equal(decoder.push('event: ping\n\n'), 'event: ping\n\n')
})

/* ---------------- SSE 解析：与桌面端同一套规则 ---------------- */

test('解析单条事件，取出事件名与数据', () => {
  const parser = createSseParser()
  const events = parser.push('event:snapshot\ndata:{"status":"QUEUED"}\n\n')
  assert.equal(events.length, 1)
  assert.equal(events[0].event, 'snapshot')
  assert.equal(events[0].data, '{"status":"QUEUED"}')
})

test('多行 data 按换行拼接', () => {
  const parser = createSseParser()
  const events = parser.push('data:第一行\ndata:第二行\n\n')
  assert.equal(events[0].data, '第一行\n第二行')
})

test('未收完的块留在缓冲区，不会提前成事件', () => {
  const parser = createSseParser()
  assert.equal(parser.push('event:status\ndata:{"a"').length, 0)
  const events = parser.push(':1}\n\n')
  assert.equal(events.length, 1)
  assert.equal(events[0].data, '{"a":1}')
})

test('注释行与空块不成事件', () => {
  const parser = createSseParser()
  assert.equal(parser.push(':keep-alive\n\n').length, 0)
  assert.equal(parser.push('\n\n').length, 0)
})

test('\\r 与 \\n 落在不同分片时不会被误判成事件边界', () => {
  const parser = createSseParser()
  assert.equal(parser.push('data:甲\r\n\r').length, 0)
  const events = parser.push('\n')
  assert.equal(events.length, 1)
  assert.equal(events[0].data, '甲')
})

test('CRLF 分隔符同样解析得出来', () => {
  const parser = createSseParser()
  const events = parser.push('event:ping\r\ndata:{"intervalMs":20000}\r\n\r\n')
  assert.equal(events[0].event, 'ping')
  assert.equal(events[0].data, '{"intervalMs":20000}')
})

test('一次分片可含多条事件，按顺序全部返回', () => {
  const parser = createSseParser()
  const events = parser.push('event:a\ndata:1\n\nevent:b\ndata:2\n\n')
  assert.equal(events.length, 2)
  assert.equal(eventNames(events), 'a,b')
})

test('字段值只去掉一个前导空格', () => {
  assert.equal(parseBlock('data:  两个空格').data, ' 两个空格')
})

/* ---------------- 解码 + 解析合起来：真实链路的样子 ---------------- */

test('把真实 SSE 字节流按任意边界切开，中文摘要仍能解析出来', () => {
  const payload =
    'event:snapshot\ndata:{"task":{"status":"QUEUED"}}\n\n' +
    'event:event\ndata:{"eventType":"TOOL_REQUESTED","summary":"正在读取资料","details":{"tool":"workspace.read"}}\n\n' +
    'event:status\ndata:{"status":"SUCCEEDED","result":{"text":"端到端结果已送达"}}\n\n'
  const bytes = encode(payload)

  for (let cut = 1; cut < bytes.length; cut += 1) {
    const decoder = createUtf8Decoder()
    const parser = createSseParser()
    const collected = []
    const chunks = [bytes.slice(0, cut), bytes.slice(cut)]
    for (let c = 0; c < chunks.length; c += 1) {
      const parsed = parser.push(decoder.push(chunks[c]))
      for (let i = 0; i < parsed.length; i += 1) collected.push(parsed[i])
    }
    assert.equal(eventNames(collected), 'snapshot,event,status', `切点 ${cut} 处事件序列不对`)
    assert.ok(collected[1].data.indexOf('正在读取资料') !== -1, `切点 ${cut} 处中文摘要丢失`)
    assert.ok(collected[2].data.indexOf('端到端结果已送达') !== -1, `切点 ${cut} 处中文结果丢失`)
  }
})
