import { memo, useMemo, type MouseEvent } from 'react'
import { renderRocketChatMarkdown } from '../../lib/rocketChatMarkdown'
import { toast } from '../../stores/toastStore'
import { RocketChatMentionText } from './RocketChatMentions'

function copyLink(event: MouseEvent<HTMLDivElement>) {
  if (!(event.target instanceof Element)) return
  const link = event.target.closest<HTMLButtonElement>('.rocketchat-markdown-link')
  const href = link?.dataset.href
  if (!href || !link || !event.currentTarget.contains(link)) return
  void navigator.clipboard.writeText(href).then(
    () => toast.success('링크 주소를 복사했습니다'),
    () => toast.error('복사 실패', '클립보드에 접근할 수 없습니다.')
  )
}

export const RocketChatMessageText = memo(function RocketChatMessageText({ text, selecting, mentions }: {
  text: string; selecting: boolean; mentions?: string[]
}) {
  const html = useMemo(() => renderRocketChatMarkdown(text, !selecting, mentions), [text, selecting, mentions])
  if (html === null) return <span className="rocketchat-message-text"><RocketChatMentionText text={text} usernames={mentions} /></span>
  // The shared parser escapes raw HTML and replaces Markdown images with their alt text.
  return <div className="rocketchat-message-text rocketchat-message-markdown" onClick={copyLink} dangerouslySetInnerHTML={{ __html: html }} />
})
