// The Markdown view of the file window: the editor's text as a document. The HTML comes from
// lib/markdownRender.ts, which keeps it inert (no raw HTML, no images, only http(s)/mailto links).
// Web links offer an explicit browser action and anchors stay in the preview.
import { useMemo, useState, type MouseEvent } from 'react'
import { renderMarkdown } from '../../lib/markdownRender'
import { previewWebUrl } from '../../lib/previewWebLinks'
import { toast } from '../../stores/toastStore'
import { PreviewWebLinkDialog } from '../DocumentPreview/PreviewWebLinks'
import './MarkdownPreview.css'

export function MarkdownPreview({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text])
  const [selected, setSelected] = useState<{ url: string; origin: HTMLAnchorElement } | null>(null)

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const link = (event.target as HTMLElement).closest('a')
    if (!link) return
    event.preventDefault()
    const href = link.getAttribute('href') ?? ''
    if (href.startsWith('#')) {
      document.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView({ block: 'start' })
      return
    }
    const url = previewWebUrl(href)
    if (url) {
      setSelected({ url, origin: link })
      return
    }
    void navigator.clipboard?.writeText(href).then(() => toast.info('링크 주소를 복사했습니다', href), () => {})
  }

  return (
    <div className="markdown-preview" onClick={onClick}>
      {/* eslint-disable-next-line react/no-danger -- inert HTML from markdownRender (html: false, links checked, no images) */}
      <article className="markdown-body" dangerouslySetInnerHTML={{ __html: html }} />
      {selected && <PreviewWebLinkDialog urls={[selected.url]} origin={selected.origin} onClose={() => setSelected(null)} />}
    </div>
  )
}
