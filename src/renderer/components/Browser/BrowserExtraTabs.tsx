import { useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { RiArrowLeftSLine, RiArrowRightSLine, RiCloseLine, RiLayoutRightLine } from 'react-icons/ri'
import type { BrowserAgentGroup, BrowserAgentPage } from '../../types'
import { toast } from '../../stores/toastStore'
import './BrowserExtraTabs.css'

const MIN_WIDTH = 15
const MAX_WIDTH = 45
const THUMBNAIL_REFRESH_MS = 2000

function BrowserPageThumbnail({ tabId, page, visible }: { tabId: string; page: BrowserAgentPage; visible: boolean }) {
  const [url, setUrl] = useState('')
  const currentUrl = useRef('')
  const { pageId, loading, title } = page
  const busy = page.agentControl?.busy ?? false
  useEffect(() => () => { if (currentUrl.current) URL.revokeObjectURL(currentUrl.current) }, [])
  useEffect(() => {
    if (!visible || loading) return
    let mounted = true
    let fetching = false
    const refresh = async () => {
      if (fetching) return
      fetching = true
      try {
        const image = await window.electronAPI.browserAgentGroupThumbnail({ tabId, pageId })
        if (!mounted || !image) return
        const bytes = Uint8Array.from(atob(image.data), character => character.charCodeAt(0))
        const next = URL.createObjectURL(new Blob([bytes], { type: image.mimeType }))
        if (currentUrl.current) URL.revokeObjectURL(currentUrl.current)
        currentUrl.current = next
        setUrl(next)
      } catch { /* The card's title and origin stay usable if capture is unavailable. */ }
      finally { fetching = false }
    }
    void refresh()
    const timer = busy ? window.setInterval(refresh, THUMBNAIL_REFRESH_MS)
      : window.setTimeout(refresh, THUMBNAIL_REFRESH_MS + 50)
    return () => {
      mounted = false
      window.clearInterval(timer)
      window.clearTimeout(timer)
    }
  }, [tabId, pageId, visible, loading, title, busy])
  return <div className="browser-extra-thumbnail" aria-hidden="true">
    {url ? <img src={url} alt="" draggable={false} /> : <RiLayoutRightLine size={20} />}
  </div>
}

export function BrowserExtraTabs({ tabId, group, visible, resizing, onResizingChange }: {
  tabId: string
  group: BrowserAgentGroup
  visible: boolean
  resizing: boolean
  onResizingChange: (resizing: boolean) => void
}) {
  const [width, setWidth] = useState(20)
  const [collapsed, setCollapsed] = useState(false)
  const endDrag = useRef<(() => void) | null>(null)
  const headingId = useId()
  const pages = group.pages.filter(page => page.pageId !== group.activePageId)
  const showDivider = !collapsed && pages.length > 0
  useEffect(() => () => endDrag.current?.(), [showDivider])
  if (!pages.length) return null

  function startResize(event: ReactPointerEvent<HTMLDivElement>) {
    const handle = event.currentTarget
    const area = handle.parentElement
    if (event.button !== 0 || !area) return
    event.preventDefault()
    handle.focus({ preventScroll: true })
    endDrag.current?.()
    const { pointerId } = event
    const track = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return
      if (move.pointerType === 'mouse' && !(move.buttons & 1)) { finish(); return }
      const { right, width } = area.getBoundingClientRect()
      if (width > 0) setWidth(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(100 * (right - move.clientX) / width))))
    }
    const release = (up: PointerEvent) => { if (up.pointerId === pointerId) finish() }
    const finish = () => {
      window.removeEventListener('pointermove', track, true)
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('pointercancel', release, true)
      window.removeEventListener('blur', finish)
      endDrag.current = null
      onResizingChange(false)
    }
    // The native browser view can release capture when it is hidden. Track the rest of the drag across the window.
    window.addEventListener('pointermove', track, true)
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    window.addEventListener('blur', finish)
    endDrag.current = finish
    handle.setPointerCapture(pointerId)
    onResizingChange(true)
  }

  async function act(type: 'select' | 'close', pageId: string) {
    const api = window.electronAPI
    try {
      const result = type === 'select' ? await api.browserAgentGroupSelect({ tabId, pageId }) : await api.browserAgentGroupClose({ tabId, pageId })
      if (!result.success) toast.error(result.error)
    } catch {
      toast.error(type === 'select' ? '브라우저 페이지를 표시하지 못했습니다.' : '추가 페이지를 닫지 못했습니다.')
    }
  }

  return <>
    {showDivider && <div className="browser-extra-tabs-divider" role="separator" aria-label="추가 탭 열 너비" aria-orientation="vertical"
      aria-valuemin={MIN_WIDTH} aria-valuemax={MAX_WIDTH} aria-valuenow={width} tabIndex={0}
      data-state={resizing ? 'resizing' : undefined}
      onPointerDown={startResize}
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        setWidth(current => Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, current + (event.key === 'ArrowLeft' ? 5 : -5))))
      }} />}
    <aside className={`browser-extra-tabs${collapsed ? ' is-collapsed' : ''}`} aria-label="추가 탭"
      style={{ '--browser-extra-tabs-width': `${width}%` } as CSSProperties}>
      <header className="browser-extra-tabs-header">
        {!collapsed && <h2 id={headingId}>추가 탭</h2>}
        <button type="button" className="btn-secondary" aria-label={collapsed ? '추가 탭 펼치기' : '추가 탭 접기'}
          aria-expanded={!collapsed} onClick={() => setCollapsed(current => !current)}>
          {collapsed ? <RiArrowLeftSLine size={18} aria-hidden="true" /> : <RiArrowRightSLine size={18} aria-hidden="true" />}
        </button>
      </header>
      {!collapsed && <ul className="browser-extra-tabs-list" aria-labelledby={headingId}>
        {pages.map(page => {
          const title = page.title || page.origin || '새 페이지'
          const step = page.agentControl?.busy ? page.agentControl.step : null
          return <li key={page.pageId} className="browser-extra-tab" data-page-id={page.pageId}>
            <button type="button" className="browser-extra-tab-select" title={title} onClick={() => void act('select', page.pageId)}>
              <BrowserPageThumbnail tabId={tabId} page={page} visible={visible} />
              <strong>{title}</strong>
              {page.title && page.origin && <span className="browser-extra-tab-origin" dir="ltr" title={page.origin}>{page.origin}</span>}
              {step && <span className="browser-extra-tab-step" title={step}>{step}</span>}
            </button>
            {!page.primary && <button type="button" className="browser-extra-tab-close btn-secondary" aria-label={`${title} 닫기`}
              onClick={() => void act('close', page.pageId)}><RiCloseLine size={16} aria-hidden="true" /></button>}
          </li>
        })}
      </ul>}
    </aside>
  </>
}
