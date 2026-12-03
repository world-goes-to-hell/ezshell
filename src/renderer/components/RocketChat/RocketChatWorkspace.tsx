import { useEffect, useRef, useState } from 'react'
import { RiArrowDownSLine, RiArrowRightSLine, RiArrowUpSLine, RiChat3Line, RiDraggable, RiExternalLinkLine, RiFileLine, RiStarFill, RiStarLine } from 'react-icons/ri'
import type { AgentMessageSession, RocketChatAgentDraft, RocketChatRoom, RocketChatUnread } from '../../types'
import { toast } from '../../stores/toastStore'
import { CopiedTextAgentDialog } from '../Toast/CopiedTextAgentDialog'
import { RocketChatPicker, rocketRoomName } from './RocketChatPicker'
import { RocketChatAvatar } from './RocketChatAvatar'
import './RocketChat.css'

const EMPTY: RocketChatUnread = { enabled: false, rooms: [], unread: 0, roomsLoaded: false }
const MIB = 1024 * 1024
const ROOM_LIST_REFRESH_MS = 5000
const ROOM_LIST_MAX_BACKOFF_MS = 60_000

function fileSize(size: number) {
  if (size < 1024) return `${size} B`
  return size < MIB ? `${Math.round(size / 1024)} KB` : `${(size / MIB).toFixed(1)} MB`
}

export function RocketChatAgentSend({ draft, onClose, detached = false }: {
  draft: RocketChatAgentDraft; onClose: () => void; detached?: boolean
}) {
  const [selected, setSelected] = useState(() => new Set(draft.attachments.map(file => file.id)))
  const [agents, setAgents] = useState<AgentMessageSession[]>([])
  useEffect(() => {
    if (!detached) return
    let active = true
    void window.electronAPI.rocketChatAgentRecipients().then(result => {
      if (active && result.success) setAgents(result.agents)
    }).catch(() => {})
    return () => { active = false }
  }, [detached])
  const files = draft.attachments.filter(file => selected.has(file.id))
  const size = files.reduce((total, file) => total + (file.size ?? 0), 0)
  const overLimit = files.length > 10 || files.some(file => (file.size ?? 0) > 20 * MIB) || size > 50 * MIB

  return <CopiedTextAgentDialog title="로켓챗 내용 보내기" copiedText={draft.text} sendBlocked={overLimit}
    availableAgents={detached ? agents : undefined}
    onClose={() => {
      void window.electronAPI.rocketChatDiscardDraft(draft.id).catch(() => {})
      onClose()
    }}
    deliver={(to, text, folder) => window.electronAPI.rocketChatSendToAgent({
      draftId: draft.id, to, text, folder, attachmentIds: files.map(file => file.id)
    })}
    additionalFields={(draft.attachments.length > 0 || draft.unavailable > 0) && <>
      <legend className="form-label">첨부파일 · {selected.size}개 선택</legend>
      {draft.attachments.length > 0 && <ul className="rocketchat-agent-files">
        {draft.attachments.map(file => <li key={file.id}>
          <label className="rocketchat-agent-file">
            <input type="checkbox" checked={selected.has(file.id)} onChange={event => {
              const checked = event.target.checked
              setSelected(current => {
                const next = new Set(current)
                if (checked) next.add(file.id)
                else next.delete(file.id)
                return next
              })
            }} />
            <RiFileLine aria-hidden="true" />
            <span title={file.name}>{file.name}</span>
            {file.size !== undefined && <small>{fileSize(file.size)}</small>}
          </label>
        </li>)}
      </ul>}
      {overLimit && <p className="copied-text-agent-error" role="alert">최대 10개, 파일당 20 MB, 전체 50 MB까지 보낼 수 있습니다. 파일 선택을 줄여 주세요.</p>}
      {draft.unavailable > 0 && <p role="status">전달할 수 없는 첨부 {draft.unavailable}개는 파일 이름만 본문에 포함됩니다.</p>}
    </>}
  />
}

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

export function useRocketChatUnread() {
  const [snapshot, setSnapshot] = useState<RocketChatUnread>(EMPTY)
  useEffect(() => {
    const off = window.electronAPI.onRocketChatUnread(setSnapshot)
    // The unlock event can arrive before the workspace mounts.
    void window.electronAPI.rocketChatSettingsGet().catch(() => {})
    return off
  }, [])
  return snapshot
}

function RocketChatRoomBadges({ unread, mentions, alert }: Pick<RocketChatRoom, 'unread' | 'mentions' | 'alert'>) {
  return <>
    {mentions > 0 && <span className="rocketchat-mentions" aria-label={'멘션 ' + mentions}>@{mentions}</span>}
    {unread > 0 && <span className="rocketchat-count" aria-label={'안 읽음 ' + unread}>{unread}</span>}
    {alert && !unread && !mentions && <span className="rocketchat-room-alert" aria-label="새 알림" role="img" />}
  </>
}

