import { useEffect, useState } from 'react'
import { RiChat3Line } from 'react-icons/ri'
import type { RocketChatRoom, RocketChatUnread } from '../../types'
import { CopiedTextAgentDialog } from '../Toast/CopiedTextAgentDialog'
import { RocketChatPicker, rocketRoomName } from './RocketChatPicker'
import './RocketChat.css'

const EMPTY: RocketChatUnread = { enabled: false, rooms: [], unread: 0, roomsLoaded: false }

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

function RocketChatConversations({ rooms }: { rooms: RocketChatRoom[] }) {
  const [activeId, setActiveId] = useState<string | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const activeRoom = rooms.find(room => room.id === activeId)
  const groups = { '채팅방': [] as RocketChatRoom[], '토론': [] as RocketChatRoom[], '채널': [] as RocketChatRoom[] }
  for (const room of rooms) groups[room.parentId ? '토론' : room.type === 'd' ? '채팅방' : '채널'].push(room)

  return <>
    {rooms.length ? (
      <div className="rocketchat-rooms">
        {Object.entries(groups).filter(([, entries]) => entries.length).map(([label, entries]) => (
          <section key={label} aria-label={label}>
            <h3 className="rocketchat-room-group">{label} <span>{entries.length}</span></h3>
            <ul>
              {entries.map(room => (
                <li key={room.id}>
                  <button type="button" className="rocketchat-room" onClick={() => setActiveId(room.id)}>
                    <span className="rocketchat-room-name" title={rocketRoomName(room)}>{rocketRoomName(room)}</span>
                    {room.mentions > 0 && <span className="rocketchat-mentions" aria-label={'멘션 ' + room.mentions}>@{room.mentions}</span>}
                    {room.unread > 0 && <span className="rocketchat-count" aria-label={'안 읽음 ' + room.unread}>{room.unread}</span>}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    ) : <p className="workspace-note">표시할 대화가 없습니다.</p>}
    {activeRoom && <RocketChatPicker room={activeRoom} onClose={() => setActiveId(null)}
      onCompose={text => { setActiveId(null); setDraft(text) }} />}
    {draft !== null && <CopiedTextAgentDialog title="로켓챗 내용 보내기" copiedText={draft} onClose={() => setDraft(null)} />}
  </>
}

export function RocketChatWorkspace({ snapshot }: { snapshot: RocketChatUnread }) {
  return (
    <>
      <div className="workspace-browser-header">
        <RiChat3Line size={14} aria-hidden="true" />
        로켓챗
      </div>
      {snapshot.needsToken ? <p className="workspace-note" role="status">설정에서 토큰을 확인해 주세요.</p>
        : snapshot.roomsLoaded ? <RocketChatConversations rooms={snapshot.rooms} />
        : <p className="workspace-note" role="status">대화 목록을 불러오는 중…</p>}
    </>
  )
}
