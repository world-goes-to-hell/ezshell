import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import * as Tabs from '@radix-ui/react-tabs'
import { RiCloseLine, RiImageLine } from 'react-icons/ri'
import { useListWindow } from '../../hooks/useListWindow'
import { csvColumnName } from '../../lib/csvPreview'
import type { OfficeImage, OfficeSheet, OfficeSpreadsheetPreview } from '../../types'
import { OfficeRasterImage } from './OfficeRasterImage'
import '../RemoteFile/CsvPreview.css'
import './OfficeSheets.css'

const ROW_NUMBER_WIDTH = 48
const DEFAULT_COLUMN_WIDTH = 148
const DEFAULT_ROW_HEIGHT = 26
const IMAGE_ROW_HEIGHT = 56
const EMPTY_SIZES: SheetSizes = { row: {}, column: {} }

type Axis = 'row' | 'column'
type SheetSizes = Record<Axis, Record<number, number>>

function ResizeHandle({ axis, name, size, onResize, onReset }: {
  axis: Axis; name: string; size: number; onResize: (size: number) => void; onReset: () => void
}) {
  const drag = useRef<AbortController | null>(null)
  useEffect(() => () => drag.current?.abort(), [])
  const column = axis === 'column'
  const label = column ? `${name} 열 너비 조절` : `${name}행 높이 조절`
  const min = column ? 44 : DEFAULT_ROW_HEIGHT
  const max = column ? 900 : 600
  const resize = (value: number) => onResize(Math.round(Math.max(min, Math.min(max, value))))

  return <span className="office-sheet-resize" data-axis={axis} role="separator" tabIndex={0}
    aria-label={label} aria-orientation={column ? 'vertical' : 'horizontal'}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={size} title={label}
    onPointerDown={event => {
      if (event.button !== 0) return
      event.preventDefault()
      event.currentTarget.focus({ preventScroll: true })
      drag.current?.abort()
      const session = new AbortController()
      drag.current = session
      const { pointerId } = event
      const at = column ? event.clientX : event.clientY
      const move = (pointer: PointerEvent) => {
        if (pointer.pointerId !== pointerId) return
        resize(size + (column ? pointer.clientX : pointer.clientY) - at)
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
    onDoubleClick={onReset}
    onKeyDown={event => {
      const decrease = column ? 'ArrowLeft' : 'ArrowUp'
      const increase = column ? 'ArrowRight' : 'ArrowDown'
      if (![decrease, increase, 'Home'].includes(event.key)) return
      event.preventDefault()
      if (event.key === 'Home') onReset()
      else resize(size + (event.key === decrease ? -8 : 8))
    }} />
}

function SheetGrid({ sheet, sizes, onSize }: {
  sheet: OfficeSheet; sizes: SheetSizes; onSize: (axis: Axis, index: number, size: number | undefined) => void
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLTableSectionElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [opened, setOpened] = useState<{ cell: string; images: OfficeImage[] } | null>(null)
  const grid = useMemo(() => {
    const pictures = new Map<number, Map<number, OfficeImage[]>>()
    let rows = sheet.rows.length
    let columns = Math.max(0, ...sheet.rows.map(row => row.length))
    for (const image of sheet.images ?? []) {
      const row = pictures.get(image.row) ?? new Map<number, OfficeImage[]>()
      const cell = row.get(image.column) ?? []
      cell.push(image)
      row.set(image.column, cell)
      pictures.set(image.row, row)
      rows = Math.max(rows, image.row + 1)
      columns = Math.max(columns, image.column + 1)
    }
    return { rows, columns, pictures }
  }, [sheet])
  const offsets = useMemo(() => {
    const positions = [0]
    for (let row = 0; row < grid.rows; row++) {
      const height = sizes.row[row] ?? (grid.pictures.has(row) ? IMAGE_ROW_HEIGHT : DEFAULT_ROW_HEIGHT)
      positions.push(positions[row] + height)
    }
    return positions
  }, [grid, sizes.row])
  const widths = Array.from({ length: grid.columns }, (_, column) => sizes.column[column] ?? DEFAULT_COLUMN_WIDTH)
  const width = widths.reduce((total, value) => total + value, ROW_NUMBER_WIDTH)
  const { start, end } = useListWindow(scroller, body, grid.rows, 0, offsets)
  const columns = grid.columns
  const spacer = (height: number) => height > 0 && <tr aria-hidden="true"><td colSpan={columns + 1} style={{ height }} /></tr>
  const visible: ReactNode[] = []
  for (let index = start; index < end; index++) {
    const row = sheet.rows[index]
    const height = offsets[index + 1] - offsets[index]
    visible.push(<tr key={index} data-list-row style={{ height, '--office-row-height': `${height}px` } as CSSProperties}>
      <th scope="row" className="csv-row-number">{index + 1}
        <ResizeHandle axis="row" name={String(index + 1)} size={height}
          onResize={value => onSize('row', index, value)} onReset={() => onSize('row', index, undefined)} />
      </th>
      {Array.from({ length: columns }, (_, column) => {
        const value = row?.[column]
        const images = grid.pictures.get(index)?.get(column)
        if (!images) return <td key={column}><span className="csv-cell-value" title={value}>{value}</span></td>
        const cell = `${csvColumnName(column)}${index + 1}`
        return <td key={column}><div className="office-sheet-cell-with-image">
          <button type="button" className="office-sheet-image" aria-label={`${cell} 이미지 보기${images.length > 1 ? ` (${images.length}개)` : ''}`}
            title={images[0].alt || `${cell} 이미지 보기`} onClick={event => {
              trigger.current = event.currentTarget
              setOpened({ cell, images })
            }}>
            <RiImageLine aria-hidden="true" />
            <OfficeRasterImage {...images[0]} alt="" />
            {images.length > 1 && <span aria-hidden="true">+{images.length - 1}</span>}
          </button>
          {value && <span className="csv-cell-value" title={value}>{value}</span>}
        </div></td>
      })}
    </tr>)
  }

  return <>
    {columns ? <div ref={scroller} className="csv-grid-scroll" tabIndex={0} aria-label={`${sheet.name} 행과 열`}>
      <table className="csv-grid" aria-label={sheet.name} style={{ width }}>
        <colgroup><col style={{ width: ROW_NUMBER_WIDTH }} />{widths.map((size, column) => <col key={column} style={{ width: size }} />)}</colgroup>
        <thead>
          <tr>
            <th scope="col" className="csv-row-number">#</th>
            {widths.map((size, column) => <th key={column} scope="col">{csvColumnName(column)}
              <ResizeHandle axis="column" name={csvColumnName(column)} size={size}
                onResize={value => onSize('column', column, value)} onReset={() => onSize('column', column, undefined)} />
            </th>)}
          </tr>
        </thead>
        <tbody ref={body}>
          {spacer(offsets[start])}
          {visible}
          {spacer(offsets[grid.rows] - offsets[end])}
        </tbody>
      </table>
    </div> : <p className="csv-preview-notice" role="status">표시할 셀 데이터가 없습니다.</p>}
    {sheet.truncated && <p className="csv-preview-notice" role="status">미리보기에서 일부 셀, 값 또는 이미지를 생략했습니다.</p>}
    {opened && <Dialog.Root open onOpenChange={open => { if (!open) setOpened(null) }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay office-sheet-image-overlay" />
        <Dialog.Content className="modal-content office-sheet-image-dialog" aria-describedby={undefined} onCloseAutoFocus={event => {
          event.preventDefault()
          if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true })
          else scroller.current?.focus()
        }}>
          <header>
            <Dialog.Title className="modal-title">{opened.cell} 이미지</Dialog.Title>
            <Dialog.Close className="modal-close-btn" aria-label="이미지 닫기"><RiCloseLine size={20} aria-hidden="true" /></Dialog.Close>
          </header>
          <div className="office-sheet-image-body">{opened.images.map((image, index) => <OfficeRasterImage key={index} {...image}
            alt={image.alt || `${opened.cell} 이미지 ${index + 1}`} />)}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>}
  </>
}

export function OfficeSheets({ document }: { document: OfficeSpreadsheetPreview }) {
  const [selection, setSelection] = useState(0)
  const [sizes, setSizes] = useState<Record<number, SheetSizes>>({})
  const active = document.sheets[selection] ? selection : 0
  if (!document.sheets.length) return <p className="csv-preview-notice" role="status">표시할 시트가 없습니다.</p>

  return <Tabs.Root className="csv-preview office-sheets" value={String(active)}
    onValueChange={value => setSelection(Number(value))}>
    <Tabs.List className="office-sheet-tabs" aria-label="통합 문서 시트">
      {document.sheets.map((sheet, index) => <Tabs.Trigger className="office-sheet-tab" key={index}
        value={String(index)} title={sheet.name}>{sheet.name}</Tabs.Trigger>)}
    </Tabs.List>
    {document.sheets.map((sheet, index) => <Tabs.Content key={index} value={String(index)} className="office-sheet-panel">
      <SheetGrid sheet={sheet} sizes={sizes[index] ?? EMPTY_SIZES} onSize={(axis, cell, size) => setSizes(previous => {
        const current = previous[index] ?? EMPTY_SIZES
        if (current[axis][cell] === size) return previous
        const next = { ...current[axis] }
        if (size === undefined) delete next[cell]
        else next[cell] = size
        return { ...previous, [index]: { ...current, [axis]: next } }
      })} />
    </Tabs.Content>)}
    {document.truncated && <p className="csv-preview-notice" role="status">미리보기에서 일부 시트를 생략했습니다.</p>}
  </Tabs.Root>
}