function RocketChatConversations({ rooms, accountKey }: { rooms: RocketChatRoom[]; accountKey?: string }) {
  const [activeId, setActiveId] = useState<string | null>(null)
  const [draft, setDraft] = useState<RocketChatAgentDraft | null>(null)
  const storageKey = accountKey && 'ezshell.rocketchat.room-preferences.' + accountKey
  const [preferences, setPreferences] = useState(() => readRoomPreferences(storageKey))
  const dragged = useRef<RoomSection | null>(null)
  const [dropTarget, setDropTarget] = useState<RoomSection | null>(null)

  useEffect(() => {
    try { if (storageKey) localStorage.setItem(storageKey, JSON.stringify(preferences)) } catch { /* Keep this window's preferences. */ }
  }, [storageKey, preferences])

  const activeRoom = rooms.find(room => room.id === activeId)
  const favorites = new Set(preferences.favorites)
  const groups: Record<RoomSection, RocketChatRoom[]> = { direct: [], discussion: [], channel: [] }
  for (const room of rooms) groups[room.parentId ? 'discussion' : room.type === 'd' ? 'direct' : 'channel'].push(room)

  async function openRoom(roomId: string, existingOnly: boolean) {
    try {
      const result = await window.electronAPI.rocketChatWindowOpen(roomId, existingOnly)
      if (!result.success) { toast.error('대화를 열지 못했습니다', result.error); return }
      if (result.opened) setActiveId(current => current === roomId ? null : current)
      else if (existingOnly) setActiveId(roomId)
    } catch {
      toast.error('대화를 열지 못했습니다')
    }
  }

  function moveSection(id: RoomSection, to: number) {
    setPreferences(current => {
      if (to < 0 || to >= current.order.length || current.order[to] === id) return current
      const order = current.order.filter(section => section !== id)
      order.splice(to, 0, id)
      return { ...current, order }
    })
  }

  function toggleFavorite(id: string) {
    setPreferences(current => ({
      ...current,
      favorites: current.favorites.includes(id) ? current.favorites.filter(room => room !== id) : [...current.favorites, id]
    }))
  }

  function toggleSection(id: RoomSection) {
    setPreferences(current => ({
      ...current,
      collapsed: current.collapsed.includes(id) ? current.collapsed.filter(section => section !== id) : [...current.collapsed, id]
    }))
  }

  function endDrag() {
    dragged.current = null
    setDropTarget(null)
  }

  return <>
    <div className="rocketchat-rooms">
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
                  <button type="button" className="rocketchat-room" onClick={() => void openRoom(room.id, true)}>
                    <RocketChatAvatar name={name} request={{ roomId: room.id }} />
                    <span className="rocketchat-room-name" title={name}>{name}</span>
                    <RocketChatRoomBadges {...room} />
                  </button>
                  <button type="button" className="rocketchat-list-action" aria-label={name + ' 별도 창에서 열기'}
                    title="별도 창에서 열기" onClick={() => void openRoom(room.id, false)}>
                    <RiExternalLinkLine size={14} aria-hidden="true" />
                  </button>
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
    {activeRoom && <RocketChatPicker room={activeRoom} onClose={() => setActiveId(null)} onDetach={() => void openRoom(activeRoom.id, false)}
      onDirectRoom={roomId => setActiveId(current => current === activeRoom.id ? roomId : current)}
      onCompose={value => { setActiveId(null); setDraft(value) }} />}
    {draft && <RocketChatAgentSend key={draft.id} draft={draft} onClose={() => setDraft(null)} />}
  </>
}

export function RocketChatWorkspace({ snapshot }: { snapshot: RocketChatUnread }) {
  useEffect(() => {
    if (!snapshot.enabled || snapshot.needsToken) return
    let stopped = false
    let refreshing = false
    let timer: number | undefined
    let delay = ROOM_LIST_REFRESH_MS

    async function refresh() {
      if (stopped || refreshing || document.hidden) return
      window.clearTimeout(timer)
      refreshing = true
      const result = await window.electronAPI.rocketChatRooms().catch(() => null)
      refreshing = false
      if (stopped || document.hidden) return
      delay = result?.success ? ROOM_LIST_REFRESH_MS : Math.min(delay * 2, ROOM_LIST_MAX_BACKOFF_MS)
      timer = window.setTimeout(refresh, delay)
    }

    function onVisibilityChange() {
      if (document.hidden) window.clearTimeout(timer)
      else void refresh()
    }

    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisibilityChange)
    void refresh()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [snapshot.enabled, snapshot.needsToken])

  return (
    <>
      <div className="workspace-browser-header">
        <RiChat3Line size={14} aria-hidden="true" />
        로켓챗
      </div>
      {snapshot.needsToken ? <p className="workspace-note" role="status">설정에서 토큰을 확인해 주세요.</p>
        : snapshot.roomsLoaded ? <RocketChatConversations key={snapshot.accountKey} accountKey={snapshot.accountKey} rooms={snapshot.rooms} />
        : <p className="workspace-note" role="status">대화 목록을 불러오는 중…</p>}
    </>
  )
}
