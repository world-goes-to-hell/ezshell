import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import * as Tabs from '@radix-ui/react-tabs'
import { RiCloseLine, RiImageLine } from 'react-icons/ri'
import { useListWindow } from '../../hooks/useListWindow'
import { csvColumnName } from '../../lib/csvPreview'
import { previewWebUrl, previewWebUrls } from '../../lib/previewWebLinks'
import type { OfficeImage, OfficeSheet, OfficeSpreadsheetPreview } from '../../types'
import { OfficeRasterImage } from './OfficeRasterImage'
import { PreviewWebLinks } from './PreviewWebLinks'
import { fitColumnWidth, SheetResizeHandle, type SheetAxis } from './SheetResizeHandle'
import '../RemoteFile/CsvPreview.css'
import './OfficeSheets.css'

const ROW_NUMBER_WIDTH = 48
const DEFAULT_COLUMN_WIDTH = 148
const DEFAULT_ROW_HEIGHT = 26
const IMAGE_ROW_HEIGHT = 56
const EMPTY_SIZES: SheetSizes = { row: {}, column: {} }

type SheetSizes = Record<SheetAxis, Record<number, number>>
type OpenedCell = { cell: string } & (
  { kind: 'image'; images: OfficeImage[] } | { kind: 'value'; value: string; shortened: boolean; urls: string[] }
)

function SheetCellValue({ value, shortened, urls, onOpened }: { value: string; shortened: boolean; urls: string[]; onOpened: () => void }) {
  const [copied, setCopied] = useState<'ready' | 'copied' | 'failed'>('ready')
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied('copied')
    } catch {
      setCopied('failed')
    }
  }

  return <>
    {shortened && <p className="csv-preview-notice" role="status">미리보기 한도로 이 셀의 일부만 표시합니다.</p>}
    <pre className="office-sheet-value-body" tabIndex={0} aria-label="셀 값">{value}</pre>
    <PreviewWebLinks urls={urls} onOpened={onOpened} />
    <div className="office-sheet-value-actions">
      <span role="status">{copied === 'copied' ? '복사했습니다.' : copied === 'failed' ? '복사하지 못했습니다.' : ''}</span>
      <button type="button" className="modal-btn btn-secondary" onClick={() => void copy()}>내용 복사</button>
    </div>
  </>
}

function SheetGrid({ sheet, sizes, onSize }: {
  sheet: OfficeSheet; sizes: SheetSizes; onSize: (axis: SheetAxis, index: number, size: number | undefined) => void
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLTableSectionElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [opened, setOpened] = useState<OpenedCell | null>(null)
  const shortened = useMemo(() => new Set(sheet.shortenedCells?.map(([row, column]) => `${row}:${column}`)), [sheet.shortenedCells])
  const grid = useMemo(() => {
    const pictures = new Map<number, Map<number, OfficeImage[]>>()
    const links = new Map<string, string[]>()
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
    for (const link of sheet.links ?? []) {
      const url = previewWebUrl(link.url)
      if (!url) continue
      const key = `${link.row}:${link.column}`
      const urls = links.get(key) ?? []
      if (!urls.includes(url)) urls.push(url)
      links.set(key, urls)
      rows = Math.max(rows, link.row + 1)
      columns = Math.max(columns, link.column + 1)
    }
    return { rows, columns, pictures, links }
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
  function* columnContents(column: number) {
    for (let row = 0; row < grid.rows; row++) {
      const text = sheet.rows[row]?.[column] || grid.links.get(`${row}:${column}`)?.[0] || ''
      // The preview shows thumbnails in the cell, alongside a value when one is present.
      if (grid.pictures.get(row)?.has(column)) yield { text, extraWidth: 64 }
      else yield text
    }
  }
  const spacer = (height: number) => height > 0 && <tr aria-hidden="true"><td colSpan={columns + 1} style={{ height }} /></tr>
  const visible: ReactNode[] = []
  for (let index = start; index < end; index++) {
    const row = sheet.rows[index]
    const height = offsets[index + 1] - offsets[index]
    visible.push(<tr key={index} data-list-row style={{ height, '--office-row-height': `${height}px` } as CSSProperties}>
      <th scope="row" className="csv-row-number">{index + 1}
        <SheetResizeHandle axis="row" name={String(index + 1)} size={height}
          onResize={value => onSize('row', index, value)} onReset={() => onSize('row', index, undefined)} />
      </th>
      {Array.from({ length: columns }, (_, column) => {
        const key = `${index}:${column}`
        const urls = grid.links.get(key)
        const value = row?.[column] || urls?.[0]
        const images = grid.pictures.get(index)?.get(column)
        if (!images && !value) return <td key={column} />
        const cell = `${csvColumnName(column)}${index + 1}`
        const valueButton = value && <button type="button" className="csv-cell-value office-sheet-cell-text"
          aria-label={`${cell} 셀 내용 보기`} aria-haspopup="dialog" title={`${cell} 셀 내용 보기`}
          onClick={event => {
            trigger.current = event.currentTarget
            const partial = shortened.has(key)
            setOpened({ kind: 'value', cell, value, shortened: partial, urls: urls ?? (partial ? [] : previewWebUrls(value)) })
          }}>{value}</button>
        if (!images) return <td key={column}>{valueButton}</td>
        return <td key={column}><div className="office-sheet-cell-with-image">
          <button type="button" className="office-sheet-image" aria-label={`${cell} 이미지 보기${images.length > 1 ? ` (${images.length}개)` : ''}`}
            title={images[0].alt || `${cell} 이미지 보기`} onClick={event => {
              trigger.current = event.currentTarget
              setOpened({ kind: 'image', cell, images })
            }}>
            <RiImageLine aria-hidden="true" />
            <OfficeRasterImage {...images[0]} alt="" />
            {images.length > 1 && <span aria-hidden="true">+{images.length - 1}</span>}
          </button>
          {valueButton}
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
              <SheetResizeHandle axis="column" name={csvColumnName(column)} size={size}
                onResize={value => onSize('column', column, value)} onReset={() => onSize('column', column, undefined)}
                onAutoFit={header => fitColumnWidth(header, columnContents(column))} />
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
        <Dialog.Overlay className="modal-overlay office-sheet-dialog-overlay" />
        <Dialog.Content className={`modal-content office-sheet-dialog office-sheet-${opened.kind}-dialog`} aria-describedby={undefined} onCloseAutoFocus={event => {
          event.preventDefault()
          if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true })
          else scroller.current?.focus()
        }}>
          <header>
            <Dialog.Title className="modal-title">{opened.cell} {opened.kind === 'image' ? '이미지' : '셀 내용'}</Dialog.Title>
            <Dialog.Close className="modal-close-btn" aria-label={opened.kind === 'image' ? '이미지 닫기' : '셀 내용 닫기'}><RiCloseLine size={20} aria-hidden="true" /></Dialog.Close>
          </header>
          {opened.kind === 'image' ? <div className="office-sheet-image-body">{opened.images.map((image, index) => <OfficeRasterImage key={index} {...image}
            alt={image.alt || `${opened.cell} 이미지 ${index + 1}`} />)}</div>
            : <SheetCellValue value={opened.value} shortened={opened.shortened} urls={opened.urls} onOpened={() => setOpened(null)} />}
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
