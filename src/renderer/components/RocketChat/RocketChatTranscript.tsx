import type { RefObject } from 'react'
import { RiArrowGoBackLine, RiChatThreadLine, RiFileCopyLine } from 'react-icons/ri'
import { toast } from '../../stores/toastStore'
import type { RocketChatAttachmentRequest, RocketChatMessage } from '../../types'
import { RocketChatAttachment, type AttachmentPreview } from './RocketChatAttachment'
import { RocketChatAvatar } from './RocketChatAvatar'
import { RocketChatMessageText } from './RocketChatMessageText'
import { REACTION_CHOICES } from './rocketChatReactions'

const MESSAGE_GROUP_INTERVAL = 5 * 60_000
export type MessageMenu = { id: string; row: HTMLElement; x: number; y: number }
type Reaction = RocketChatMessage['reactions'][number]
const formatDay = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric', weekday: 'short'
})
const formatTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', hour: 'numeric', minute: '2-digit'
})

export const author = (message: RocketChatMessage) => message.name || message.user || '보낸 사람 알 수 없음'

function ThreadReference({ root, expanded, panelId, open }: {
  root?: RocketChatMessage
  expanded: boolean
  panelId?: string
  open?: (trigger: HTMLButtonElement) => void
}) {
  const name = root ? `원글 · ${author(root)}` : '스레드 답글'
  const text = (root?.body ?? root?.text)?.trim().replace(/\s+/g, ' ')
  const attachment = root?.attachments[0]?.title
  const excerpt = root ? (text || (attachment ? `첨부 · ${attachment}` : '첨부 메시지')).slice(0, 160)
    : open ? '원글 열기' : undefined
  const content = <>
    <RiChatThreadLine size={14} aria-hidden="true" />
    <span className="rocketchat-thread-excerpt">
      <strong>{name}</strong>
      {excerpt && <span>{excerpt}</span>}
    </span>
  </>
  const title = excerpt ? `${name} · ${excerpt}` : name
  return open ? <button type="button" className="rocketchat-thread rocketchat-thread-link"
    aria-expanded={expanded} aria-controls={expanded ? panelId : undefined}
    aria-label={root ? `이 답글의 스레드 열기 · ${title}` : '이 답글의 스레드 열기'}
    title={title} onClick={event => open(event.currentTarget)}>{content}</button>
    : <span className="rocketchat-thread" title={title}>{content}</span>
}

