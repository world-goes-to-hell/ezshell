import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { RiArrowDownSLine, RiArrowGoBackLine, RiArrowUpSLine, RiChat3Line, RiCloseLine,
  RiFileLine, RiPaletteLine, RiSendPlaneLine } from 'react-icons/ri'
import { chatAppearance, FOLLOW_APP_CHAT_THEME } from '../../themes/chatThemes'
import type { RocketChatAgentDraft, RocketChatMessage, RocketChatRoom } from '../../types'
import { SelectMenu } from '../ui/SelectMenu'
import { RocketChatMessageMenu } from './RocketChatMessageMenu'
import { REACTION_CHOICES, quickReactions, readReactionUsage, recordReactionUse } from './rocketChatReactions'

const MAX_SELECTION = 200
const MAX_DRAFT_LENGTH = 65_536
const PAGE_DELAY = 150
const MESSAGE_GROUP_INTERVAL = 5 * 60_000
const EMPTY_PAGE: RocketChatMessage[] = []
const CHAT_THEME_KEY = 'ezshell.rocketchat.theme'
const THEME_OPTIONS = [
  { value: FOLLOW_APP_CHAT_THEME, label: '앱 테마 따르기' },
  { value: 'chat-paper', label: '밝게' },
  { value: 'chat-midnight', label: '어둡게' }
]
type MessageMenu = { id: string; row: HTMLElement; x: number; y: number }
type Reaction = RocketChatMessage['reactions'][number]
const formatDay = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric', weekday: 'short'
})
const formatTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', hour: 'numeric', minute: '2-digit'
})

export const rocketRoomName = (room: RocketChatRoom) => room.displayName || room.name || '이름 없는 대화'
const author = (message: RocketChatMessage) => message.name || message.user || '보낸 사람 알 수 없음'

