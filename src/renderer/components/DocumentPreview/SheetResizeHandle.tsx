import { useEffect, useRef } from 'react'

export type SheetAxis = 'row' | 'column'

const MAX_COLUMN_WIDTH = 900

export function fitColumnWidth(header: HTMLElement, cells: Iterable<string | { text: string; extraWidth: number }>) {
  const context = document.createElement('canvas').getContext('2d')
  if (!context) return header.offsetWidth
  const style = getComputedStyle(header)
  const caption = header.querySelector('.csv-column-label')
  const captionGap = caption ? parseFloat(getComputedStyle(caption).marginInlineStart) : 0
  const padding = parseFloat(style.paddingInlineStart) + parseFloat(style.paddingInlineEnd) +
    parseFloat(style.borderInlineEndWidth) + 2
  const font = `${style.fontSize} ${style.fontFamily}`
  context.font = `${style.fontWeight} ${font}`
  let width = context.measureText(header.textContent ?? '').width + captionGap + padding
  context.font = font
  const measured = new Map<string, number>()
  for (const cell of cells) {
    if (width >= MAX_COLUMN_WIDTH) break
    const text = typeof cell === 'string' ? cell : cell.text
    const extraWidth = typeof cell === 'string' ? 0 : cell.extraWidth
    let textWidth = measured.get(text)
    if (textWidth === undefined) {
      textWidth = 0
      for (const [line] of text.matchAll(/[^\r\n]+/g)) {
        // The preview caps the column width. Very long lines need no full measurement.
        textWidth = line.length > 4096 ? MAX_COLUMN_WIDTH
          : Math.max(textWidth, context.measureText(line.replace(/\t/g, '        ')).width)
        if (textWidth + padding + extraWidth >= MAX_COLUMN_WIDTH) break
      }
      if (measured.size < 2048) measured.set(text, textWidth)
    }
    width = Math.max(width, textWidth + padding + extraWidth)
  }
  return Math.ceil(width)
}

export function SheetResizeHandle({ axis, name, size, onResize, onReset, onAutoFit }: {
  axis: SheetAxis
  name: string
  size: number
  onResize: (size: number) => void
  onReset: () => void
  onAutoFit?: (header: HTMLElement) => number
}) {
  const drag = useRef<AbortController | null>(null)
  useEffect(() => () => drag.current?.abort(), [])
  const column = axis === 'column'
  const label = column ? `${name} 열 너비 조절` : `${name}행 높이 조절`
  const min = column ? 44 : 26
  const max = column ? MAX_COLUMN_WIDTH : 600
  const resize = (value: number) => onResize(Math.round(Math.max(min, Math.min(max, value))))
  const fit = (handle: HTMLElement) => {
    if (onAutoFit && handle.parentElement) resize(onAutoFit(handle.parentElement))
    else onReset()
  }

  return <span className="sheet-resize-handle" data-axis={axis} role="separator" tabIndex={0}
    aria-label={label} aria-orientation={column ? 'vertical' : 'horizontal'}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={size}
    title={onAutoFit ? `${label} · 두 번 눌러 내용에 맞추기` : label}
    onPointerDown={event => {
      if (event.button !== 0) return
      event.preventDefault()
      event.currentTarget.focus({ preventScroll: true })
      drag.current?.abort()
      const session = new AbortController()
      drag.current = session
      const { pointerId } = event
      const at = column ? event.clientX : event.clientY
      let moved = false
      const move = (pointer: PointerEvent) => {
        if (pointer.pointerId !== pointerId) return
        const delta = (column ? pointer.clientX : pointer.clientY) - at
        if (delta || moved) resize(size + delta)
        moved ||= delta !== 0
      }
      const finish = (pointer: PointerEvent) => {
        if (pointer.pointerId !== pointerId) return
        if (pointer.type === 'pointerup') move(pointer)
        session.abort()
      }
      const options = { signal: session.signal, capture: true }
      window.addEventListener('pointermove', move, options)
      window.addEventListener('pointerup', finish, options)
      window.addEventListener('pointercancel', finish, options)
      window.addEventListener('blur', () => session.abort(), { signal: session.signal })
      event.currentTarget.setPointerCapture(pointerId)
    }}
    onDoubleClick={event => fit(event.currentTarget)}
    onKeyDown={event => {
      const decrease = column ? 'ArrowLeft' : 'ArrowUp'
      const increase = column ? 'ArrowRight' : 'ArrowDown'
      if (event.key === 'Enter' && onAutoFit) fit(event.currentTarget)
      else if (event.key === 'Home') onReset()
      else if (event.key === decrease || event.key === increase) resize(size + (event.key === decrease ? -8 : 8))
      else return
      event.preventDefault()
    }} />
}
