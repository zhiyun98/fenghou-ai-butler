'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { splitChatContent, ensureVisibleContent } = require('../app/chat-content.cjs')
const { sanitizeMessage } = require('../app/conversations.cjs')

test('separates embedded and provider reasoning from visible content', () => {
  const result = splitChatContent(
    '<think>先检查约束</think>\n\n## 结果\n\n已完成。',
    '再核对输出格式',
  )

  assert.equal(result.content, '## 结果\n\n已完成。')
  assert.equal(result.reasoning, '再核对输出格式\n\n先检查约束')
})

test('hides reasoning from a truncated think block', () => {
  const result = splitChatContent('正常开头\n<think>尚未完成的内部推理')
  assert.equal(result.content, '正常开头')
  assert.equal(result.reasoning, '尚未完成的内部推理')
})

test('provides a visible fallback when a provider returns reasoning without an answer', () => {
  const result = ensureVisibleContent('', '只有推理内容')
  assert.equal(result.content, '本次未生成有效回复，请重新发送或提高模型最大输出长度后重试。')
  assert.equal(result.reasoning, '只有推理内容')
})

test('persists bounded reasoning and response duration', () => {
  const message = sanitizeMessage({
    id: 'a1',
    role: 'assistant',
    content: '答复',
    time: '10:00',
    reasoning: '简要思考',
    durationMs: 1234.4,
    processSteps: [
      { key: 'received', label: '已接收指令', status: 'done' },
      { key: 'response', label: '正在生成回复', status: 'active' },
    ],
    streaming: true,
  })

  assert.equal(message.reasoning, '简要思考')
  assert.equal(message.durationMs, 1234)
  assert.deepEqual(message.processSteps, [
    { key: 'received', label: '已接收指令', status: 'done' },
    { key: 'response', label: '正在生成回复', status: 'active' },
  ])
  assert.equal('streaming' in message, false)
})
