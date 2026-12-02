import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { RiCloseLine, RiDownload2Line, RiFileLine, RiImageLine } from 'react-icons/ri'
import { formatBytes } from '../../lib/mcpLabels'
import { toast } from '../../stores/toastStore'
import type { RocketChatAttachment as Attachment, RocketChatAttachmentRequest } from '../../types'

export interface AttachmentPreview {
  name: string
  request: RocketChatAttachmentRequest
}

function DownloadAttachment({ name, request }: AttachmentPreview) {
  const [busy, setBusy] = useState(false)
  async function download() {
    setBusy(true)
    try {
      const result = await window.electronAPI.rocketChatAttachmentDownload(request)
      if (!result.success) toast.error('다운로드 실패', result.error)
      else if (!result.cancelled) toast.success('첨부파일을 저장했습니다', name)
    } catch {
      toast.error('다운로드 실패', '첨부파일을 다시 선택해 주세요.')
    } finally {
      setBusy(false)
    }
  }
  return <button type="button" className="rocketchat-attachment-download" disabled={busy} onClick={() => void download()}
    aria-label={name + ' 다운로드'} title={busy ? '저장 중' : '다운로드'}>
    <RiDownload2Line size={16} aria-hidden="true" />
    {busy ? '저장 중…' : '다운로드'}
  </button>
}

export function RocketChatAttachment({ file, request, onPreview }: {
  file: Attachment
  request?: RocketChatAttachmentRequest
  onPreview?: (preview: AttachmentPreview) => void
}) {
  const image = file.kind === 'image'
  const Icon = image ? RiImageLine : RiFileLine
  const name = file.title || '첨부파일'
  if (!request) return <span className="rocketchat-attachment">
    <Icon size={14} aria-hidden="true" />
    {'[첨부' + (file.title ? ': ' + file.title : '') + ']'}
  </span>
  return <span className="rocketchat-attachment rocketchat-attachment-card">
    {image ? <button type="button" className="rocketchat-attachment-view" aria-label={name + ' 이미지 보기'}
      title="이미지 보기" onClick={() => onPreview?.({ name, request })}>
      <Icon size={16} aria-hidden="true" /><span>{name}</span>
    </button> : <span className="rocketchat-attachment-name">
      <Icon size={16} aria-hidden="true" /><span>{name}</span>
    </span>}
    {file.size !== undefined && <small>{formatBytes(file.size)}</small>}
    <DownloadAttachment name={name} request={request} />
  </span>
}

export function RocketChatImagePreview({ preview, onClose }: { preview: AttachmentPreview; onClose: () => void }) {
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    let objectUrl = ''
    void window.electronAPI.rocketChatAttachmentPreview(preview.request).then(result => {
      if (!active) return
      if (!result.success) { setError(result.error); return }
      objectUrl = URL.createObjectURL(new Blob([result.data], { type: result.type }))
      setUrl(objectUrl)
    }).catch(() => { if (active) setError('이미지를 불러오지 못했습니다.') })
    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [preview])

  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-overlay rocketchat-image-overlay" />
      <Dialog.Content className="modal-content rocketchat-image-preview" aria-describedby={undefined}>
        <header>
          <Dialog.Title className="modal-title">{preview.name}</Dialog.Title>
          <DownloadAttachment {...preview} />
          <Dialog.Close className="rocketchat-image-close" aria-label="이미지 보기 닫기">
            <RiCloseLine size={20} aria-hidden="true" />
          </Dialog.Close>
        </header>
        {error ? <p className="rocketchat-error" role="alert">{error}</p>
          : url ? <img alt={preview.name} src={url} onError={() => setError('이미지를 표시할 수 없습니다. 다운로드해서 확인해 주세요.')} />
          : <p role="status">이미지를 불러오는 중…</p>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
