import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { RiCheckDoubleLine, RiCheckLine, RiMailUnreadLine, RiReplyLine } from 'react-icons/ri'
import { agentIdentityColor, agentSearchTerm } from '../../lib/agentIdentity'
import type { MessageState } from '../../lib/agentMessageMap'
import { historyMessageState, historyPartyLabel } from '../../lib/agentMessagePages'
import { matchName } from '../../lib/containerSearch'
import type { AgentMessage } from '../../types'

const dateFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'long' })
const timeFormat = new Intl.DateTimeFormat('ko-KR', { hour: 'numeric', minute: '2-digit' })
const PREVIEW_LINES = 4
const readStates = {
  unread: { label: '안 읽음', Icon: RiMailUnreadLine },
  seen: { label: '읽음', Icon: RiCheckLine },
  answered: { label: '답함', Icon: RiCheckDoubleLine }
}

export function MessageSearchText({ text, term }: { text: string; term: string }) {
  const parts = term && matchName(text.normalize('NFC'), [term])
  return parts ? parts.map((part, index) => part.isMatch ? <mark key={index}>{part.text}</mark> : part.text) : text
}

function MessageBubble({ message, original, state, term, name }: {
  message: AgentMessage
  original?: AgentMessage
  state: MessageState
  term: string
  name: string
}) {
  const bodyId = useId()
  const body = useRef<HTMLParagraphElement>(null)
  const [expansion, setExpansion] = useState<{ term: string; open: boolean }>()
  const [overflows, setOverflows] = useState(false)
  const open = expansion?.term === term ? expansion.open : Boolean(term && agentSearchTerm(message.text).includes(term))
  const sentAt = new Date(message.sentAt)
  const quote = original?.text.trimStart().split(/\r\n?|\n/, 1)[0]
  const { label, Icon } = readStates[state]

  useLayoutEffect(() => {
    const element = body.current
    if (!element) return
    const measure = () => {
      const lineHeight = parseFloat(getComputedStyle(element).lineHeight)
      setOverflows(element.scrollHeight > PREVIEW_LINES * lineHeight + 1)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [message.text])

  return (
    <article className="agent-thread-message" aria-label={name}>
      <div className="agent-message-bubble">
        {quote && <blockquote className="agent-message-reply" aria-label="원 메시지">
          <RiReplyLine aria-hidden="true" />
          <span title={quote}><MessageSearchText text={quote} term={term} /></span>
        </blockquote>}
        <p ref={body} id={bodyId} className="agent-message-body" data-collapsed={!open} style={{ '--message-preview-lines': PREVIEW_LINES } as CSSProperties}>
          <MessageSearchText text={message.text} term={term} />
        </p>
        {overflows && <button type="button" className="agent-message-expand" aria-controls={bodyId} aria-expanded={open}
          onClick={() => setExpansion({ term, open: !open })}>{open ? '접기' : '더 보기'}</button>}
      </div>
      <footer className="agent-message-meta">
        <time dateTime={sentAt.toISOString()} title={sentAt.toLocaleString()}>{timeFormat.format(sentAt)}</time>
        {message.urgent && <span className="agent-message-urgent" title="작업 중이어도 받는 에이전트의 채팅에 바로 알렸습니다">긴급</span>}
        {message.via === 'assistant' && <span className="agent-message-via" title="AI 비서가 AI 비서 API 로 보낸 메시지입니다">AI 비서</span>}
        <span className="agent-read-state" data-state={state} title={message.seenAt ? new Date(message.seenAt).toLocaleString() : undefined}>
          <Icon aria-hidden="true" />{label}
        </span>
      </footer>
    </article>
  )
}

interface MessageGroup {
  from: string
  to: string
  messages: AgentMessage[]
}

function groupMessages(messages: readonly AgentMessage[]) {
  const days: { label: string; groups: MessageGroup[] }[] = []
  for (const message of messages) {
    const label = dateFormat.format(message.sentAt)
    let day = days[days.length - 1]
    if (!day || day.label !== label) {
      day = { label, groups: [] }
      days.push(day)
    }
    const group = day.groups[day.groups.length - 1]
    if (group?.from === message.from && group.to === message.to) group.messages.push(message)
    else day.groups.push({ from: message.from, to: message.to, messages: [message] })
  }
  return days
}

/** An earlier run's party: its role then, else its old id (never matched to this run's agents) */
function HistoryParty({ id, role, term }: { id: string; role?: string; term: string }) {
  const name = historyPartyLabel(id, role)
  return (
    <span className="agent-message-actor" title={name === id ? undefined : id}>
      <span className="agent-message-actor-name"><MessageSearchText text={name} term={term} /></span>
    </span>
  )
}

/** Earlier runs' messages, read-only and dimmed above this run's */
function HistoryMessages({ messages, term }: { messages: readonly AgentMessage[]; term: string }) {
  const originals = useMemo(() => new Map(messages.map(message => [message.id, message])), [messages])
  return (
    <div className="agent-message-history" role="group" aria-label="지난 기록">
      <div className="agent-message-date">지난 기록</div>
      {groupMessages(messages).map(day => (
        <div key={day.label} className="agent-message-day">
          <div className="agent-message-date">{day.label}</div>
          {day.groups.map(group => {
            const first = group.messages[0]
            const from = historyPartyLabel(group.from, first.fromRole)
            const to = historyPartyLabel(group.to, first.toRole)
            return (
              <div key={first.id} className="agent-message-group" data-side="left" data-sender={group.from}
                style={{ '--agent-bubble-color': 'var(--text-secondary)' } as CSSProperties}>
                <div className="agent-message-group-label" title={first.project?.name}>
                  <HistoryParty id={group.from} role={first.fromRole} term={term} />
                  <span className="agent-message-send-arrow" aria-hidden="true">{'→ '}</span>
                  <HistoryParty id={group.to} role={first.toRole} term={term} />
                </div>
                {group.messages.map(message => {
                  const original = message.replyTo ? originals.get(message.replyTo) : undefined
                  return <MessageBubble key={message.id} message={message} original={original?.from === message.to && original.to === message.from ? original : undefined}
                    state={historyMessageState(message)} term={term} name={`지난 기록: ${from} → ${to}`} />
                })}
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}

export interface OlderMessages {
  loading: boolean
  onLoad: () => void
}

export function AgentMessageThread({ messages, originals, name, actor, identityOf, states, term, rightAgent, pair = false, history = [], older }: {
  messages: readonly AgentMessage[]
  originals: ReadonlyMap<string, AgentMessage>
  name: string
  actor: (id: string, nameOnly?: boolean) => ReactNode
  identityOf: (id: string) => string
  states: ReadonlyMap<string, MessageState>
  term: string
  rightAgent?: string
  pair?: boolean
  /** Earlier runs' messages, oldest first (the list view only) */
  history?: readonly AgentMessage[]
  /** There are older messages to read: the button at the top */
  older?: OlderMessages
}) {
  const threadRef = useRef<HTMLDivElement>(null)
  // Reading older messages adds them above: keep the message that was at the top where it was
  const fromBottom = useRef<number | null>(null)
  useLayoutEffect(() => {
    const thread = threadRef.current
    if (!thread || fromBottom.current === null || older?.loading) return
    thread.scrollTop = thread.scrollHeight - fromBottom.current
    fromBottom.current = null
  }, [messages.length, history.length, older?.loading])
  const loadOlder = () => {
    const thread = threadRef.current
    if (thread) fromBottom.current = thread.scrollHeight - thread.scrollTop
    older?.onLoad()
  }
  return (
    <div ref={threadRef} className="agent-message-thread" role="log" tabIndex={0} aria-label={name}>
      {older && <button type="button" className="agent-message-expand agent-message-older" disabled={older.loading} onClick={loadOlder}>
        {older.loading ? '불러오는 중…' : '이전 메시지 더 보기'}
      </button>}
      {history.length > 0 && <HistoryMessages messages={history} term={term} />}
      {messages.length === 0 && history.length === 0 && <p className="form-hint">{term ? '검색에 맞는 메시지가 없습니다.' : '아직 메시지가 없습니다.'}</p>}
      {groupMessages(messages).map(day => (
        <div key={day.label} className="agent-message-day">
          <div className="agent-message-date">{day.label}</div>
          {day.groups.map(group => {
            const outgoing = group.from === rightAgent
            return (
              <div key={group.messages[0].id} className="agent-message-group" data-side={outgoing ? 'right' : 'left'} data-sender={group.from}
                style={{ '--agent-bubble-color': group.from === 'user' ? 'var(--text-secondary)' : agentIdentityColor(group.from) } as CSSProperties}>
                <div className="agent-message-group-label">
                  {actor(group.from, outgoing && !pair)}
                  {!pair && rightAgent === undefined && <><span className="agent-message-send-arrow" aria-hidden="true">{'→ '}</span>{actor(group.to)}</>}
                </div>
                {group.messages.map(message => {
                  const original = message.replyTo ? originals.get(message.replyTo) : undefined
                  return <MessageBubble key={message.id} message={message} original={original?.from === message.to && original.to === message.from ? original : undefined}
                    state={states.get(message.id) ?? 'unread'} term={term} name={identityOf(message.from) + ' → ' + identityOf(message.to)} />
                })}
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}
