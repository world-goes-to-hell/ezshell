import { useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import './PreviewWebLinks.css'

export function PreviewWebLinks({ urls, onOpened }: { urls: string[]; onOpened?: () => void }) {
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  if (!urls.length) return null

  async function open(url: string) {
    setOpening(true)
    setError('')
    try {
      const result = await window.electronAPI.browserReviewOpenLink(url, 'external')
      if (result.success) onOpened?.()
      else setError(result.error)
    } catch {
      setError('기본 브라우저에서 링크를 열 수 없습니다.')
    } finally {
      setOpening(false)
    }
  }

  return <div className="preview-web-links">
    {urls.map(url => <div className="preview-web-link" key={url}>
      <span className="preview-web-address">{url}</span>
      <button type="button" className="modal-btn btn-secondary" disabled={opening} title="기본 브라우저에서 열기"
        onClick={() => void open(url)}>링크 열기</button>
    </div>)}
    {error && <p className="preview-web-error" role="alert">{error}</p>}
  </div>
}

export function PreviewWebLinkDialog({ urls, origin, onClose }: { urls: string[]; origin: HTMLElement; onClose: () => void }) {
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-overlay preview-web-overlay" />
      <Dialog.Content className="modal-content preview-web-dialog" aria-describedby={undefined}
        onCloseAutoFocus={event => { event.preventDefault(); origin.focus({ preventScroll: true }) }}>
        <Dialog.Title className="modal-title">웹 링크</Dialog.Title>
        <PreviewWebLinks urls={urls} onOpened={onClose} />
        <div className="modal-actions">
          <Dialog.Close type="button" className="modal-btn btn-secondary">닫기</Dialog.Close>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
