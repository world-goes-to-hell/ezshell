import { useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import type { RocketChatMessage, RocketChatMessageChange, RocketChatResult } from '../../types'

export function RocketChatMessageChangeDialog({ kind, message, maxLength, onSave, onRestoreFocus, onClose }: {
  kind: RocketChatMessageChange['kind']
  message: RocketChatMessage
  maxLength: number
  onSave: (change: RocketChatMessageChange) => Promise<RocketChatResult>
  onRestoreFocus: () => void
  onClose: () => void
}) {
  const editing = kind === 'edit'
  const action = editing ? '수정' : '삭제'
  const [text, setText] = useState(message.text)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const editInput = useRef<HTMLTextAreaElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const canSave = !editing || (text !== message.text && Boolean(text.trim() || message.attachments.length))

  async function save() {
    if (!canSave || pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const result = await onSave(editing ? { kind: 'edit', text, originalText: message.text } : { kind: 'delete' })
      if (result.success) onClose()
      else setError(result.error)
    } catch {
      setError(`메시지를 ${action}하지 못했습니다.`)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return <Dialog.Root open onOpenChange={open => { if (!open && !pending.current) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-overlay rocketchat-message-change-overlay" />
      <Dialog.Content className="modal-content rocketchat-message-change"
        onOpenAutoFocus={event => {
          event.preventDefault()
          ;(editing ? editInput.current : cancel.current)?.focus()
        }} onCloseAutoFocus={event => { event.preventDefault(); onRestoreFocus() }}>
        <Dialog.Title className="modal-title">메시지 {action}</Dialog.Title>
        <Dialog.Description>{editing ? '보낸 메시지의 내용을 바꿉니다.' : '이 메시지를 대화에서 삭제할까요?'}</Dialog.Description>
        <form onSubmit={event => { event.preventDefault(); void save() }}>
          {editing ? <textarea ref={editInput} aria-label="수정할 메시지" rows={5} maxLength={maxLength} value={text} readOnly={busy}
            onChange={event => setText(event.target.value)} />
            : <p className="rocketchat-message-change-quote">{message.text || message.attachments.map(file => file.title).filter(Boolean).join(', ') || '첨부 메시지'}</p>}
          {error && <p className="rocketchat-error" role="alert">{error}</p>}
          <div className="modal-actions">
            <Dialog.Close ref={cancel} type="button" className="btn-secondary modal-btn" disabled={busy}>취소</Dialog.Close>
            <button type="submit" className={`modal-btn ${editing ? 'btn-primary' : 'btn-danger'}`} disabled={!canSave || busy}>
              {busy ? `${action} 중…` : editing ? '저장' : '삭제'}
            </button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
