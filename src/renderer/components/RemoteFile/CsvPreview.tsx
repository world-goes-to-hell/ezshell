import { useMemo, useRef, useState, type ReactNode } from 'react'
import { useListWindow } from '../../hooks/useListWindow'
import { csvColumnName, CSV_PREVIEW_COLUMNS, indexCsv } from '../../lib/csvPreview'
import './CsvPreview.css'

const ROWS_PER_PAGE = 100_000
const ROW_HEIGHT = 26

export function CsvPreview({ text, incomplete = false }: { text: string; incomplete?: boolean }) {
  const data = useMemo(() => indexCsv(incomplete ? '' : text), [text, incomplete])
  const [page, setPage] = useState(0)
  const scroller = useRef<HTMLDivElement>(null)
  const rows = useRef<HTMLTableSectionElement>(null)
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
  const visible: ReactNode[] = []
  for (let index = start; index < end; index++) {
    const number = offset + index
    const cells = data.row(number)
    visible.push(<tr data-list-row key={number}>
      <th scope="row" className="csv-row-number">{number + 1}</th>
      {Array.from({ length: columns }, (_, column) => <td key={column}>
        <span className="csv-cell-value" title={cells[column]}>{cells[column]}</span>
      </td>)}
    </tr>)
  }

  return <section className="csv-preview" aria-label="CSV 표 미리보기">
    {incomplete ? <p className="csv-preview-notice" role="status">파일의 일부만 불러왔습니다. 전체 CSV가 있어야 표를 표시할 수 있습니다.</p>
      : !count ? <p className="csv-preview-notice" role="status">표시할 CSV 데이터가 없습니다.</p>
        : <div ref={scroller} className="csv-grid-scroll" tabIndex={0} aria-label="CSV 행과 열">
          <table className="csv-grid" aria-label="CSV 데이터">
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
    {pages > 1 && <nav className="csv-preview-pages" aria-label="CSV 페이지">
      <button type="button" className="remote-view-option" onClick={() => changePage(currentPage - 1)} disabled={currentPage === 0}>이전</button>
      <span>{(offset + 1).toLocaleString()}–{(offset + count).toLocaleString()} / {data.rowCount.toLocaleString()}행</span>
      <button type="button" className="remote-view-option" onClick={() => changePage(currentPage + 1)} disabled={currentPage >= pages - 1}>다음</button>
    </nav>}
  </section>
}
