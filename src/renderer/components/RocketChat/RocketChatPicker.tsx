import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { RiChat3Line } from 'react-icons/ri'
import type { RocketChatMessage, RocketChatRoom } from '../../types'

const MAX_SELECTION = 200
const MAX_MESSAGES = 500
const formatTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
})

export const rocketRoomName = (room: RocketChatRoom) => room.displayName || room.name || '이름 없는 대화'

function RoomMessages({ room, onCompose, onClose }: { room: RocketChatRoom; onCompose: (text: string) => void; onClose: () => void }) {
  const [messages, setMessages] = useState<RocketChatMessage[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [composing, setComposing] = useState(false)
  const [limited, setLimited] = useState(false)
  const [error, setError] = useState('')
  const visit = useRef(0)
  const last = useRef<string | null>(null)
  const list = useRef<HTMLUListElement>(null)
  const scrollAnchor = useRef<{ height: number; top: number } | undefined>(undefined)
  const visible = messages.filter(message => !message.system)

  useEffect(() => {
    const active = ++visit.current
    window.electronAPI.rocketChatHistory({ roomId: room.id }).then(result => {
      if (active !== visit.current) return
      if (!result.success) setError(result.error)
      else {
        setMessages(result.messages)
        setCursor(result.oldestTs)
      }
    }).catch(() => { if (active === visit.current) setError('대화를 읽지 못했습니다.') })
      .finally(() => { if (active === visit.current) setLoading(false) })
    return () => { visit.current++ }
  }, [room.id])

  useLayoutEffect(() => {
    if (!list.current) return
    const anchor = scrollAnchor.current
    list.current.scrollTop = anchor ? anchor.top + list.current.scrollHeight - anchor.height : list.current.scrollHeight
    scrollAnchor.current = undefined
  }, [messages])

  async function loadOlder() {
    if (!cursor || loading) return
    const active = visit.current
    setLoading(true)
    setError('')
    try {
      const result = await window.electronAPI.rocketChatHistory({ roomId: room.id, before: cursor })
      if (active !== visit.current) return
      if (!result.success) {
        setError(result.error)
        return
      }
      const known = new Set(messages.map(message => message.id))
      const older = result.messages.filter(message => !known.has(message.id))
      if (list.current) scrollAnchor.current = { height: list.current.scrollHeight, top: list.current.scrollTop }
      setMessages([...older, ...messages].slice(-MAX_MESSAGES))
      setCursor(older.length && result.oldestTs && result.oldestTs < cursor ? result.oldestTs : null)
    } catch {
      if (active === visit.current) setError('이전 대화를 읽지 못했습니다.')
    } finally {
      if (active === visit.current) setLoading(false)
    }
  }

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

  function toggle(id: string, shift: boolean) {
    const from = visible.findIndex(message => message.id === last.current)
    const to = visible.findIndex(message => message.id === id)
    const ids = shift && from >= 0 ? visible.slice(Math.min(from, to), Math.max(from, to) + 1).map(message => message.id) : [id]
    last.current = id
    select(ids, !selected.has(id))
  }

  async function compose() {
    if (!selected.size || composing) return
    const active = visit.current
    setComposing(true)
    setError('')
    try {
      const result = await window.electronAPI.rocketChatCompose({ roomId: room.id, messageIds: [...selected] })
      if (active !== visit.current) return
      if (result.success) onCompose(result.text)
      else setError(result.error)
    } catch {
      if (active === visit.current) setError('보낼 내용을 만들지 못했습니다.')
    } finally {
      if (active === visit.current) setComposing(false)
    }
  }

  return <>
    <div className="rocketchat-picker-tools">
      <button type="button" className="btn-secondary" disabled={loading || composing || !cursor || messages.length >= MAX_MESSAGES}
        onClick={() => void loadOlder()}>이전 대화 더 보기</button>
      {loading && <span role="status">대화를 읽는 중…</span>}
    </div>
    <ul className="rocketchat-messages" ref={list} aria-label="메시지">
      {visible.map(message => (
        <li key={message.id}>
          <label className="rocketchat-message">
            <input type="checkbox" checked={selected.has(message.id)} readOnly disabled={composing}
              onClick={event => toggle(message.id, event.shiftKey)} aria-label={(message.name || message.user || '보낸 사람') + ' 메시지'} />
            <span className="rocketchat-message-content">
              <span className="rocketchat-message-meta">
                <strong>{message.name || message.user || '보낸 사람 알 수 없음'}</strong>
                <time dateTime={message.ts}>{formatTime.format(new Date(message.ts))}</time>
                {message.threadId && <span className="rail-count">스레드</span>}
              </span>
              <span className="rocketchat-message-text">{message.text}</span>
              {message.attachments.map(({ title }, index) => <span className="rocketchat-attachment" key={index}>
                {'[첨부' + (title ? ': ' + title : '') + ']'}
              </span>)}
            </span>
          </label>
          {message.user && <button type="button" className="rocketchat-select-person btn-secondary" disabled={composing}
            onClick={() => select(visible.filter(item => item.user === message.user).map(item => item.id).reverse(), true)}>
            이 사람 메시지 모두 선택
          </button>}
        </li>
      ))}
    </ul>
    {!loading && visible.length === 0 && !error && <p className="rocketchat-note">보낼 수 있는 메시지가 없습니다.</p>}
    {messages.length >= MAX_MESSAGES && <p className="rocketchat-note">최근 500개 메시지를 표시합니다.</p>}
    {limited && <p className="rocketchat-note" role="status">한 번에 메시지 200개까지 선택할 수 있습니다.</p>}
    {error && <p className="rocketchat-error" role="alert">{error}</p>}
    <div className="modal-actions">
      <span className="rocketchat-selection-count" aria-live="polite">{selected.size}개 선택</span>
      <button type="button" className="modal-btn btn-secondary" onClick={onClose}>취소</button>
      <button type="button" className="modal-btn btn-primary" disabled={composing || !selected.size}
        onClick={() => void compose()}>{composing ? '내용 만드는 중…' : '에이전트에게 보내기'}</button>
    </div>
  </>
}

export function RocketChatPicker({ room, onClose, onCompose }: {
  room: RocketChatRoom
  onClose: () => void
  onCompose: (text: string) => void
}) {
  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="modal-content rocketchat-picker" aria-describedby={undefined}>
          <Dialog.Title className="modal-title"><RiChat3Line size={18} aria-hidden="true" />
            {rocketRoomName(room)}
          </Dialog.Title>
          <RoomMessages key={room.id} room={room} onCompose={onCompose} onClose={onClose} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
