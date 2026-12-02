import { useEffect, useState } from 'react'
import { RiChat3Line, RiFileLine } from 'react-icons/ri'
import type { RocketChatAgentDraft, RocketChatRoom, RocketChatUnread } from '../../types'
import { CopiedTextAgentDialog } from '../Toast/CopiedTextAgentDialog'
import { RocketChatPicker, rocketRoomName } from './RocketChatPicker'
import './RocketChat.css'

const EMPTY: RocketChatUnread = { enabled: false, rooms: [], unread: 0, roomsLoaded: false }
const MIB = 1024 * 1024

function fileSize(size: number) {
  if (size < 1024) return `${size} B`
  return size < MIB ? `${Math.round(size / 1024)} KB` : `${(size / MIB).toFixed(1)} MB`
}

function RocketChatAgentSend({ draft, onClose }: { draft: RocketChatAgentDraft; onClose: () => void }) {
  const [selected, setSelected] = useState(() => new Set(draft.attachments.map(file => file.id)))
  const files = draft.attachments.filter(file => selected.has(file.id))
  const size = files.reduce((total, file) => total + (file.size ?? 0), 0)
  const overLimit = files.length > 10 || files.some(file => (file.size ?? 0) > 20 * MIB) || size > 50 * MIB

  return <CopiedTextAgentDialog title="로켓챗 내용 보내기" copiedText={draft.text} sendBlocked={overLimit}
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
  const [draft, setDraft] = useState<RocketChatAgentDraft | null>(null)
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
      onCompose={value => { setActiveId(null); setDraft(value) }} />}
    {draft && <RocketChatAgentSend key={draft.id} draft={draft} onClose={() => setDraft(null)} />}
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
