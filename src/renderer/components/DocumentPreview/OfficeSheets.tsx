import { useMemo, useRef, useState, type ReactNode } from 'react'
import * as Tabs from '@radix-ui/react-tabs'
import { useListWindow } from '../../hooks/useListWindow'
import { csvColumnName } from '../../lib/csvPreview'
import type { OfficeSpreadsheetPreview } from '../../types'
import '../RemoteFile/CsvPreview.css'
import './OfficeSheets.css'

function SheetGrid({ sheet }: { sheet: OfficeSpreadsheetPreview['sheets'][number] }) {
  const scroller = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLTableSectionElement>(null)
  const columns = useMemo(() => Math.max(0, ...sheet.rows.map(row => row.length)), [sheet.rows])
  const { start, end, rowHeight } = useListWindow(scroller, body, sheet.rows.length)
  const spacer = (height: number) => height > 0 && <tr aria-hidden="true"><td colSpan={columns + 1} style={{ height }} /></tr>
  const visible: ReactNode[] = []
  for (let index = start; index < end; index++) {
    const row = sheet.rows[index]
    visible.push(<tr key={index} data-list-row>
      <th scope="row" className="csv-row-number">{index + 1}</th>
      {Array.from({ length: columns }, (_, column) => <td key={column}>
        <span className="csv-cell-value" title={row[column]}>{row[column]}</span>
      </td>)}
    </tr>)
  }

  return <>
    {columns ? <div ref={scroller} className="csv-grid-scroll" tabIndex={0} aria-label={`${sheet.name} 행과 열`}>
      <table className="csv-grid" aria-label={sheet.name}>
        <thead>
          <tr>
            <th scope="col" className="csv-row-number">#</th>
            {Array.from({ length: columns }, (_, column) => <th key={column} scope="col">{csvColumnName(column)}</th>)}
          </tr>
        </thead>
        <tbody ref={body}>
          {spacer(start * rowHeight)}
          {visible}
          {spacer((sheet.rows.length - end) * rowHeight)}
        </tbody>
      </table>
    </div> : <p className="csv-preview-notice" role="status">표시할 셀 데이터가 없습니다.</p>}
    {sheet.truncated && <p className="csv-preview-notice" role="status">미리보기에서 일부 셀 또는 긴 값을 생략했습니다.</p>}
  </>
}

export function OfficeSheets({ document }: { document: OfficeSpreadsheetPreview }) {
  const [selection, setSelection] = useState(0)
  const active = document.sheets[selection] ? selection : 0
  if (!document.sheets.length) return <p className="csv-preview-notice" role="status">표시할 시트가 없습니다.</p>

  return <Tabs.Root className="csv-preview office-sheets" value={String(active)}
    onValueChange={value => setSelection(Number(value))}>
    <Tabs.List className="office-sheet-tabs" aria-label="통합 문서 시트">
      {document.sheets.map((sheet, index) => <Tabs.Trigger className="office-sheet-tab" key={index}
        value={String(index)} title={sheet.name}>{sheet.name}</Tabs.Trigger>)}
    </Tabs.List>
    {document.sheets.map((sheet, index) => <Tabs.Content key={index} value={String(index)} className="office-sheet-panel">
      <SheetGrid sheet={sheet} />
    </Tabs.Content>)}
    {document.truncated && <p className="csv-preview-notice" role="status">미리보기에서 일부 시트를 생략했습니다.</p>}
  </Tabs.Root>
}
