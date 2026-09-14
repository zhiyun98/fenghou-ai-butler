'use strict'

const THINK_BLOCK = /<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi
const OPEN_THINK_BLOCK = /<(think|thinking|reasoning)>([\s\S]*)$/i

/**
 * Separates model reasoning tags from the answer. Some OpenAI-compatible
 * gateways expose reasoning_content, while others embed <think> blocks in
 * content, so both forms are normalized here.
 */
function splitChatContent(content, separateReasoning) {
  const thoughts = []
  if (separateReasoning) thoughts.push(String(separateReasoning).trim())

  let visible = String(content || '').replace(THINK_BLOCK, (block) => {
    const inner = block.replace(/^<(think|thinking|reasoning)>/i, '').replace(/<\/(think|thinking|reasoning)>$/i, '')
    if (inner.trim()) thoughts.push(inner.trim())
    return ''
  })

  // A stopped or truncated stream may never send the closing tag. Keep that
  // private reasoning out of the visible answer as well.
  visible = visible.replace(OPEN_THINK_BLOCK, (_block, _tag, inner) => {
    if (String(inner).trim()) thoughts.push(String(inner).trim())
    return ''
  })

  return {
    content: visible.replace(/<\/(think|thinking|reasoning)>/gi, '').trim(),
    reasoning: thoughts.filter(Boolean).join('\n\n').trim(),
  }
}

/** Never let a completed assistant message render as an unexplained blank. */
function ensureVisibleContent(content, reasoning) {
  const separated = splitChatContent(content, reasoning)
  return {
    ...separated,
    content: separated.content || '本次未生成有效回复，请重新发送或提高模型最大输出长度后重试。',
  }
}

module.exports = { splitChatContent, ensureVisibleContent }
