import { useEffect, useState } from 'react'
import { RiChat3Line, RiExternalLinkLine, RiFileLine } from 'react-icons/ri'
import type { AgentMessageSession, RocketChatAgentDraft, RocketChatRoom, RocketChatUnread } from '../../types'
import { toast } from '../../stores/toastStore'
import { CopiedTextAgentDialog } from '../Toast/CopiedTextAgentDialog'
import { RocketChatPicker } from './RocketChatPicker'
import { RocketChatRoomList } from './RocketChatRoomList'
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

function RocketChatConversations({ rooms, accountKey }: { rooms: RocketChatRoom[]; accountKey?: string }) {
  const [activeId, setActiveId] = useState<string | null>(null)
  const [draft, setDraft] = useState<RocketChatAgentDraft | null>(null)
  const activeRoom = rooms.find(room => room.id === activeId)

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

  return <>
    <RocketChatRoomList rooms={rooms} accountKey={accountKey} activeId={activeRoom?.id ?? null}
      onOpen={roomId => void openRoom(roomId, true)} onDetach={roomId => void openRoom(roomId, false)} />
    {activeRoom && <RocketChatPicker room={activeRoom} onClose={() => setActiveId(null)} onDetach={() => void openRoom(activeRoom.id, false)}
      onDirectRoom={roomId => setActiveId(current => current === activeRoom.id ? roomId : current)}
      onCompose={value => { setActiveId(null); setDraft(value) }} />}
    {draft && <RocketChatAgentSend key={draft.id} draft={draft} onClose={() => setDraft(null)} />}
  </>
}

export function RocketChatWorkspace({ snapshot }: { snapshot: RocketChatUnread }) {
  async function showChatWindow() {
    try {
      const result = await window.electronAPI.rocketChatWindowShow()
      if (!result.success) toast.error('로켓챗 창을 열지 못했습니다', result.error)
    } catch {
      toast.error('로켓챗 창을 열지 못했습니다')
    }
  }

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
        <button type="button" className="workspace-close" aria-label="로켓챗 별도 창 열기" title="로켓챗 별도 창 열기"
          disabled={!snapshot.enabled || snapshot.needsToken} onClick={() => void showChatWindow()}>
          <RiExternalLinkLine size={15} aria-hidden="true" />
        </button>
      </div>
      {snapshot.needsToken ? <p className="workspace-note" role="status">설정에서 토큰을 확인해 주세요.</p>
        : snapshot.roomsLoaded ? <RocketChatConversations key={snapshot.accountKey} accountKey={snapshot.accountKey} rooms={snapshot.rooms} />
        : <p className="workspace-note" role="status">대화 목록을 불러오는 중…</p>}
    </>
  )
}
