import { memo, useMemo } from 'react'
import type { RocketChatMentionMember } from '../../types'
import { renderRocketChatMarkdown } from '../../lib/rocketChatMarkdown'
import { rocketChatMentionRanges } from '../../lib/rocketChatMentionText'

function plainText(text: string, confirmed: ReadonlyMap<string, string>) {
  const parts = []
  let cursor = 0
  for (const { start, end, label } of rocketChatMentionRanges(text, confirmed)) {
    parts.push(text.slice(cursor, start), <span key={start} className="rocketchat-message-mention">{label}</span>)
    cursor = end
  }
  return parts.length ? [...parts, text.slice(cursor)] : text
}

export const RocketChatMessageText = memo(function RocketChatMessageText({ text, selecting, mentions }: {
  text: string; selecting: boolean; mentions?: readonly RocketChatMentionMember[]
}) {
  const confirmed = useMemo(() => new Map(mentions?.map(({ username, name }) => [username.toLowerCase(), name])), [mentions])
  const html = useMemo(() => renderRocketChatMarkdown(text, !selecting, confirmed), [text, selecting, confirmed])
  if (html === null) return <span className="rocketchat-message-text">{plainText(text, confirmed)}</span>
  // The shared parser escapes raw HTML and replaces Markdown images with their alt text.
  return <div className="rocketchat-message-text rocketchat-message-markdown" dangerouslySetInnerHTML={{ __html: html }} />
})