function MessageTranscript({ messages, list, selecting, selected, composing, canReact, onToggle, onMenu, onReact }: {
  messages: RocketChatMessage[]
  list: RefObject<HTMLUListElement | null>
  selecting: boolean
  selected: ReadonlySet<string>
  composing: boolean
  canReact: boolean
  onToggle: (message: RocketChatMessage, shift: boolean) => void
  onMenu: (menu: MessageMenu) => void
  onReact: (message: RocketChatMessage, emoji: string) => void
}) {
  const Row = selecting ? 'label' : 'div'
  return (
    <ul className="rocketchat-messages" ref={list} aria-label="대화 기록" tabIndex={0}>
      {messages.map((message, index) => {
        const previous = messages[index - 1]
        const date = new Date(message.ts)
        const day = formatDay.format(date)
        const time = formatTime.format(date)
        const name = author(message)
        const sender = message.user || message.name
        const startsDay = !previous || day !== formatDay.format(new Date(previous.ts))
        const startsGroup = startsDay || !sender || sender !== (previous.user || previous.name) ||
          date.getTime() - Date.parse(previous.ts) > MESSAGE_GROUP_INTERVAL
        return (
          <li key={message.id}>
            {startsDay && <div className="rocketchat-day"><span>{day}</span></div>}
            <Row className="rocketchat-message" data-message-id={message.id} data-group-start={startsGroup || undefined}
              data-selecting={selecting || undefined} data-selected={selecting && selected.has(message.id) || undefined}
              tabIndex={selecting ? undefined : 0}
              aria-keyshortcuts={selecting ? undefined : 'Shift+F10'}
              onContextMenu={event => {
                event.preventDefault()
                const row = event.currentTarget
                ;(row.querySelector('input') ?? row).focus({ preventScroll: true })
                onMenu({ id: message.id, row, x: event.clientX, y: event.clientY })
              }}
              onKeyDown={event => {
                if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
                if (event.target !== event.currentTarget && !(event.target instanceof HTMLInputElement)) return
                event.preventDefault()
                const { left, bottom } = event.currentTarget.getBoundingClientRect()
                onMenu({ id: message.id, row: event.currentTarget, x: left, y: bottom })
              }}>
              {selecting && <input type="checkbox" checked={selected.has(message.id)} readOnly disabled={composing}
                onClick={event => onToggle(message, event.shiftKey)} aria-keyshortcuts="Shift+F10" aria-label={`${name} ${time} 메시지`} />}
              {startsGroup && <span className="rocketchat-avatar" aria-hidden="true">{[...name.trim()][0] || '?'}</span>}
              <span className="rocketchat-message-content">
                {startsGroup && <strong className="rocketchat-author">{name}</strong>}
                {message.threadId && <span className="rocketchat-thread">스레드 답글</span>}
                <span className="rocketchat-message-text">{message.text}</span>
                {message.attachments.map(({ title }, attachmentIndex) => (
                  <span className="rocketchat-attachment" key={attachmentIndex}>
                    <RiFileLine size={14} aria-hidden="true" />
                    {'[첨부' + (title ? ': ' + title : '') + ']'}
                  </span>
                ))}
                {message.reactions.length > 0 && <span className="rocketchat-reactions">
                  {message.reactions.map(reaction => <ReactionChip key={reaction.emoji} reaction={reaction}
                    onClick={selecting ? undefined : () => onReact(message, reaction.emoji)} disabled={!canReact} />)}
                </span>}
              </span>
              <time className="rocketchat-message-time" dateTime={message.ts}>{time}</time>
            </Row>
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

function RoomMessages({ room, onCompose, menuContainer, theme, onTheme }: {
  room: RocketChatRoom
  onCompose: (draft: RocketChatAgentDraft) => void
  menuContainer: HTMLElement | null
  theme: string
  onTheme: (theme: string) => void
}) {
  const [history, setHistory] = useState<{ pages: RocketChatMessage[][]; total: number }>({ pages: [], total: 0 })
  const [pageIndex, setPageIndex] = useState(0)
  const [retry, setRetry] = useState(0)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [selectedSender, setSelectedSender] = useState<RocketChatMessage | null>(null)
  const [loading, setLoading] = useState(true)
  const [ready, setReady] = useState(false)
  const [draft, setDraft] = useState('')
  const [replyTo, setReplyTo] = useState<RocketChatMessage | null>(null)
  const [menu, setMenu] = useState<MessageMenu | null>(null)
  const [reactionUsage, setReactionUsage] = useState(readReactionUsage)
  const [reacting, setReacting] = useState(false)
  const [reactionError, setReactionError] = useState('')
  const [posting, setPosting] = useState(false)
  const [postError, setPostError] = useState('')
  const [composing, setComposing] = useState(false)
  const [limited, setLimited] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const view = useRef<{ id: string; started: boolean } | null>(null)
  const last = useRef<string | null>(null)
  const selectionFocus = useRef<string | null>(null)
  const list = useRef<HTMLUListElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const keepBottom = useRef(false)
  const draftId = useRef<string | null>(null)
  const postInFlight = useRef(false)
  const reactionInFlight = useRef(false)
  const { pages, total } = history
  const visible = pages[pageIndex] ?? EMPTY_PAGE
  const menuTarget = menu && visible.find(message => message.id === menu.id)
  const postBlocked = room.encrypted ? '종단간 암호화가 설정된 방입니다. 로켓챗에서 메시지를 보내 주세요.'
    : room.archived ? '보관된 방입니다.' : ''

  useEffect(() => {
    const id = crypto.randomUUID()
    view.current = { id, started: false }
    return () => {
      view.current = null
      void window.electronAPI.rocketChatHistoryClose(id).catch(() => {})
    }
  }, [room.id])

  useEffect(() => {
    const opened = view.current
    if (!opened) return
    let active = true
    async function readPages(current: NonNullable<typeof opened>) {
      setLoading(true)
      setLoadError('')
      try {
        while (active) {
          const result = await window.electronAPI.rocketChatHistory({ roomId: room.id, viewId: current.id, start: !current.started })
          if (!active) return
          if (!result.success) {
            setLoadError(result.error)
            return
          }
          current.started = true
          setReady(true)
          if (result.messages.length) {
            setHistory(value => ({ pages: [...value.pages, result.messages], total: value.total + result.messages.length }))
          }
          if (result.done) return
          await new Promise(resolve => window.setTimeout(resolve, PAGE_DELAY))
        }
      } catch {
        if (active) setLoadError('대화를 읽지 못했습니다.')
      } finally {
        if (active) setLoading(false)
      }
    }
    void readPages(opened)
    return () => { active = false }
  }, [room.id, retry])

  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight
  }, [pageIndex, visible.length])

  useLayoutEffect(() => {
    if (!replyTo || selecting) return
    const frame = window.requestAnimationFrame(() => input.current?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [replyTo, selecting])

  useLayoutEffect(() => {
    if (keepBottom.current && list.current) list.current.scrollTop = list.current.scrollHeight
    keepBottom.current = false
  }, [replyTo, selecting])

  useLayoutEffect(() => {
    const id = selectionFocus.current
    if (!id) return
    selectionFocus.current = null
    const row = list.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)
    const target = selecting ? row?.querySelector('input') : row
    ;(target ?? list.current)?.focus({ preventScroll: true })
  }, [selecting])

  function select(ids: string[], include: boolean) {
    const next = new Set(selected)
    let capped = false
    for (const id of ids) {
      if (!include) next.delete(id)
      else if (next.size < MAX_SELECTION) next.add(id)
      else if (!next.has(id)) capped = true
    }
    setSelected(next)
    setLimited(capped)
    setError('')
  }

  function toggle(message: RocketChatMessage, shift: boolean) {
    let ids = [message.id]
    if (shift && last.current) {
      const ordered = [...pages].reverse().flat()
      const from = ordered.findIndex(message => message.id === last.current)
      const to = ordered.findIndex(item => item.id === message.id)
      if (from >= 0 && to >= 0) ids = ordered.slice(Math.min(from, to), Math.max(from, to) + 1).map(message => message.id)
    }
    const include = !selected.has(message.id)
    last.current = message.id
    setSelectedSender(include && message.user ? message : null)
    select(ids, include)
  }

  function clearSelection() {
    selectionFocus.current = last.current
    changeSelectionMode(false)
    last.current = null
    setSelectedSender(null)
    select([...selected], false)
  }

  function changeSelectionMode(next: boolean) {
    const transcript = list.current
    keepBottom.current = Boolean(transcript && transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop < 3)
    setSelecting(next)
  }

  function selectFromMenu(message: RocketChatMessage) {
    if (!selecting) {
      selectionFocus.current = message.id
      changeSelectionMode(true)
    }
    toggle(message, false)
  }

  function showLatest() {
    setPageIndex(0)
    if (pageIndex === 0 && list.current) list.current.scrollTop = list.current.scrollHeight
  }

  function changeReply(message: RocketChatMessage | null) {
    const transcript = list.current
    keepBottom.current = Boolean(transcript && transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop < 3)
    if (message?.id !== replyTo?.id) draftId.current = null
    setReplyTo(message ? { ...message } : null)
    setPostError('')
  }

  async function react(message: RocketChatMessage, emoji: string) {
    const opened = view.current
    if (!opened?.started || postBlocked || reactionInFlight.current) return
    reactionInFlight.current = true
    setReacting(true)
    setReactionError('')
    const shouldReact = !message.reactions.some(reaction => reaction.emoji === emoji && reaction.mine)
    try {
      const result = await window.electronAPI.rocketChatReact({
        roomId: room.id, viewId: opened.id, messageId: message.id, emoji, shouldReact
      })
      if (opened !== view.current) return
      if (result.success) {
        if (shouldReact && result.message.reactions.some(reaction => reaction.emoji === emoji && reaction.mine)) {
          setReactionUsage(recordReactionUse(reactionUsage, emoji))
        }
        setHistory(value => ({ ...value, pages: value.pages.map(page => page.some(item => item.id === message.id)
          ? page.map(item => item.id === message.id ? result.message : item) : page) }))
      } else {
        setReactionError(result.error)
      }
    } catch {
      if (opened === view.current) setReactionError('리액션을 업데이트하지 못했습니다.')
    } finally {
      reactionInFlight.current = false
      if (opened === view.current) setReacting(false)
    }
  }

  async function postDraft() {
    const opened = view.current
    if (!opened?.started || postBlocked || !draft.trim() || postInFlight.current) return
    draftId.current ??= crypto.randomUUID()
    postInFlight.current = true
    setPosting(true)
    setPostError('')
    try {
      const result = await window.electronAPI.rocketChatSendMessage({
        roomId: room.id, viewId: opened.id, draftId: draftId.current, text: draft, replyToId: replyTo?.id
      })
      if (opened !== view.current) return
      if (!result.success) {
        setPostError(result.error)
        return
      }
      const { message } = result
      setHistory(value => {
        if (value.pages.some(page => page.some(item => item.id === message.id))) return value
        const [latest = [], ...older] = value.pages
        const updated = [...latest, message].sort((a, b) => a.ts.localeCompare(b.ts))
        return { pages: [updated, ...older], total: value.total + 1 }
      })
      draftId.current = null
      setDraft('')
      setReplyTo(null)
      showLatest()
    } catch {
      if (opened === view.current) setPostError('전송 결과를 확인하지 못했습니다. 같은 내용을 다시 보내면 기존 전송도 확인합니다.')
    } finally {
      postInFlight.current = false
      if (opened === view.current) setPosting(false)
    }
  }

  async function compose() {
    const opened = view.current
    if (!opened || !selected.size || composing) return
    setComposing(true)
    setError('')
    try {
      const result = await window.electronAPI.rocketChatCompose({ roomId: room.id, viewId: opened.id, messageIds: [...selected] })
      if (opened !== view.current) return
      if (result.success) onCompose(result)
      else setError(result.error)
    } catch {
      if (opened === view.current) setError('보낼 내용을 만들지 못했습니다.')
    } finally {
      if (opened === view.current) setComposing(false)
    }
  }

  return <>
    <header className="rocketchat-picker-header">
      <Dialog.Title className="modal-title">
        <RiChat3Line size={19} aria-hidden="true" />
        <span title={rocketRoomName(room)}>{rocketRoomName(room)}</span>
      </Dialog.Title>
      <SelectMenu ariaLabel="채팅 테마" value={theme} options={THEME_OPTIONS} onChange={onTheme}
        icon={<RiPaletteLine size={16} aria-hidden="true" />} iconOnly size="compact" portalContainer={menuContainer} />
      <Dialog.Close className="modal-close-btn" aria-label="대화 닫기" title="닫기"><RiCloseLine size={18} aria-hidden="true" /></Dialog.Close>
    </header>
    <div className="rocketchat-history-bar">
      <nav className="rocketchat-picker-tools" aria-label="대화 기록 이동">
        <button type="button" className="btn-secondary" disabled={pageIndex >= pages.length - 1}
          onClick={() => setPageIndex(pageIndex + 1)}><RiArrowUpSLine size={15} aria-hidden="true" />이전 글</button>
        <button type="button" className="btn-secondary" disabled={pageIndex === 0}
          onClick={() => setPageIndex(pageIndex - 1)}><RiArrowDownSLine size={15} aria-hidden="true" />다음 글</button>
        <button type="button" className="btn-secondary" disabled={!total} onClick={showLatest}>최신 글</button>
        {pages.length > 2 && <button type="button" className="btn-secondary"
          disabled={loading || Boolean(loadError) || pageIndex === pages.length - 1}
          onClick={() => setPageIndex(pages.length - 1)}>가장 오래된 글</button>}
        {pages.length > 1 && <span>{pageIndex + 1} / {pages.length}쪽</span>}
      </nav>
      <div className="rocketchat-picker-tools rocketchat-history-state">
        {loading && <span className="rocketchat-history-loading" role="status">{total ? '이전 글 불러오는 중…' : '대화를 불러오는 중…'}</span>}
        <span className="rocketchat-history-count">{total.toLocaleString('ko-KR')}개</span>
      </div>
    </div>
    {loadError && <div className="rocketchat-picker-tools rocketchat-history-error">
      <span className="rocketchat-error" role="alert">{loadError}</span>
      <button type="button" className="btn-secondary" onClick={() => setRetry(value => value + 1)}>다시 불러오기</button>
    </div>}
    {visible.length ? <MessageTranscript messages={visible} list={list} selecting={selecting} selected={selected}
      composing={composing} onToggle={toggle} canReact={!postBlocked && !reacting} onReact={(message, emoji) => void react(message, emoji)}
      onMenu={setMenu} />
      : <p className="rocketchat-empty">{loading || loadError ? '' : '표시할 메시지가 없습니다.'}</p>}
    {menu && menuTarget && <RocketChatMessageMenu
      key={`${menu.id}:${menu.x}:${menu.y}`} position={menu} portalContainer={menuContainer}
      message={menuTarget} quick={quickReactions(reactionUsage)}
      reacting={reacting || selecting || Boolean(postBlocked)} replyingDisabled={posting || selecting || Boolean(postBlocked)}
      selected={selected.has(menuTarget.id)} selectionDisabled={posting || composing}
      onSelectMessage={() => selectFromMenu(menuTarget)}
      onClose={() => {
        setMenu(null)
        const target = menu.row.querySelector('input') ?? menu.row
        target.focus({ preventScroll: true })
      }}
      onReply={() => changeReply(menuTarget)} onReact={emoji => void react(menuTarget, emoji)} />}
    {reactionError && <div className="rocketchat-picker-tools rocketchat-history-error">
      <span className="rocketchat-error" role="alert">{reactionError}</span>
    </div>}
    {!selecting && (postBlocked ? <div className="rocketchat-composer rocketchat-composer-status">{postBlocked}</div>
      : <form className="rocketchat-composer" onSubmit={event => { event.preventDefault(); void postDraft() }}>
        {replyTo && <div className="rocketchat-reply">
          <RiArrowGoBackLine size={15} aria-hidden="true" />
          <div>
            <strong>{author(replyTo)}에게 답글</strong>
            <span>{replyTo.text || replyTo.attachments[0]?.title || '첨부 메시지'}</span>
          </div>
          <button type="button" className="modal-close-btn" aria-label="답글 취소" disabled={posting}
            onClick={() => { changeReply(null); input.current?.focus() }}><RiCloseLine size={16} aria-hidden="true" /></button>
        </div>}
        <div className="rocketchat-compose-row">
          <textarea ref={input} aria-label="로켓챗 메시지" placeholder={replyTo ? '답글 쓰기' : '메시지 쓰기'} rows={2} maxLength={MAX_DRAFT_LENGTH}
            disabled={!ready} readOnly={posting} value={draft} aria-describedby="rocketchat-compose-help"
            onChange={event => { setDraft(event.target.value); draftId.current = null; setPostError('') }}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey ||
                event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              event.preventDefault()
              if (!event.repeat) void postDraft()
            }} />
          <button type="submit" className="btn-primary rocketchat-post" disabled={!ready || posting || !draft.trim()}>
            <RiSendPlaneLine size={16} aria-hidden="true" />{posting ? '보내는 중…' : replyTo ? '답글 보내기' : '보내기'}
          </button>
        </div>
        <div className="rocketchat-composer-status" id="rocketchat-compose-help">
          {postError ? <span className="rocketchat-error" role="alert">{postError}</span> : 'Enter 전송 · Shift+Enter 줄바꿈'}
        </div>
      </form>)}
    {selecting && <footer className="rocketchat-selection-bar">
      <div className="rocketchat-picker-tools">
        <span className="rocketchat-selection-count" aria-live="polite">{selected.size}개 선택</span>
        <button type="button" className="btn-secondary" disabled={composing}
          onClick={clearSelection}>{selected.size ? '선택 해제' : '선택 종료'}</button>
        {selectedSender && <button type="button" className="rocketchat-select-person btn-secondary" disabled={composing}
          onClick={() => select(pages.flatMap(page => page.filter(item => item.user === selectedSender.user).reverse().map(item => item.id)), true)}>
          {author(selectedSender)}의 글 모두 선택
        </button>}
      </div>
      {limited && <p className="rocketchat-note" role="status">한 번에 메시지 200개까지 선택할 수 있습니다.</p>}
      {error && <p className="rocketchat-error" role="alert">{error}</p>}
      <button type="button" className="modal-btn btn-primary rocketchat-send" disabled={composing || !selected.size}
        onClick={() => void compose()}>{composing ? '내용 만드는 중…' : '에이전트에게 보내기'}</button>
    </footer>}
  </>
}

export function RocketChatPicker({ room, onClose, onCompose }: {
  room: RocketChatRoom
  onClose: () => void
  onCompose: (draft: RocketChatAgentDraft) => void
}) {
  const [theme, setTheme] = useState(() => {
    const saved = localStorage.getItem(CHAT_THEME_KEY)
    return THEME_OPTIONS.find(option => option.value === saved)?.value ?? FOLLOW_APP_CHAT_THEME
  })
  const [menuContainer, setMenuContainer] = useState<HTMLDivElement | null>(null)
  const appearance = theme === FOLLOW_APP_CHAT_THEME ? undefined : chatAppearance(theme, [])

  function selectTheme(next: string) {
    localStorage.setItem(CHAT_THEME_KEY, next)
    setTheme(next)
  }

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content ref={setMenuContainer} className="modal-content rocketchat-picker" aria-describedby={undefined}
          data-chat-theme={theme} style={appearance?.style}>
          <RoomMessages key={room.id} room={room} onCompose={onCompose} menuContainer={menuContainer}
            theme={theme} onTheme={selectTheme} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
