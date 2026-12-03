import { useMemo, useRef, useState, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { useListWindow } from '../../hooks/useListWindow'
import { csvCellChange, csvColumnName, CSV_PREVIEW_COLUMNS, csvSeparatorOf, indexCsv, type CsvCell } from '../../lib/csvPreview'
import { toEditorText } from '../../lib/remoteFileText'
import './CsvPreview.css'

const ROWS_PER_PAGE = 100_000
const ROW_HEIGHT = 26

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
  const [editing, setEditing] = useState<{ cell: CsvCell; name: string; source: string; origin: HTMLButtonElement } | null>(null)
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
  const { start, end } = useListWindow(scroller, rows, count)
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
    visible.push(<tr data-list-row key={number}>
      <th scope="row" className="csv-row-number">{number + 1}</th>
      {Array.from({ length: columns }, (_, column) => <td key={column}>
        {editor && cells[column]?.editable ? <button type="button" className="csv-cell-value csv-cell-edit"
          aria-label={`${csvColumnName(column)}${number + 1} 셀 편집`} title={cells[column].value}
          onClick={event => {
            const cell = cells[column]
            setDraft(cell.value)
            setError('')
            setEditing({ cell, name: `${csvColumnName(column)}${number + 1}`, source: text, origin: event.currentTarget })
          }}>{cells[column].value}</button>
          : <span className="csv-cell-value" title={cells[column]?.value}>{cells[column]?.value}</span>}
      </td>)}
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
          <table className="csv-grid" aria-label={format + ' 데이터'}>
            <thead>
              <tr>
                <th scope="col" className="csv-row-number">#</th>
                {Array.from({ length: columns }, (_, column) => <th key={column} scope="col" title={data.headers[column]}>
                  {csvColumnName(column)}{data.headers[column] && <span className="csv-column-label">{data.headers[column]}</span>}
                </th>)}
              </tr>
            </thead>
            <tbody ref={rows}>
              {spacer(start * ROW_HEIGHT)}
              {visible}
              {spacer((count - end) * ROW_HEIGHT)}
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
