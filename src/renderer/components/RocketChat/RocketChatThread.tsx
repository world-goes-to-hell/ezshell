import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { RiArrowGoBackLine, RiChatThreadLine, RiCloseLine, RiSendPlaneLine } from 'react-icons/ri'
import type { RocketChatMessage, RocketChatThreadRequest } from '../../types'
import type { AttachmentPreview } from './RocketChatAttachment'
import { RocketChatMentionList, useRocketChatMentions } from './RocketChatMentions'
import { author, MessageTranscript } from './RocketChatTranscript'

type ThreadContent = { messages: RocketChatMessage[]; hasMore: boolean }
const NO_SELECTION = new Set<string>()
const MAX_LENGTH = 65_536

const mergeMessages = (rootId: string, messages: RocketChatMessage[], changes: Map<string, RocketChatMessage | null>) => {
  const merged = new Map(messages.map(message => [message.id, message]))
  for (const [id, message] of changes) {
    if (message) merged.set(id, message)
    else merged.delete(id)
  }
  const root = merged.get(rootId)
  merged.delete(rootId)
  const replies = [...merged.values()].sort((a, b) => a.ts.localeCompare(b.ts))
  return root ? [root, ...replies] : replies
}

export function RocketChatThread({ id, request, rootId, active, postBlocked, drafts, onClose, onPosted, onPostingChange, onAttachmentPreview, onRoot }: {
  id: string
  request: RocketChatThreadRequest
  rootId: string
  active: boolean
  postBlocked: string
  drafts: Map<string, string>
  onClose: () => void
  onPosted: (message: RocketChatMessage) => void
  onPostingChange: (posting: boolean) => void
  onAttachmentPreview: (preview: AttachmentPreview) => void
  onRoot: (message: RocketChatMessage) => void
}) {
  const [content, setContent] = useState<ThreadContent>({ messages: [], hasMore: false })
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [draft, setDraft] = useState(() => drafts.get(rootId) ?? '')
  const [quoteId, setQuoteId] = useState<string>()
  const [posting, setPosting] = useState(false)
  const [postError, setPostError] = useState('')
  const [retryUntil, setRetryUntil] = useState(0)
  const [now, setNow] = useState(Date.now)
  const list = useRef<HTMLUListElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const mounted = useRef(false)
  const requestInFlight = useRef<Map<string, RocketChatMessage | null> | null>(null)
  const sending = useRef(false)
  const draftId = useRef<string | null>(null)
  const scroll = useRef<number | 'bottom'>('bottom')
  const root = content.messages[0]?.id === rootId ? content.messages[0] : null
  const quote = quoteId && content.messages.find(message => message.id === quoteId)
  const retrySeconds = Math.max(0, Math.ceil((retryUntil - now) / 1000))
  const canWrite = Boolean(active && root && !postBlocked)
  const mentions = useRocketChatMentions(input, canWrite && !posting ? request : undefined, updateDraft, MAX_LENGTH)

  async function load(more = false) {
    if (requestInFlight.current) return
    const changes = new Map<string, RocketChatMessage | null>()
    requestInFlight.current = changes
    setLoadError('')
    setLoading(true)
    try {
      const result = await window.electronAPI.rocketChatThreadHistory({ ...request, more })
      if (requestInFlight.current !== changes) return
      if (!result.success) {
        setLoadError(result.error)
        return
      }
      scroll.current = more && list.current ? list.current.scrollTop - list.current.scrollHeight : 'bottom'
      const messages = mergeMessages(rootId, [result.root, ...result.messages], changes)
      setContent({ messages, hasMore: result.hasMore })
      if (!more && messages[0]?.id === rootId) onRoot(messages[0])
      if (!more && !postBlocked && active) window.requestAnimationFrame(() => input.current?.focus({ preventScroll: true }))
    } catch {
      if (requestInFlight.current === changes) setLoadError('스레드 답글을 불러오지 못했습니다.')
    } finally {
      if (requestInFlight.current === changes) {
        requestInFlight.current = null
        setLoading(false)
      }
    }
  }

  const start = useEffectEvent(() => { void load() })
  const sync = useEffectEvent((updated: RocketChatMessage[], removed: string[]) => {
    const changes = new Map<string, RocketChatMessage | null>(updated.map(message => [message.id, message]))
    for (const id of removed) changes.set(id, null)
    const pending = requestInFlight.current
    if (pending) for (const [id, message] of changes) pending.set(id, message)
    const transcript = list.current
    if (transcript && transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop <= 24) scroll.current = 'bottom'
    setContent(value => ({ ...value, messages: mergeMessages(rootId, value.messages, changes) }))
    if (removed.includes(rootId)) setLoadError('스레드 원글이 삭제되었습니다.')
    if (quoteId && removed.includes(quoteId)) {
      setQuoteId(undefined)
      setPostError('인용하려던 답글이 삭제되었습니다.')
    }
  })
  useEffect(() => {
    mounted.current = true
    close.current?.focus({ preventScroll: true })
    const unsubscribe = window.electronAPI.onRocketChatRoomSync(change => {
      if (change.viewId === request.viewId && 'threadId' in change && change.threadId === rootId) {
        sync(change.threadUpdated, change.threadRemoved)
      }
    })
    start()
    return () => {
      mounted.current = false
      requestInFlight.current = null
      unsubscribe()
      void window.electronAPI.rocketChatThreadClose(request).catch(() => {})
    }
  }, [request, rootId])

  useLayoutEffect(() => {
    const transcript = list.current
    if (!transcript) return
    if (scroll.current === 'bottom') transcript.scrollTop = transcript.scrollHeight
    else if (scroll.current !== 0) transcript.scrollTop = transcript.scrollHeight + scroll.current
    scroll.current = 0
  }, [content.messages])

  useEffect(() => {
    if (!retryUntil) return
    const timer = window.setInterval(() => {
      const current = Date.now()
      setNow(current)
      if (current >= retryUntil) setRetryUntil(0)
    }, 200)
    return () => window.clearInterval(timer)
  }, [retryUntil])

  function updateDraft(value: string) {
    if (value) drafts.set(rootId, value)
    else drafts.delete(rootId)
    setDraft(value)
    setPostError('')
  }

  async function send() {
    if (!canWrite || !draft.trim() || sending.current || retrySeconds) return
    mentions.close()
    draftId.current ??= crypto.randomUUID()
    sending.current = true
    setPosting(true)
    onPostingChange(true)
    setPostError('')
    try {
      const result = await window.electronAPI.rocketChatSendMessage({ roomId: request.roomId, viewId: request.viewId,
        replyToId: rootId, quoteMessageId: quote ? quote.id : undefined, text: draft, draftId: draftId.current })
      if (!mounted.current) return
      if (!result.success) {
        setPostError(result.error)
        if (result.retryIn) {
          const current = Date.now()
          setNow(current)
          setRetryUntil(current + result.retryIn)
        }
        return
      }
      onPosted(result.message)
      scroll.current = 'bottom'
      setContent(value => ({ ...value, messages: mergeMessages(rootId, value.messages, new Map([[result.message.id, result.message]])) }))
      draftId.current = null
      updateDraft('')
      setQuoteId(undefined)
    } catch {
      if (mounted.current) setPostError('전송 결과를 확인하지 못했습니다. 같은 내용을 다시 보내면 기존 전송도 확인합니다.')
    } finally {
      sending.current = false
      if (mounted.current) {
        setPosting(false)
        onPostingChange(false)
      }
    }
  }

  return <section id={id} className="rocketchat-thread-panel" aria-label="스레드" aria-busy={loading}>
    <header className="rocketchat-thread-header">
      <h3><RiChatThreadLine size={17} aria-hidden="true" />스레드</h3>
      {content.hasMore && <button type="button" className="btn-secondary" disabled={loading} onClick={() => void load(true)}>이전 답글</button>}
      <button type="button" ref={close} className="modal-close-btn" aria-label="스레드 닫기" title="스레드 닫기 (Esc)"
        disabled={posting} onClick={onClose}><RiCloseLine size={18} aria-hidden="true" /></button>
    </header>
    {loadError && <div className="rocketchat-picker-tools rocketchat-history-error">
      <span className="rocketchat-error" role="alert">{loadError}</span>
      {!root && <button type="button" className="btn-secondary" onClick={() => void load()}>다시 불러오기</button>}
    </div>}
    <div className="rocketchat-transcript">
      {loading && <span className="rocketchat-history-loading" role="status">답글 불러오는 중…</span>}
      <MessageTranscript threadView list={list} messages={content.messages} selecting={false} selected={NO_SELECTION} composing={false}
        canReact={false} attachmentScope={request} onAttachmentPreview={onAttachmentPreview}
        onQuote={canWrite && !posting ? message => {
          setQuoteId(message.id)
          setPostError('')
          input.current?.focus()
        } : undefined} />
    </div>
    {root && (postBlocked ? <div className="rocketchat-composer rocketchat-composer-notice">{postBlocked}</div>
      : <form className="rocketchat-composer" onSubmit={event => { event.preventDefault(); void send() }}>
        <div className="rocketchat-compose-box">
          {quote && <div className="rocketchat-reply">
            <RiArrowGoBackLine size={16} aria-hidden="true" />
            <div><strong>{author(quote)} 메시지 인용</strong><span>{quote.body ?? (quote.text || quote.attachments[0]?.title || '첨부 메시지')}</span></div>
            <button type="button" className="modal-close-btn" aria-label="인용 취소" disabled={posting}
              onClick={() => { setQuoteId(undefined); setPostError(''); input.current?.focus() }}><RiCloseLine size={16} aria-hidden="true" /></button>
          </div>}
          <textarea ref={input} aria-label="스레드 답글" placeholder="스레드에 답글 쓰기" rows={1} maxLength={MAX_LENGTH} readOnly={posting} value={draft}
            aria-autocomplete="list" aria-controls={mentions.open ? mentions.id : undefined}
            aria-activedescendant={mentions.open && mentions.highlighted >= 0 ? `${mentions.id}-${mentions.highlighted}` : undefined}
            onChange={event => { updateDraft(event.currentTarget.value); mentions.sync(event.currentTarget) }}
            onSelect={event => mentions.sync(event.currentTarget)} onBlur={mentions.close}
            onCompositionStart={mentions.startComposition} onCompositionEnd={event => mentions.endComposition(event.currentTarget)}
            onKeyDown={event => {
              if (mentions.onKeyDown(event) || event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey ||
                event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              event.preventDefault()
              if (!event.repeat) void send()
            }} />
          {mentions.open && <RocketChatMentionList {...mentions} />}
          <div className="rocketchat-compose-actions">
            <div className="rocketchat-compose-shortcuts"><span><kbd>Enter</kbd> 전송</span><span><kbd>Shift+Enter</kbd> 줄바꿈</span></div>
            <button type="submit" className="btn-primary rocketchat-post" disabled={!canWrite || !draft.trim() || posting || retrySeconds > 0}>
              <RiSendPlaneLine size={15} aria-hidden="true" />{posting ? '보내는 중…' : '답글 보내기'}
            </button>
          </div>
        </div>
        {(postError || retrySeconds > 0) && <p className="rocketchat-composer-error rocketchat-error" role="alert">
          {retrySeconds > 0 ? `전송이 제한되었습니다. ${retrySeconds}초 후 다시 보낼 수 있습니다.` : postError}
        </p>}
      </form>)}
  </section>
}
