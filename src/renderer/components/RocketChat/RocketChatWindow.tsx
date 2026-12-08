import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { RiArrowDownSLine, RiChat3Line, RiCloseLine, RiNotification3Line } from 'react-icons/ri'
import { usePopoutTheme } from '../../hooks/usePopoutTheme'
import { toast } from '../../stores/toastStore'
import type { RocketChatAgentDraft, RocketChatRoom, RocketChatUnread, RocketChatWindowTabs } from '../../types'
import { TitleBar } from '../TitleBar/TitleBar'
import { RoomMessages, rocketRoomName, useRocketChatTheme } from './RocketChatPicker'
import { RocketChatAgentSend } from './RocketChatWorkspace'
import { RocketChatRoomBadges, RocketChatRoomList } from './RocketChatRoomList'
import '../ui/SelectMenu.css'
import './RocketChat.css'

const EMPTY_TABS: RocketChatWindowTabs = { roomIds: [], activeId: null }
const EMPTY_ROOMS: RocketChatRoom[] = []
const TAB_DRAG_TYPE = 'application/x-ezshell-rocketchat-tab'

function dropAfter(event: DragEvent<HTMLElement>) {
  const bounds = event.currentTarget.getBoundingClientRect()
  return event.clientX >= bounds.left + bounds.width / 2
}

function UnopenedRoomAlerts({ rooms, onOpen }: { rooms: RocketChatRoom[]; onOpen: (roomId: string) => void }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const openingFromMenu = useRef(false)
  const single = rooms.length === 1 && !menuOpen
  const unread = rooms.reduce((total, room) => total + room.unread, 0)
  const uncounted = rooms.filter(room => !room.unread).length
  const count = unread.toLocaleString('ko-KR')
  const label = `열지 않은 대화 ${rooms.length}개${unread ? `, 안 읽은 메시지 ${count}개` : ''}${uncounted ? `, 개수 미확인 대화 ${uncounted}개` : ''}`
  const trigger = <button type="button" className="select-menu-trigger is-compact rocketchat-window-unopened"
    aria-label={label} title={label} onClick={single ? () => onOpen(rooms[0].id) : undefined}>
    <RiNotification3Line size={15} aria-hidden="true" />
    {unread ? <span className="rocketchat-count" aria-hidden="true">{count}{uncounted > 0 && '+'}</span>
      : <span className="rocketchat-room-alert" aria-hidden="true" />}
    {!single && <RiArrowDownSLine size={14} aria-hidden="true" />}
  </button>

  if (single) return trigger
  return <DropdownMenu.Root modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
    <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="select-menu-content is-compact rocketchat-window-unopened-menu" align="start"
        aria-label="열지 않은 대화의 새 메시지" sideOffset={4} collisionPadding={8}
        onCloseAutoFocus={event => {
          if (openingFromMenu.current) event.preventDefault()
          openingFromMenu.current = false
        }}>
        {rooms.map(room => {
          const name = rocketRoomName(room)
          const kind = room.parentId ? '토론' : room.type === 'd' ? '채팅방' : '채널'
          return <DropdownMenu.Item key={room.id} className="select-menu-item" textValue={name} onSelect={() => {
            openingFromMenu.current = true
            onOpen(room.id)
          }}>
            <span className="select-menu-item-label" title={name}>{name}</span>
            <small className="select-menu-detail">{kind}</small>
            {room.unread > 0 ? <span className="rocketchat-count" aria-label={`안 읽음 ${room.unread}`}>{room.unread.toLocaleString('ko-KR')}</span>
              : <span className="rocketchat-room-alert" role="img" aria-label="새 알림" />}
          </DropdownMenu.Item>
        })}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>
}

function ChatTabPanel({ room, active, onCompose, theme, themeOptions, selectTheme }: {
  room: RocketChatRoom
  active: boolean
  onCompose: (draft: RocketChatAgentDraft) => void
} & Omit<ReturnType<typeof useRocketChatTheme>, 'appearance'>) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  return <div ref={setContainer} id={`rocketchat-panel-${room.id}`} role="tabpanel"
    aria-labelledby={`rocketchat-tab-${room.id}`} data-active={active} inert={!active}
    className="rocketchat-picker rocketchat-window-room" data-chat-theme={theme}>
    <RoomMessages room={room} active={active} detached onCompose={onCompose}
      menuContainer={container} theme={theme} themeOptions={themeOptions} onTheme={selectTheme} />
  </div>
}