export function MessageTranscript({ messages, list, selecting, selected, composing, canReact, onToggle, onMenu, onReact, onScroll, onReachTop, emptyMessage,
  hidden, preview, highlightedId, attachmentScope, onAttachmentPreview, onProfile, threadView, onOpenThread, openThreadId, threadPanelId, threadRoots, onQuote }: {
  messages: RocketChatMessage[]
  list: RefObject<HTMLUListElement | null>
  selecting: boolean
  selected: ReadonlySet<string>
  composing: boolean
  canReact: boolean
  onToggle?: (message: RocketChatMessage, shift: boolean) => void
  onMenu?: (menu: MessageMenu) => void
  onReact?: (message: RocketChatMessage, emoji: string) => void
  onScroll?: () => void
  onReachTop?: () => void
  emptyMessage?: string
  hidden?: boolean
  preview?: boolean
  highlightedId?: string
  attachmentScope?: Pick<RocketChatAttachmentRequest, 'roomId' | 'viewId'>
  onAttachmentPreview: (preview: AttachmentPreview) => void
  onProfile?: (message: RocketChatMessage, trigger: HTMLButtonElement) => void
  threadView?: boolean
  onOpenThread?: (message: RocketChatMessage, trigger: HTMLButtonElement) => void
  openThreadId?: string
  threadPanelId?: string
  threadRoots?: ReadonlyMap<string, RocketChatMessage>
  onQuote?: (message: RocketChatMessage) => void
}) {
  const visibleReplies = new Map<string, number>()
  if (onOpenThread) for (const message of messages) {
    if (message.threadId) visibleReplies.set(message.threadId, (visibleReplies.get(message.threadId) ?? 0) + 1)
  }
  return (
    <ul className="rocketchat-messages" ref={list} onScroll={onScroll}
      aria-label={threadView ? '스레드 대화 기록' : preview ? '검색 결과의 대화 기록' : '대화 기록'} tabIndex={0} hidden={hidden}
      onWheel={event => { if (event.deltaY < 0 && event.currentTarget.scrollTop <= 1) onReachTop?.() }}
      onKeyDown={event => {
        if (event.currentTarget.scrollTop <= 1 && ['ArrowUp', 'PageUp', 'Home'].includes(event.key)) onReachTop?.()
      }}>
      {!messages.length && emptyMessage && <li className="rocketchat-empty">{emptyMessage}</li>}
      {messages.map((message, index) => {
        const previous = messages[index - 1]
        const date = new Date(message.ts)
        const day = formatDay.format(date)
        const time = formatTime.format(date)
        const name = author(message)
        const sender = message.user || message.name
        const startsDay = !previous || day !== formatDay.format(new Date(previous.ts))
        const startsGroup = startsDay || message.mine !== previous.mine || !sender || sender !== (previous.user || previous.name) ||
          date.getTime() - Date.parse(previous.ts) > MESSAGE_GROUP_INTERVAL
        const profile = !selecting && !message.mine && message.user && onProfile
        const openThread = selecting ? undefined : onOpenThread
        const threadExpanded = (message.threadId || message.id) === openThreadId
        const replyCount = Math.max(message.replyCount ?? 0, visibleReplies.get(message.id) ?? 0)
        const body = message.body ?? message.text
        const avatarRequest = attachmentScope && message.user ? { ...attachmentScope, messageId: message.id } : undefined
        return (
          <li key={message.id}>
            {startsDay && <div className="rocketchat-day"><span>{day}</span></div>}
            <div className="rocketchat-message" data-message-id={message.id} data-group-start={startsGroup || undefined}
              data-search-target={highlightedId === message.id || undefined}
              data-mine={message.mine || undefined}
              data-selecting={selecting || undefined} data-selected={selecting && selected.has(message.id) || undefined}
              tabIndex={selecting ? undefined : 0}
              aria-keyshortcuts={onMenu && !selecting && !preview ? 'Shift+F10' : undefined}
              onClick={selecting ? event => {
                if (composing || event.target instanceof HTMLInputElement) return
                event.currentTarget.querySelector('input')?.focus({ preventScroll: true })
                onToggle?.(message, event.shiftKey)
              } : undefined}
              onContextMenu={event => {
                if (!onMenu) return
                event.preventDefault()
                const row = event.currentTarget
                ;(row.querySelector('input') ?? row).focus({ preventScroll: true })
                onMenu({ id: message.id, row, x: event.clientX, y: event.clientY })
              }}
              onKeyDown={event => {
                if (!onMenu || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return
                if (event.target !== event.currentTarget && !(event.target instanceof HTMLInputElement)) return
                event.preventDefault()
                const { left, bottom } = event.currentTarget.getBoundingClientRect()
                onMenu({ id: message.id, row: event.currentTarget, x: left, y: bottom })
              }}>
              {selecting && <input type="checkbox" checked={selected.has(message.id)} readOnly disabled={composing}
                onClick={event => onToggle?.(message, event.shiftKey)} aria-keyshortcuts="Shift+F10" aria-label={`${name} ${time} 메시지`} />}
              {startsGroup && !message.mine && (profile ? <button type="button" className="rocketchat-avatar" tabIndex={-1}
                aria-label={`${name} 프로필`} title="프로필 보기" onClick={event => profile(message, event.currentTarget)}>
                <RocketChatAvatar name={name} request={avatarRequest} />
              </button> : <RocketChatAvatar className="rocketchat-avatar" name={name} request={avatarRequest} />)}
              <div className="rocketchat-message-content">
                {startsGroup && (profile ? <button type="button" className="rocketchat-author"
                  aria-label={`${name} 프로필 보기`} title="프로필 보기" onClick={event => profile(message, event.currentTarget)}>{name}</button>
                  : <strong className="rocketchat-author">{message.mine ? '나' : name}</strong>)}
                <div className="rocketchat-message-line">
                  <div className="rocketchat-message-bubble">
                    {message.threadId && !threadView && <ThreadReference root={threadRoots?.get(message.threadId)}
                      expanded={threadExpanded} panelId={threadPanelId}
                      open={openThread && (trigger => openThread(message, trigger))} />}
                    {message.quotes?.map((quote, index) => <blockquote className="rocketchat-message-quote" key={index}>
                      {quote.name && <strong>{quote.name}</strong>}
                      <span>{quote.text || '첨부 메시지'}</span>
                    </blockquote>)}
                    {body && <RocketChatMessageText text={body} selecting={selecting} mentions={message.mentions} />}
                    {message.attachments.map((file, attachmentIndex) => (
                      <RocketChatAttachment key={attachmentIndex} file={file} onPreview={onAttachmentPreview}
                        request={file.id && attachmentScope && !selecting
                          ? { ...attachmentScope, messageId: message.id, attachmentId: file.id } : undefined} />
                    ))}
                  </div>
                  <div className="rocketchat-message-actions">
                    <time className="rocketchat-message-time" dateTime={message.ts}>{time}</time>
                    {onQuote && message.threadId && <button type="button" className="rocketchat-thread-quote" title="인용 답장"
                      aria-label={`${name} 메시지에 인용 답장`} onClick={() => onQuote(message)}>
                      <RiArrowGoBackLine size={15} aria-hidden="true" />
                    </button>}
                    {!selecting && message.text && <button type="button" className="rocketchat-message-copy"
                      aria-label="채팅 내용 복사" title="채팅 내용 복사" onClick={() => {
                        void navigator.clipboard.writeText(message.text).then(
                          () => toast.success('채팅 내용을 복사했습니다'),
                          () => toast.error('복사 실패', '클립보드에 접근할 수 없습니다')
                        )
                      }}>
                      <RiFileCopyLine size={14} aria-hidden="true" />복사
                    </button>}
                  </div>
                </div>
                {openThread && !message.threadId && replyCount > 0 && <button type="button" className="rocketchat-thread-link"
                  aria-expanded={threadExpanded} aria-controls={threadExpanded ? threadPanelId : undefined}
                  onClick={event => openThread(message, event.currentTarget)}>
                  <RiChatThreadLine size={14} aria-hidden="true" />답글 {replyCount}개
                </button>}
                {message.reactions.length > 0 && <span className="rocketchat-reactions">
                  {message.reactions.map(reaction => <ReactionChip key={reaction.emoji} reaction={reaction}
                    onClick={selecting || !onReact ? undefined : () => onReact(message, reaction.emoji)} disabled={!canReact} />)}
                </span>}
              </div>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function ReactionChip({ reaction, onClick, disabled }: { reaction: Reaction; onClick?: () => void; disabled: boolean }) {
  const preset = REACTION_CHOICES.get(reaction.emoji)
  const label = preset?.label ?? reaction.emoji
  const content = <><span aria-hidden="true">{preset?.symbol ?? reaction.emoji}</span> {reaction.count}</>
  return onClick
    ? <button type="button" className="rocketchat-reaction" aria-pressed={reaction.mine} data-mine={reaction.mine || undefined}
      aria-label={`${label}, ${reaction.count}개`} title={`${label} ${reaction.mine ? '취소' : '추가'}`}
      disabled={disabled} onClick={onClick}>{content}</button>
    : <span className="rocketchat-reaction" data-mine={reaction.mine || undefined} aria-label={`${label}, ${reaction.count}개`}>{content}</span>
}
