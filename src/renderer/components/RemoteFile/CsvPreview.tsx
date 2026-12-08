import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { useListWindow } from '../../hooks/useListWindow'
import { csvCellChange, csvColumnName, CSV_PREVIEW_COLUMNS, csvSeparatorOf, indexCsv, type CsvCell } from '../../lib/csvPreview'
import { previewWebUrls } from '../../lib/previewWebLinks'
import { toEditorText } from '../../lib/remoteFileText'
import { PreviewWebLinkDialog, PreviewWebLinks } from '../DocumentPreview/PreviewWebLinks'
import { fitColumnWidth, SheetResizeHandle } from '../DocumentPreview/SheetResizeHandle'
import './CsvPreview.css'

const ROWS_PER_PAGE = 100_000
const ROW_HEIGHT = 26
const COLUMN_WIDTH = 230
const ROW_NUMBER_WIDTH = 48

interface CsvEditor {
  change: (source: string, changes: { from: number; to: number; insert: string }) => boolean
  history: (redo: boolean) => void
  save: () => void
}

export function CsvPreview({ text, name = '', incomplete = false, editor }: { text: string; name?: string; incomplete?: boolean; editor?: CsvEditor }) {
  const separator = csvSeparatorOf(name)
  const format = separator === '\t' ? 'TSV' : 'CSV'
  const data = useMemo(() => indexCsv(incomplete ? '' : text, separator), [text, incomplete, separator])
  const [page, setPage] = useState(0)
  const [rowHeights, setRowHeights] = useState<Record<number, number | undefined>>({})
  const [columnWidths, setColumnWidths] = useState<Record<number, number | undefined>>({})
  const [editing, setEditing] = useState<{ cell: CsvCell; name: string; source: string; origin: HTMLButtonElement } | null>(null)
  const [link, setLink] = useState<{ urls: string[]; origin: HTMLButtonElement } | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const scroller = useRef<HTMLDivElement>(null)
  const rows = useRef<HTMLTableSectionElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const pages = Math.max(1, Math.ceil(data.rowCount / ROWS_PER_PAGE))
  const currentPage = Math.min(page, pages - 1)
  const offset = currentPage * ROWS_PER_PAGE
  const count = Math.min(ROWS_PER_PAGE, data.rowCount - offset)
  const columns = Math.min(CSV_PREVIEW_COLUMNS, data.columns)
  const draftUrls = useMemo(() => previewWebUrls(draft), [draft])
  const offsets = useMemo(() => {
    const positions = [0]
    for (let index = 0; index < count; index++) positions.push(positions[index] + (rowHeights[offset + index] ?? ROW_HEIGHT))
    return positions
  }, [count, offset, rowHeights])
  const widths = Array.from({ length: columns }, (_, column) => columnWidths[column] ?? COLUMN_WIDTH)
  const width = widths.reduce((total, size) => total + size, ROW_NUMBER_WIDTH)
  const { start, end } = useListWindow(scroller, rows, count, 0, offsets)
  const spacer = (height: number) => height > 0 && <tr aria-hidden="true"><td colSpan={columns + 1} style={{ height }} /></tr>

  const changePage = (next: number) => {
    if (scroller.current) scroller.current.scrollTop = 0
    setPage(next)
  }
  const apply = () => {
    if (!editing || !editor) return
    const change = csvCellChange(editing.cell, toEditorText(draft), separator)
    if (change && !editor.change(editing.source, change)) {
      setError('원문이 변경되었습니다. 셀을 다시 선택해 주세요.')
      return
    }
    setEditing(null)
  }
  const visible: ReactNode[] = []
  for (let index = start; index < end; index++) {
    const number = offset + index
    const cells = data.fields(number)
    const height = offsets[index + 1] - offsets[index]
    visible.push(<tr data-list-row key={number} style={{ height, '--csv-row-height': `${height}px` } as CSSProperties}>
      <th scope="row" className="csv-row-number">{number + 1}
        <SheetResizeHandle axis="row" name={String(number + 1)} size={height}
          onResize={size => setRowHeights(previous => ({ ...previous, [number]: size }))}
          onReset={() => setRowHeights(previous => ({ ...previous, [number]: undefined }))} />
      </th>
      {Array.from({ length: columns }, (_, column) => {
        const cell = cells[column]
        const name = `${csvColumnName(column)}${number + 1}`
        const editable = Boolean(editor && cell?.editable)
        const urls = !editable && cell ? previewWebUrls(cell.value) : []
        return <td key={column}>
          {cell && (editable || urls.length > 0) ? <button type="button" className="csv-cell-value csv-cell-edit"
            aria-label={`${name} ${editable ? '셀 편집' : '링크 보기'}`} title={cell.value}
            onClick={event => {
              if (editable) {
                setDraft(cell.value)
                setError('')
                setEditing({ cell, name, source: text, origin: event.currentTarget })
              } else setLink({ urls, origin: event.currentTarget })
            }}>{cell.value}</button>
            : <span className="csv-cell-value" title={cell?.value}>{cell?.value}</span>}
        </td>
      })}
    </tr>)
  }

  return <section className="csv-preview" aria-label={format + ' 표 미리보기'} onKeyDown={event => {
    if (!editor || editing || !(event.ctrlKey || event.metaKey) || event.altKey || event.nativeEvent.isComposing) return
    const key = event.key.toLowerCase()
    if (key === 's' && !event.shiftKey) editor.save()
    else if (key === 'z' || key === 'y') editor.history(key === 'y' || event.shiftKey)
    else return
    event.preventDefault()
  }}>
    {incomplete ? <p className="csv-preview-notice" role="status">파일의 일부만 불러왔습니다. 전체 {format}가 있어야 표를 표시할 수 있습니다.</p>
      : !count ? <p className="csv-preview-notice" role="status">표시할 {format} 데이터가 없습니다.</p>
        : <div ref={scroller} className="csv-grid-scroll" tabIndex={0} aria-label={format + ' 행과 열'}>
          <table className="csv-grid" aria-label={format + ' 데이터'} style={{ width }}>
            <colgroup><col style={{ width: ROW_NUMBER_WIDTH }} />{widths.map((size, column) => <col key={column} style={{ width: size }} />)}</colgroup>
            <thead>
              <tr>
                <th scope="col" className="csv-row-number">#</th>
                {widths.map((size, column) => <th key={column} scope="col" title={data.headers[column]}>
                  <span className="csv-column-heading">{csvColumnName(column)}{data.headers[column] &&
                    <span className="csv-column-label">{data.headers[column]}</span>}</span>
                  <SheetResizeHandle axis="column" name={csvColumnName(column)} size={size}
                    onResize={value => setColumnWidths(previous => ({ ...previous, [column]: value }))}
                    onReset={() => setColumnWidths(previous => ({ ...previous, [column]: undefined }))}
                    onAutoFit={header => fitColumnWidth(header, data.columnValues(column))} />
                </th>)}
              </tr>
            </thead>
            <tbody ref={rows}>
              {spacer(offsets[start])}
              {visible}
              {spacer(offsets[count] - offsets[end])}
            </tbody>
          </table>
        </div>}
    {data.unfinished && <p className="csv-preview-notice" role="status">마지막 셀의 따옴표가 아직 닫히지 않았습니다.</p>}
    {data.columns > columns && <p className="csv-preview-notice" role="status">표에서 처음 {columns}개 열을 표시합니다. 전체 열은 텍스트로 볼 수 있습니다.</p>}
    {pages > 1 && <nav className="csv-preview-pages" aria-label={format + ' 페이지'}>
      <button type="button" className="remote-view-option" onClick={() => changePage(currentPage - 1)} disabled={currentPage === 0}>이전</button>
      <span>{(offset + 1).toLocaleString()}–{(offset + count).toLocaleString()} / {data.rowCount.toLocaleString()}행</span>
      <button type="button" className="remote-view-option" onClick={() => changePage(currentPage + 1)} disabled={currentPage >= pages - 1}>다음</button>
    </nav>}
    {link && <PreviewWebLinkDialog {...link} onClose={() => setLink(null)} />}
    {editing && editor && <Dialog.Root open onOpenChange={open => { if (!open) setEditing(null) }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="modal-content csv-edit-dialog" onOpenAutoFocus={event => {
          event.preventDefault()
          field.current?.focus()
        }} onCloseAutoFocus={event => {
          event.preventDefault()
          const target = editing.origin.isConnected ? editing.origin : scroller.current
          target?.focus({ preventScroll: true })
        }}>
          <Dialog.Title className="modal-title">{editing.name} 셀 편집</Dialog.Title>
          <Dialog.Description>적용한 뒤 파일을 저장하면 디스크에 반영됩니다.</Dialog.Description>
          <form onSubmit={event => { event.preventDefault(); apply() }}>
            <textarea ref={field} aria-label="셀 값" rows={4} value={draft} onChange={event => setDraft(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  apply()
                }
              }} />
            {error && <p className="csv-edit-error" role="alert">{error}</p>}
            <PreviewWebLinks urls={draftUrls} />
            <div className="modal-actions">
              <Dialog.Close type="button" className="modal-btn btn-secondary">취소</Dialog.Close>
              <button type="submit" className="modal-btn btn-primary" disabled={Boolean(error)}>적용</button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>}
  </section>
}
