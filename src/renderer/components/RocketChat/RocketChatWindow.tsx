import { useEffect, useState } from 'react'
import { RiChat3Line, RiCloseLine } from 'react-icons/ri'
import { usePopoutTheme } from '../../hooks/usePopoutTheme'
import { toast } from '../../stores/toastStore'
import type { RocketChatAgentDraft, RocketChatRoom, RocketChatWindowTabs } from '../../types'
import { TitleBar } from '../TitleBar/TitleBar'
import { RoomMessages, rocketRoomName, useRocketChatTheme } from './RocketChatPicker'
import { RocketChatAgentSend } from './RocketChatWorkspace'
import './RocketChat.css'

const EMPTY_TABS: RocketChatWindowTabs = { roomIds: [], activeId: null }

function ChatTabPanel({ room, active, onCompose, theme, appearance, selectTheme }: {
  room: RocketChatRoom
  active: boolean
  onCompose: (draft: RocketChatAgentDraft) => void
} & ReturnType<typeof useRocketChatTheme>) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  return <div ref={setContainer} id={`rocketchat-panel-${room.id}`} role="tabpanel"
    aria-labelledby={`rocketchat-tab-${room.id}`} data-active={active} inert={!active}
    className="rocketchat-picker rocketchat-window-room" data-chat-theme={theme} style={appearance?.style}>
    <RoomMessages room={room} active={active} detached onCompose={onCompose}
      menuContainer={container} theme={theme} onTheme={selectTheme} />
  </div>
}

export function RocketChatWindow() {
  usePopoutTheme()
  const chatTheme = useRocketChatTheme()
  const [tabs, setTabs] = useState(EMPTY_TABS)
  const [rooms, setRooms] = useState<RocketChatRoom[]>([])
  const [draft, setDraft] = useState<RocketChatAgentDraft | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const api = window.electronAPI
    let active = true
    let receivedTabs = false
    const offRooms = api.onRocketChatUnread(snapshot => setRooms(snapshot.rooms))
    const offTabs = api.onRocketChatWindowTabs(next => {
      receivedTabs = true
      setTabs(next)
    })
    void api.rocketChatWindowState().then(result => {
      if (!active) return
      if (result.success) {
        if (!receivedTabs) setTabs(result)
      } else {
        setError(result.error)
      }
      setLoaded(true)
    }).catch(() => { if (active) setError('로켓챗 대화 목록을 읽지 못했습니다.') })
    return () => { active = false; offRooms(); offTabs() }
  }, [])

  const openRooms = tabs.roomIds.flatMap(id => rooms.find(room => room.id === id) ?? [])
  const api = window.electronAPI
  const select = (roomId: string) => void api.rocketChatWindowSelect(roomId).catch(() => toast.error('탭을 전환하지 못했습니다'))
  const remove = (roomId: string) => void api.rocketChatWindowRemove(roomId).catch(() => toast.error('탭을 닫지 못했습니다'))

  return <div className="rocketchat-window">
    <TitleBar title="로켓챗 · ezShell" />
    <div className="rocketchat-window-tabs" role="tablist" aria-label="열린 로켓챗 대화"
      onKeyDown={event => {
        const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
        const at = buttons.indexOf(event.target as HTMLButtonElement)
        if (at < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
          : (at + (event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length
        buttons[next]?.focus()
        buttons[next]?.click()
      }}>
      {openRooms.map(room => {
        const name = rocketRoomName(room)
        const active = room.id === tabs.activeId
        return <span key={room.id} className="rocketchat-window-tab" role="presentation" data-active={active}>
          <button type="button" role="tab" id={`rocketchat-tab-${room.id}`} aria-selected={active}
            aria-controls={`rocketchat-panel-${room.id}`} tabIndex={active ? 0 : -1} title={name} onClick={() => select(room.id)}>
            <RiChat3Line size={14} aria-hidden="true" />
            <span className="rocketchat-room-name">{name}</span>
            {room.mentions > 0 && <span className="rocketchat-mentions" aria-label={`멘션 ${room.mentions}`}>@{room.mentions}</span>}
            {room.unread > 0 && <span className="rocketchat-count" aria-label={`안 읽음 ${room.unread}`}>{room.unread}</span>}
            {room.alert && !room.unread && !room.mentions && <span className="rocketchat-room-alert" role="img" aria-label="새 알림" />}
          </button>
          <button type="button" className="rocketchat-window-tab-close" aria-label={`${name} 탭 닫기`} onClick={() => remove(room.id)}>
            <RiCloseLine size={14} aria-hidden="true" />
          </button>
        </span>
      })}
    </div>
    <main className="rocketchat-window-body">
      {openRooms.map(room => <ChatTabPanel key={room.id} room={room} active={room.id === tabs.activeId}
        onCompose={setDraft} {...chatTheme} />)}
      {openRooms.length === 0 && <p className="rocketchat-window-empty" role={error ? 'alert' : undefined}>
        {error || (loaded ? '작업 공간의 로켓챗에서 대화방을 열어 주세요.' : '대화 목록을 불러오는 중…')}
      </p>}
    </main>
    {draft && <RocketChatAgentSend key={draft.id} draft={draft} detached onClose={() => setDraft(null)} />}
  </div>
}
