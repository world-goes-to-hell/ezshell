import { useEffect, useState } from 'react'
import { RiChat3Line } from 'react-icons/ri'
import type { RocketChatRoom, RocketChatUnread } from '../../types'
import { CopiedTextAgentDialog } from '../Toast/CopiedTextAgentDialog'
import { RocketChatPicker, rocketRoomName } from './RocketChatPicker'
import './RocketChat.css'

const EMPTY: RocketChatUnread = { enabled: false, rooms: [], unread: 0 }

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
  const [activeRoom, setActiveRoom] = useState<RocketChatRoom | null>(null)
  const [draft, setDraft] = useState<string | null>(null)

  return <>
    {rooms.length ? (
      <ul className="rocketchat-rooms">
        {rooms.map(room => (
          <li key={room.id}>
            <button type="button" className="rocketchat-room" onClick={() => setActiveRoom(room)}>
              <span className="rocketchat-room-name" title={rocketRoomName(room)}>{rocketRoomName(room)}</span>
              {room.mentions > 0 && <span className="rocketchat-mentions" aria-label={'멘션 ' + room.mentions}>@{room.mentions}</span>}
              {room.unread > 0 && <span className="rocketchat-count" aria-label={'안 읽음 ' + room.unread}>{room.unread}</span>}
            </button>
          </li>
        ))}
      </ul>
    ) : <p className="workspace-note">안 읽은 대화가 없습니다.</p>}
    {activeRoom && <RocketChatPicker room={activeRoom} onClose={() => setActiveRoom(null)}
      onCompose={text => { setActiveRoom(null); setDraft(text) }} />}
    {draft !== null && <CopiedTextAgentDialog title="로켓챗 내용 보내기" copiedText={draft} onClose={() => setDraft(null)} />}
  </>
}

export function RocketChatWorkspace({ snapshot }: { snapshot: RocketChatUnread }) {
  const rooms = snapshot.rooms.filter(room => room.unread > 0 || room.mentions > 0 || room.alert)
  return (
    <>
      <div className="workspace-browser-header">
        <RiChat3Line size={14} aria-hidden="true" />
        로켓챗
      </div>
      {snapshot.needsToken ? <p className="workspace-note" role="status">설정에서 토큰을 확인해 주세요.</p>
        : <RocketChatConversations rooms={rooms} />}
    </>
  )
}
