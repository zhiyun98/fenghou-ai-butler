import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

interface MarkdownMessageProps {
  content: string
}

export function splitDisplayContent(content: string, separateReasoning = '') {
  const thoughts = separateReasoning.trim() ? [separateReasoning.trim()] : []
  let visible = content.replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, (block) => {
    const inner = block
      .replace(/^<(think|thinking|reasoning)>/i, '')
      .replace(/<\/(think|thinking|reasoning)>$/i, '')
      .trim()
    if (inner) thoughts.push(inner)
    return ''
  })

  visible = visible.replace(/<(think|thinking|reasoning)>([\s\S]*)$/i, (_block, _tag, inner) => {
    if (String(inner).trim()) thoughts.push(String(inner).trim())
    return ''
  })

  // Do not flash a partially streamed opening tag such as "<thi".
  visible = visible.replace(/<(?:t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?)?)?)?)?|r(?:e(?:a(?:s(?:o(?:n(?:i(?:n(?:g)?)?)?)?)?)?)?)?)$/i, '')

  return {
    content: visible.replace(/<\/(think|thinking|reasoning)>/gi, '').trim(),
    reasoning: thoughts.filter(Boolean).join('\n\n'),
  }
}

export function MarkdownMessage({ content }: MarkdownMessageProps) {
  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ children, ...props }) => (
            <a {...props} target="_blank" rel="noreferrer noopener">
              {children}
            </a>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  )
}
