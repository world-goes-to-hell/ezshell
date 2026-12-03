import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { RiCloseLine, RiDownload2Line, RiFileLine, RiImageLine, RiZoomInLine, RiZoomOutLine } from 'react-icons/ri'
import { formatBytes } from '../../lib/mcpLabels'
import { toast } from '../../stores/toastStore'
import type { RocketChatAttachment as Attachment, RocketChatAttachmentRequest } from '../../types'
import type { OfficePreviewData } from '../../types'
import { OfficePreview } from '../DocumentPreview/OfficePreview'
import { CsvPreview } from '../RemoteFile/CsvPreview'
import { MarkdownPreview } from '../RemoteFile/MarkdownPreview'
import { isCsvFile } from '../../lib/csvPreview'
import { isMarkdownFile } from '../../lib/markdownRender'
import { createWheelStepper, type ZoomDirection } from '../../lib/appZoom'

const MIN_IMAGE_ZOOM = 100
const MAX_IMAGE_ZOOM = 400
const IMAGE_ZOOM_STEP = 25

const canPanImage = (viewport: HTMLDivElement) => viewport.scrollWidth > viewport.clientWidth || viewport.scrollHeight > viewport.clientHeight

export interface AttachmentPreview {
  name: string
  request: RocketChatAttachmentRequest
  kind: 'image' | 'text' | 'pdf' | 'office'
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
    <span>{busy ? '저장 중…' : '다운로드'}</span>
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
  const previewKind = image ? 'image' : file.previewKind
  const previewLabel = image ? '이미지 보기' : '미리보기'
  if (!request) return <span className="rocketchat-attachment">
    <Icon size={14} aria-hidden="true" />
    {'[첨부' + (file.title ? ': ' + file.title : '') + ']'}
  </span>
  return <span className="rocketchat-attachment rocketchat-attachment-card">
    {previewKind && onPreview ? <button type="button" className="rocketchat-attachment-view" aria-label={`${name} ${previewLabel}`}
      title={previewLabel} onClick={() => onPreview({ name, request, kind: previewKind })}>
      <Icon size={16} aria-hidden="true" /><span>{name}</span>
    </button> : <span className="rocketchat-attachment-name">
      <Icon size={16} aria-hidden="true" /><span>{name}</span>
    </span>}
    {file.size !== undefined && <small>{formatBytes(file.size)}</small>}
    <DownloadAttachment name={name} request={request} />
  </span>
}

function AttachmentText({ name, text }: { name: string; text: string }) {
  const [original, setOriginal] = useState(false)
  const csv = isCsvFile(name)
  if (!csv && !isMarkdownFile(name)) return <pre tabIndex={0}>{text || '빈 파일입니다.'}</pre>
  return <div className="rocketchat-attachment-formatted">
    <button type="button" className="remote-view-option" onClick={() => setOriginal(value => !value)}>
      {original ? (csv ? '표 보기' : '마크다운 보기') : '원문 보기'}
    </button>
    {original ? <pre tabIndex={0}>{text || '빈 파일입니다.'}</pre>
      : csv ? <CsvPreview text={text} name={name} /> : <MarkdownPreview text={text} />}
  </div>
}