export function RocketChatWindow() {
  usePopoutTheme()
  const { appearance, ...chatTheme } = useRocketChatTheme()
  const [tabs, setTabs] = useState(EMPTY_TABS)
  const [snapshot, setSnapshot] = useState<RocketChatUnread | null>(null)
  const rooms = snapshot?.rooms ?? EMPTY_ROOMS
  const [draft, setDraft] = useState<RocketChatAgentDraft | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const requestedRoom = useRef<string | null>(null)
  const draggedRoom = useRef<string | null>(null)
  const restoreTabFocus = useRef<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{ roomId: string; after: boolean } | null>(null)

  useLayoutEffect(() => {
    if (!appearance) return
    // Dialogs and menus portal to body, while the app theme is maintained on the document root.
    const body = document.body
    const restore: (() => void)[] = []
    for (const [key, value] of Object.entries(appearance.style)) {
      if (typeof value !== 'string' || key === '--glass-float') continue
      const property = key === 'colorScheme' ? 'color-scheme' : key
      const previous = body.style.getPropertyValue(property)
      const priority = body.style.getPropertyPriority(property)
      body.style.setProperty(property, value)
      restore.push(() => body.style.setProperty(property, previous, priority))
    }
    body.dataset.rocketchatPalette = appearance.id
    return () => {
      delete body.dataset.rocketchatPalette
      restore.forEach(restoreProperty => restoreProperty())
    }
  }, [appearance])

  useEffect(() => {
    const api = window.electronAPI
    let active = true
    let receivedTabs = false
    const offRooms = api.onRocketChatUnread(setSnapshot)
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
    const refresh = () => { void api.rocketChatRooms().catch(() => {}) }
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      offRooms()
      offTabs()
      window.removeEventListener('focus', refresh)
    }
  }, [])

  useLayoutEffect(() => {
    const roomId = requestedRoom.current
    if (!roomId || tabs.activeId !== roomId) return
    const tab = document.getElementById(`rocketchat-tab-${roomId}`)
    if (!tab) return
    requestedRoom.current = null
    tab.focus()
  }, [rooms, tabs])

  useLayoutEffect(() => {
    const roomId = restoreTabFocus.current
    if (!roomId) return
    restoreTabFocus.current = null
    document.getElementById(`rocketchat-tab-${roomId}`)?.focus()
  }, [tabs.roomIds])

  const openRooms = tabs.roomIds.flatMap(id => rooms.find(room => room.id === id) ?? [])
  const openIds = new Set(tabs.roomIds)
  const unopenedRooms = loaded ? rooms.filter(room => !openIds.has(room.id) && (room.unread > 0 || room.mentions > 0 || room.alert)) : []
  const api = window.electronAPI
  const canReorder = openRooms.length > 1
  const select = (roomId: string) => void api.rocketChatWindowSelect(roomId).catch(() => toast.error('탭을 전환하지 못했습니다'))
  const remove = (roomId: string) => void api.rocketChatWindowRemove(roomId).catch(() => toast.error('탭을 닫지 못했습니다'))

  function endDrag() {
    draggedRoom.current = null
    setDropTarget(null)
  }

  async function reorder(roomId: string, targetId: string, after: boolean) {
    try {
      const result = await api.rocketChatWindowReorder({ roomId, targetId, after })
      if (result.success) return
      toast.error('탭 순서를 바꾸지 못했습니다', result.error)
    } catch {
      toast.error('탭 순서를 바꾸지 못했습니다')
    }
    if (restoreTabFocus.current === roomId) restoreTabFocus.current = null
  }

  async function openRoom(roomId: string) {
    requestedRoom.current = roomId
    try {
      const result = await api.rocketChatWindowOpen(roomId, true)
      if (result.success && result.opened) return
      if (!result.success) toast.error('대화를 열지 못했습니다', result.error)
      else toast.error('대화를 열지 못했습니다')
    } catch {
      toast.error('대화를 열지 못했습니다')
    }
    if (requestedRoom.current === roomId) requestedRoom.current = null
  }

  return <div className="rocketchat-window" data-chat-theme={chatTheme.theme}>
    <TitleBar title="로켓챗 · ezShell" />
    <aside className="rocketchat-window-sidebar" aria-label="로켓챗 대화 목록">
      <h2 className="rocketchat-window-sidebar-heading"><RiChat3Line size={14} aria-hidden="true" />대화 목록</h2>
      {snapshot?.roomsLoaded ? <RocketChatRoomList key={snapshot.accountKey} rooms={rooms} accountKey={snapshot.accountKey}
        activeId={tabs.activeId} onOpen={roomId => void openRoom(roomId)} />
        : <p className="rocketchat-window-empty" role={error ? 'alert' : 'status'}>
            {error || '대화 목록을 불러오는 중…'}
          </p>}
    </aside>
    <div className="rocketchat-window-tabbar">
      <div className="rocketchat-window-tabs" role="tablist" aria-label="열린 로켓챗 대화"
        onKeyDown={event => {
          const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
          const at = buttons.indexOf(event.target as HTMLButtonElement)
          if (at < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
          if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
            event.preventDefault()
            const after = event.key === 'ArrowRight'
            const target = openRooms[at + (after ? 1 : -1)]
            if (target) {
              restoreTabFocus.current = openRooms[at].id
              void reorder(openRooms[at].id, target.id, after)
            }
            return
          }
          event.preventDefault()
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
            : (at + (event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length
          buttons[next]?.focus()
          buttons[next]?.click()
        }}>
        {openRooms.map(room => {
          const name = rocketRoomName(room)
          const active = room.id === tabs.activeId
          return <span key={room.id} className="rocketchat-window-tab" role="presentation" data-active={active}
            data-drop-edge={dropTarget?.roomId === room.id ? dropTarget.after ? 'after' : 'before' : undefined}
            onDragOver={event => {
              if (!draggedRoom.current || draggedRoom.current === room.id) return
              event.preventDefault()
              event.dataTransfer.dropEffect = 'move'
              const after = dropAfter(event)
              setDropTarget(previous => previous?.roomId === room.id && previous.after === after ? previous : { roomId: room.id, after })
            }}
            onDragLeave={event => {
              if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
              setDropTarget(previous => previous?.roomId === room.id ? null : previous)
            }}
            onDrop={event => {
              const source = draggedRoom.current
              if (!source || source === room.id) return
              event.preventDefault()
              endDrag()
              void reorder(source, room.id, dropAfter(event))
            }}>
            <button type="button" role="tab" id={`rocketchat-tab-${room.id}`} aria-selected={active}
              aria-controls={`rocketchat-panel-${room.id}`} tabIndex={active ? 0 : -1} title={name}
              draggable={canReorder} aria-keyshortcuts={canReorder ? 'Alt+ArrowLeft Alt+ArrowRight' : undefined}
              onDragStart={event => {
                if (!canReorder) return
                draggedRoom.current = room.id
                event.dataTransfer.setData(TAB_DRAG_TYPE, room.id)
                event.dataTransfer.effectAllowed = 'move'
              }} onDragEnd={endDrag} onClick={() => select(room.id)}>
              <RiChat3Line size={14} aria-hidden="true" />
              <span className="rocketchat-room-name">{name}</span>
              <RocketChatRoomBadges {...room} />
            </button>
            <button type="button" className="rocketchat-window-tab-close" aria-label={`${name} 탭 닫기`} onClick={() => remove(room.id)}>
              <RiCloseLine size={14} aria-hidden="true" />
            </button>
          </span>
        })}
      </div>
      {unopenedRooms.length > 0 && <UnopenedRoomAlerts rooms={unopenedRooms} onOpen={roomId => void openRoom(roomId)} />}
    </div>
    <main className="rocketchat-window-body">
      {openRooms.slice().sort((a, b) => a.id.localeCompare(b.id)).map(room => <ChatTabPanel key={room.id} room={room} active={room.id === tabs.activeId}
        onCompose={setDraft} {...chatTheme} />)}
      {loaded && rooms.length > 0 && openRooms.length === 0 && <p className="rocketchat-window-empty">
        왼쪽 목록에서 대화를 선택해 주세요.
      </p>}
    </main>
    {draft && <RocketChatAgentSend key={draft.id} draft={draft} detached onClose={() => setDraft(null)} />}
  </div>
}
