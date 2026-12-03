import { useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import type { RocketChatAvatarRequest, RocketChatResult } from '../../types'
import { RocketChatAvatar } from './RocketChatAvatar'

export function RocketChatProfileDialog({ name, username, avatarRequest, trigger, onOpenDirect, onClose }: {
  name: string
  username: string
  avatarRequest: RocketChatAvatarRequest
  trigger: HTMLButtonElement
  onOpenDirect: () => Promise<RocketChatResult>
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)

  async function openDirect() {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const result = await onOpenDirect()
      if (result.success) onClose()
      else setError(result.error)
    } catch {
      setError('1:1 채팅을 열지 못했습니다.')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return <Dialog.Root open onOpenChange={open => { if (!open && !pending.current) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-overlay rocketchat-message-change-overlay" />
      <Dialog.Content className="modal-content rocketchat-message-change rocketchat-profile"
        onEscapeKeyDown={event => event.stopPropagation()}
        onCloseAutoFocus={event => {
          event.preventDefault()
          if (trigger.isConnected && !trigger.closest('[inert]')) trigger.focus({ preventScroll: true })
        }}>
        <Dialog.Title className="modal-title rocketchat-profile-title">
          <RocketChatAvatar className="rocketchat-profile-picture" name={name} request={avatarRequest} />
          <span className="rocketchat-profile-name">{name}</span>
        </Dialog.Title>
        <Dialog.Description>@{username}</Dialog.Description>
        {error && <p className="rocketchat-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <Dialog.Close type="button" className="btn-secondary modal-btn" disabled={busy}>닫기</Dialog.Close>
          <button type="button" className="btn-primary modal-btn" disabled={busy} onClick={() => void openDirect()}>
            {busy ? '채팅 여는 중…' : '1:1 채팅 시작'}
          </button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
