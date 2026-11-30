import { useMemo, type MouseEvent } from 'react'
import { renderChatMarkdown } from '../../lib/markdownRender'
import { copyToClipboard } from '../../lib/terminalClipboard'
import './ChatMarkdown.css'

function copyCodeBlock(event: MouseEvent<HTMLDivElement>) {
  if (!(event.target instanceof Element)) return
  const button = event.target.closest<HTMLButtonElement>('button.agent-chat-code-copy')
  if (!button || !event.currentTarget.contains(button)) return

  event.stopPropagation()
  const code = button.parentElement?.querySelector(':scope > pre > code')
  const label = button.querySelector('span')
  // The line break before the closing fence is not part of the command.
  const text = code?.textContent?.replace(/\n$/, '')
  if (!label || !text) return
  void copyToClipboard(text).then(copied => {
    label.textContent = copied ? '복사됨' : '복사 실패'
  })
}

export function ChatMarkdown({ text, className }: { text: string; className?: string }) {
  const html = useMemo(() => renderChatMarkdown(text), [text])
  // Other clicks bubble to the enclosing view, which handles links.
  return <div className={className ? `agent-chat-md ${className}` : 'agent-chat-md'}
    onClick={copyCodeBlock} dangerouslySetInnerHTML={{ __html: html }} />
}
