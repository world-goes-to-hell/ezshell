import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { RiCloseLine, RiDownload2Line, RiFileLine, RiImageLine, RiZoomInLine, RiZoomOutLine } from 'react-icons/ri'
import { formatBytes } from '../../lib/mcpLabels'
import { toast } from '../../stores/toastStore'
import type { RocketChatAttachment as Attachment, RocketChatAttachmentRequest } from '../../types'

export interface AttachmentPreview {
  name: string
  request: RocketChatAttachmentRequest
  kind: 'image' | 'text' | 'pdf'
}

function DownloadAttachment({ name, request }: Pick<AttachmentPreview, 'name' | 'request'>) {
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
  const previewKind = file.previewKind
  if (!request) return <span className="rocketchat-attachment">
    <Icon size={14} aria-hidden="true" />
    {'[첨부' + (file.title ? ': ' + file.title : '') + ']'}
  </span>
  return <span className="rocketchat-attachment rocketchat-attachment-card">
    {image ? <button type="button" className="rocketchat-attachment-view" aria-label={name + ' 이미지 보기'}
      title="이미지 보기" onClick={() => onPreview?.({ name, request, kind: 'image' })}>
      <Icon size={16} aria-hidden="true" /><span>{name}</span>
    </button> : <span className="rocketchat-attachment-name">
      <Icon size={16} aria-hidden="true" /><span>{name}</span>
    </span>}
    {file.size !== undefined && <small>{formatBytes(file.size)}</small>}
    {previewKind && <button type="button" className="rocketchat-attachment-view" aria-label={name + ' 미리보기'}
      onClick={() => onPreview?.({ name, request, kind: previewKind })}>미리보기</button>}
    <DownloadAttachment name={name} request={request} />
  </span>
}

function PreviewImage({ url, name, onError }: { url: string; name: string; onError: () => void }) {
  const [zoom, setZoom] = useState(100)
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null)
  const ratio = dimensions ? dimensions.width / dimensions.height : 1
  // The default size respects both viewport axes. Scale that size so the overflow remains scrollable.
  const width = dimensions && `calc(min(${dimensions.width}px, 100cqw, ${65 * ratio}vh, ${640 * ratio}px) * ${zoom / 100})`
  return <div className="rocketchat-image-body">
    <div className="rocketchat-image-zoom" role="group" aria-label="이미지 배율">
      <button type="button" aria-label="이미지 축소" title="이미지 축소" disabled={!dimensions || zoom <= 100}
        onClick={() => setZoom(value => Math.max(100, value - 25))}><RiZoomOutLine size={16} aria-hidden="true" /></button>
      <button type="button" className="rocketchat-image-zoom-value" aria-label={`화면에 맞추기 (${zoom}%)`} title="화면에 맞추기"
        disabled={zoom === 100} onClick={() => setZoom(100)}>{zoom}%</button>
      <button type="button" aria-label="이미지 확대" title="이미지 확대" disabled={!dimensions || zoom >= 400}
        onClick={() => setZoom(value => Math.min(400, value + 25))}><RiZoomInLine size={16} aria-hidden="true" /></button>
    </div>
    <div className="rocketchat-image-stage" tabIndex={0} aria-label="이미지 보기">
      <img src={url} alt={name} style={{ width: width || undefined }} onError={onError} onLoad={({ currentTarget }) => {
        setDimensions({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })
      }} />
    </div>
  </div>
}

export function RocketChatAttachmentPreview({ preview, onClose }: { preview: AttachmentPreview; onClose: () => void }) {
  const [content, setContent] = useState<{ url: string; pdf: boolean } | { text: string } | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    let objectUrl = ''
    void window.electronAPI.rocketChatAttachmentPreview(preview.request).then(result => {
      if (!active) return
      if (!result.success) { setError(result.error); return }
      if ('text' in result) setContent({ text: result.text })
      else {
        objectUrl = URL.createObjectURL(new Blob([result.data], { type: result.type }))
        setContent({ url: objectUrl, pdf: result.type === 'application/pdf' })
      }
    }).catch(() => { if (active) setError('첨부파일을 불러오지 못했습니다.') })
    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [preview])

  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-overlay rocketchat-attachment-overlay" />
      <Dialog.Content className="modal-content rocketchat-attachment-preview" data-kind={preview.kind} aria-describedby={undefined}>
        <header>
          <Dialog.Title className="modal-title">{preview.name}</Dialog.Title>
          <DownloadAttachment {...preview} />
          <Dialog.Close className="rocketchat-attachment-close" aria-label={preview.kind === 'image' ? '이미지 보기 닫기' : '미리보기 닫기'}>
            <RiCloseLine size={20} aria-hidden="true" />
          </Dialog.Close>
        </header>
        {error ? <p className="rocketchat-error" role="alert">{error}</p>
          : !content ? <p role="status">첨부파일을 불러오는 중…</p>
          : 'text' in content ? <pre tabIndex={0}>{content.text || '빈 파일입니다.'}</pre>
          : content.pdf ? <iframe src={content.url} title={preview.name} referrerPolicy="no-referrer" />
          : <PreviewImage url={content.url} name={preview.name}
            onError={() => setError('이미지를 표시할 수 없습니다. 다운로드해서 확인해 주세요.')} />}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