export function RocketChatAttachmentPreview({ preview, onClose }: { preview: AttachmentPreview; onClose: () => void }) {
  const [content, setContent] = useState<{ url: string; pdf: boolean } | { text: string; previewName?: string } | { document: OfficePreviewData } | null>(null)
  const [error, setError] = useState('')
  const [zoom, setZoom] = useState(MIN_IMAGE_ZOOM)
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null)
  const [pannable, setPannable] = useState(false)
  const [panning, setPanning] = useState(false)
  const stage = useRef<HTMLDivElement>(null)
  const bitmap = useRef<HTMLImageElement>(null)
  const pan = useRef<{ pointerId: number; x: number; y: number; left: number; top: number } | null>(null)
  const changeZoom = useCallback((direction: ZoomDirection) => {
    setZoom(value => Math.min(MAX_IMAGE_ZOOM, Math.max(MIN_IMAGE_ZOOM, value + IMAGE_ZOOM_STEP * direction)))
  }, [])
  const image = !error && content && 'url' in content && !content.pdf ? content : null
  const canZoom = Boolean(image && dimensions)
  const ratio = dimensions ? dimensions.width / dimensions.height : 1
  // Fit both axes at 100% and keep the scaled bitmap in the scrollable viewport.
  const imageWidth = dimensions && `calc(min(${dimensions.width}px, 100cqw, ${65 * ratio}vh, ${640 * ratio}px) * ${zoom / 100})`

  useEffect(() => {
    const viewport = stage.current
    const picture = bitmap.current
    if (!image || !viewport || !picture) return
    const measure = () => setPannable(canPanImage(viewport))
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    observer.observe(picture)
    measure()
    return () => observer.disconnect()
  }, [image])

  function startPan(event: PointerEvent<HTMLImageElement>) {
    const viewport = stage.current
    if (!viewport || event.button !== 0 || !event.isPrimary || event.pointerType !== 'mouse' || !canPanImage(viewport)) return
    event.preventDefault()
    viewport.focus({ preventScroll: true })
    viewport.setPointerCapture(event.pointerId)
    pan.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop }
    setPanning(true)
  }

  function movePan(event: PointerEvent<HTMLDivElement>) {
    const start = pan.current
    if (!start || start.pointerId !== event.pointerId) return
    event.currentTarget.scrollLeft = start.left + start.x - event.clientX
    event.currentTarget.scrollTop = start.top + start.y - event.clientY
  }

  function finishPan(event: PointerEvent<HTMLDivElement>) {
    if (pan.current?.pointerId !== event.pointerId) return
    pan.current = null
    setPanning(false)
  }

  useEffect(() => {
    const viewport = stage.current
    if (!viewport) return
    const step = createWheelStepper()
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return
      event.preventDefault()
      event.stopPropagation()
      const direction = step(event.deltaY)
      if (canZoom && direction) changeZoom(direction)
    }
    viewport.addEventListener('wheel', onWheel, { passive: false })
    return () => viewport.removeEventListener('wheel', onWheel)
  }, [image, canZoom, changeZoom])

  useEffect(() => {
    let active = true
    let objectUrl = ''
    void window.electronAPI.rocketChatAttachmentPreview(preview.request).then(result => {
      if (!active) return
      if (!result.success) { setError(result.error); return }
      if ('document' in result) setContent({ document: result.document })
      else if ('text' in result) setContent({ text: result.text, previewName: result.previewName })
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
          <Dialog.Title className="modal-title" title={preview.name}>{preview.name}</Dialog.Title>
          {preview.kind === 'image' && !error && <div className="rocketchat-image-zoom" role="group" aria-label="이미지 배율">
            <button type="button" aria-label="이미지 축소" title="이미지 축소 (Ctrl+휠 아래)" disabled={!canZoom || zoom <= MIN_IMAGE_ZOOM}
              onClick={() => changeZoom(-1)}><RiZoomOutLine size={16} aria-hidden="true" /></button>
            <button type="button" className="rocketchat-image-zoom-value" aria-label={`화면에 맞추기 (${zoom}%)`} title="화면에 맞추기"
              disabled={zoom === MIN_IMAGE_ZOOM} onClick={() => setZoom(MIN_IMAGE_ZOOM)}>{zoom}%</button>
            <button type="button" aria-label="이미지 확대" title="이미지 확대 (Ctrl+휠 위)" disabled={!canZoom || zoom >= MAX_IMAGE_ZOOM}
              onClick={() => changeZoom(1)}><RiZoomInLine size={16} aria-hidden="true" /></button>
          </div>}
          <DownloadAttachment {...preview} />
          <Dialog.Close className="rocketchat-attachment-close" aria-label={preview.kind === 'image' ? '이미지 보기 닫기' : '미리보기 닫기'}>
            <RiCloseLine size={20} aria-hidden="true" />
          </Dialog.Close>
        </header>
        {error ? <p className="rocketchat-error" role="alert">{error}</p>
          : !content ? <p role="status">첨부파일을 불러오는 중…</p>
          : 'document' in content ? <OfficePreview document={content.document} />
          : 'text' in content ? <AttachmentText name={content.previewName ?? preview.name} text={content.text} />
          : content.pdf ? <iframe src={content.url} title={preview.name} referrerPolicy="no-referrer" />
          : <div ref={stage} className="rocketchat-image-stage" data-local-wheel-zoom tabIndex={0} aria-label="이미지 보기"
            aria-description="Ctrl 키와 휠로 확대하거나 축소합니다. 확대된 이미지를 마우스로 끌어 이동합니다."
            data-pannable={pannable || undefined} data-panning={panning || undefined}
            onPointerMove={movePan} onPointerUp={finishPan} onPointerCancel={finishPan} onLostPointerCapture={finishPan}>
            <img ref={bitmap} src={content.url} alt={preview.name} style={{ width: imageWidth || undefined }}
              draggable={false} onPointerDown={startPan}
              onError={() => setError('이미지를 표시할 수 없습니다. 다운로드해서 확인해 주세요.')}
              onLoad={({ currentTarget }) => setDimensions({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })} />
          </div>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
