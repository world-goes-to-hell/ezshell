import { useEffect, useRef, useState } from 'react'
import { RiArrowDownSLine, RiArrowRightSLine, RiArrowUpSLine, RiDraggable, RiExternalLinkLine, RiStarFill, RiStarLine } from 'react-icons/ri'
import type { RocketChatRoom } from '../../types'
import { RocketChatAvatar } from './RocketChatAvatar'
import { rocketRoomName } from './RocketChatPicker'

const SECTION_LABELS = { direct: '채팅방', discussion: '토론', channel: '채널' } as const
type RoomSection = keyof typeof SECTION_LABELS
const SECTION_ORDER: RoomSection[] = ['direct', 'discussion', 'channel']
type RoomPreferences = { order: RoomSection[]; collapsed: RoomSection[]; favorites: string[] }

function readRoomSections(value: unknown): RoomSection[] {
  return Array.isArray(value) ? value.filter((id): id is RoomSection =>
    SECTION_ORDER.some(section => section === id)) : []
}

function readRoomPreferences(storageKey?: string): RoomPreferences {
  try {
    if (storageKey) {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
      const favorites = Array.isArray(saved?.favorites) ? saved.favorites.filter((id: unknown): id is string =>
        typeof id === 'string' && id.length > 0) : []
      return {
        order: [...new Set([...readRoomSections(saved?.order), ...SECTION_ORDER])],
        collapsed: [...new Set(readRoomSections(saved?.collapsed))],
        favorites: [...new Set<string>(favorites)]
      }
    }
  } catch { /* Use the defaults if storage is unavailable. */ }
  return { order: SECTION_ORDER, collapsed: [], favorites: [] }
}

export function RocketChatRoomBadges({ unread, mentions, alert }: Pick<RocketChatRoom, 'unread' | 'mentions' | 'alert'>) {
  return <>
    {mentions > 0 && <span className="rocketchat-mentions" aria-label={'멘션 ' + mentions}>@{mentions}</span>}
    {unread > 0 && <span className="rocketchat-count" aria-label={'안 읽음 ' + unread}>{unread}</span>}
    {alert && !unread && !mentions && <span className="rocketchat-room-alert" aria-label="새 알림" role="img" />}
  </>
}

