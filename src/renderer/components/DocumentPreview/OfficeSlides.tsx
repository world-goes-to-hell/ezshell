import { useEffect, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { RiArrowLeftSLine, RiArrowRightSLine } from 'react-icons/ri'
import type { OfficePresentationPreview } from '../../types'
import './OfficeSlides.css'

type Slide = OfficePresentationPreview['slides'][number]
type SlideItem = Slide['items'][number]

function SlideImage({ item, style }: { item: Extract<SlideItem, { kind: 'image' }>; style: CSSProperties }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    const next = URL.createObjectURL(new Blob([new Uint8Array(item.bytes)], { type: item.mime }))
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [item.bytes, item.mime])
  return url && <img className="office-slide-item office-slide-image" style={style} src={url} alt={item.alt ?? ''} draggable={false} />
}

function percent(value: number, size: number) {
  return `${Math.max(-10000, Math.min(10000, value / size * 100))}%`
}

function SlideCanvas({ slide }: { slide: Slide }) {
  return (
    <div className="office-slide-canvas" style={{
      '--office-slide-ratio': slide.width / slide.height,
      backgroundColor: slide.background
    } as CSSProperties}>
      {slide.items.map((item, index) => {
        const style = {
          left: percent(item.x, slide.width),
          top: percent(item.y, slide.height),
          width: percent(item.width, slide.width),
          height: percent(item.height, slide.height)
        }
        if (item.kind === 'image') return <SlideImage key={index} item={item} style={style} />
        if (item.kind === 'shape') {
          return <div key={index} className="office-slide-item office-slide-shape" data-geometry={item.geometry}
            style={{ ...style, backgroundColor: item.fill, borderColor: item.stroke, borderWidth: item.stroke ? 1 : 0 }} aria-hidden="true" />
        }
        const ratio = item.fontSize ? item.fontSize / slide.width * 100 : 3.5
        return (
          <div key={index} className="office-slide-item office-slide-text"
            style={{ ...style, color: item.color, fontSize: `${Math.min(20, Math.max(0.5, ratio))}cqw`, fontWeight: item.bold ? 700 : undefined }}>
            {item.text}
          </div>
        )
      })}
    </div>
  )
}

export function OfficeSlides({ document }: { document: OfficePresentationPreview }) {
  const [index, setIndex] = useState(0)
  const count = document.slides.length
  const active = Math.max(0, Math.min(index, count - 1))
  useEffect(() => setIndex(0), [document])

  const move = (next: number) => setIndex(Math.max(0, Math.min(next, count - 1)))
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const steps: Record<string, number> = { ArrowLeft: active - 1, ArrowRight: active + 1, Home: 0, End: count - 1 }
    if (!Object.prototype.hasOwnProperty.call(steps, event.key)) return
    event.preventDefault()
    event.stopPropagation()
    move(steps[event.key])
  }

  if (!count) return <p className="office-slides-empty">표시할 슬라이드가 없습니다.</p>

  return (
    <div className="office-slides">
      <div className="office-slides-toolbar">
        <button type="button" onClick={() => move(active - 1)} disabled={active === 0} title="이전 슬라이드" aria-label="이전 슬라이드">
          <RiArrowLeftSLine size={18} aria-hidden="true" />
        </button>
        <select aria-label="슬라이드 선택" value={active} onChange={event => move(Number(event.currentTarget.value))}>
          {document.slides.map((slide, index) => (
            <option key={index} value={index}>{index + 1}{slide.title ? ` · ${slide.title}` : '번째 슬라이드'}</option>
          ))}
        </select>
        <button type="button" onClick={() => move(active + 1)} disabled={active === count - 1} title="다음 슬라이드" aria-label="다음 슬라이드">
          <RiArrowRightSLine size={18} aria-hidden="true" />
        </button>
        <span className="office-slide-count" aria-live="polite">{active + 1} / {count}</span>
        {document.truncated && <span className="office-slides-limit" title="문서의 일부만 표시합니다.">일부만 표시</span>}
      </div>
      <div className="office-slides-stage" role="region" aria-label="슬라이드 보기" tabIndex={0} onKeyDown={onKeyDown}>
        <SlideCanvas key={active} slide={document.slides[active]} />
      </div>
    </div>
  )
}