export function RocketChatRoomList({ rooms, accountKey, activeId, onOpen, onDetach }: {
  rooms: RocketChatRoom[]
  accountKey?: string
  activeId: string | null
  onOpen: (roomId: string) => void
  onDetach?: (roomId: string) => void
}) {
  const storageKey = accountKey && 'ezshell.rocketchat.room-preferences.' + accountKey
  const [preferences, setPreferences] = useState(() => readRoomPreferences(storageKey))
  const dragged = useRef<RoomSection | null>(null)
  const [dropTarget, setDropTarget] = useState<RoomSection | null>(null)

  useEffect(() => {
    if (!storageKey) return
    const sync = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) setPreferences(readRoomPreferences(storageKey))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [storageKey])

  function savePreferences(next: RoomPreferences) {
    setPreferences(next)
    try {
      if (storageKey) localStorage.setItem(storageKey, JSON.stringify(next))
    } catch { /* Keep the preferences in this window if storage is unavailable. */ }
  }

  const favorites = new Set(preferences.favorites)
  const groups: Record<RoomSection, RocketChatRoom[]> = { direct: [], discussion: [], channel: [] }
  for (const room of rooms) groups[room.parentId ? 'discussion' : room.type === 'd' ? 'direct' : 'channel'].push(room)

  function moveSection(id: RoomSection, to: number) {
    if (to < 0 || to >= preferences.order.length || preferences.order[to] === id) return
    const order = preferences.order.filter(section => section !== id)
    order.splice(to, 0, id)
    savePreferences({ ...preferences, order })
  }

  function toggleFavorite(id: string) {
    savePreferences({
      ...preferences,
      favorites: preferences.favorites.includes(id) ? preferences.favorites.filter(room => room !== id) : [...preferences.favorites, id]
    })
  }

  function toggleSection(id: RoomSection) {
    savePreferences({
      ...preferences,
      collapsed: preferences.collapsed.includes(id) ? preferences.collapsed.filter(section => section !== id) : [...preferences.collapsed, id]
    })
  }

  function endDrag() {
    dragged.current = null
    setDropTarget(null)
  }

  return <div className="rocketchat-rooms">
    {preferences.order.map((id, index) => {
      const label = SECTION_LABELS[id]
      const entries = groups[id]
      const collapsed = preferences.collapsed.includes(id)
      const badges = collapsed ? entries.reduce((total, room) => {
        total.unread += room.unread
        total.mentions += room.mentions
        total.alert ||= room.alert
        return total
      }, { unread: 0, mentions: 0, alert: false }) : null
      const listId = 'rocketchat-room-list-' + id
      const Chevron = collapsed ? RiArrowRightSLine : RiArrowDownSLine
      const sourceIndex = dragged.current === null ? -1 : preferences.order.indexOf(dragged.current)
      const dropEdge = dropTarget === id && sourceIndex !== -1 && sourceIndex !== index
        ? sourceIndex < index ? 'bottom' : 'top' : undefined
      return (
        <section key={id} aria-label={label}>
          <div className="rocketchat-room-group" data-drop-edge={dropEdge}
            onDragOver={event => {
              if (!dragged.current || dragged.current === id) return
              event.preventDefault()
              event.dataTransfer.dropEffect = 'move'
              setDropTarget(id)
            }}
            onDragLeave={event => {
              const next = event.relatedTarget
              if (!(next instanceof Node && event.currentTarget.contains(next))) setDropTarget(null)
            }}
            onDrop={event => {
              if (!dragged.current) return
              event.preventDefault()
              moveSection(dragged.current, index)
              endDrag()
            }}>
            <span className="rocketchat-room-group-grip" draggable title="끌어서 섹션 순서 변경" aria-hidden="true"
              onDragStart={event => {
                dragged.current = id
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('application/x-ezshell-rocketchat-section', id)
              }}
              onDragEnd={endDrag}>
              <RiDraggable size={14} />
            </span>
            <h3 className="rocketchat-room-group-heading">
              <button type="button" className="rocketchat-room-group-title" aria-expanded={!collapsed} aria-controls={listId}
                title={label + (collapsed ? ' 펼치기' : ' 접기')} onClick={() => toggleSection(id)}>
                <Chevron size={14} aria-hidden="true" />
                {label} <span className="rocketchat-section-count">{entries.length}</span>
                {badges && <RocketChatRoomBadges {...badges} />}
              </button>
            </h3>
            <button type="button" className="rocketchat-list-action" aria-label={label + ' 위로 이동'} title="위로 이동"
              disabled={index === 0} onClick={() => moveSection(id, index - 1)}>
              <RiArrowUpSLine size={15} aria-hidden="true" />
            </button>
            <button type="button" className="rocketchat-list-action" aria-label={label + ' 아래로 이동'} title="아래로 이동"
              disabled={index === preferences.order.length - 1} onClick={() => moveSection(id, index + 1)}>
              <RiArrowDownSLine size={15} aria-hidden="true" />
            </button>
          </div>
          <ul id={listId} hidden={collapsed}>
            {!collapsed && entries.sort((a, b) => Number(favorites.has(b.id)) - Number(favorites.has(a.id))).map(room => {
              const name = rocketRoomName(room)
              const favorite = favorites.has(room.id)
              const Star = favorite ? RiStarFill : RiStarLine
              return <li key={room.id} className="rocketchat-room-row">
                <button type="button" className="rocketchat-room" aria-current={room.id === activeId || undefined} onClick={() => onOpen(room.id)}>
                  <RocketChatAvatar name={name} request={{ roomId: room.id }} />
                  <span className="rocketchat-room-name" title={name}>{name}</span>
                  <RocketChatRoomBadges {...room} />
                </button>
                {onDetach && <button type="button" className="rocketchat-list-action" aria-label={name + ' 별도 창에서 열기'}
                  title="별도 창에서 열기" onClick={() => onDetach(room.id)}>
                  <RiExternalLinkLine size={14} aria-hidden="true" />
                </button>}
                <button type="button" className="rocketchat-list-action" aria-pressed={favorite} aria-label={name + ' 즐겨찾기'}
                  title={favorite ? '즐겨찾기 해제' : '즐겨찾기 추가'} onClick={() => toggleFavorite(room.id)}>
                  <Star size={14} aria-hidden="true" />
                </button>
              </li>
            })}
          </ul>
        </section>
      )
    })}
    {rooms.length === 0 && <p className="workspace-note">표시할 대화가 없습니다.</p>}
  </div>
}
