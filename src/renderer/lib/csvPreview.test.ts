import { describe, expect, it } from 'vitest'
import { history, redo, undo } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { csvCellChange, csvColumnName, CSV_PREVIEW_COLUMNS, csvLineEndings, csvSeparatorOf, indexCsv, isCsvFile,
  restoreCsvLineEndings, trackCsvLineEndings } from './csvPreview'
import { toEditorText } from './remoteFileText'

describe('CSV preview', () => {
  it('keeps commas, escaped quotes, embedded newlines and exact cell text', () => {
    const csv = indexCsv('\ufeff이름,시각,코드,내용,\r\n"서버, 서울",1796184936308511600,007,"첫 줄\r\n""다음 줄""",=1+1\r\n')
    expect(csv.columns).toBe(5)
    expect(csv.rowCount).toBe(2)
    expect(csv.row(0)).toEqual(['이름', '시각', '코드', '내용', ''])
    expect(csv.row(1)).toEqual(['서버, 서울', '1796184936308511600', '007', '첫 줄\r\n"다음 줄"', '=1+1'])
    expect([...csv.columnValues(3)]).toEqual(['내용', '첫 줄\r\n"다음 줄"'])
  })

  it('uses the metrics export header and keeps ordinary hash-prefixed values', () => {
    const report = indexCsv('# OpenTelemetry Metrics report: .csv, 4 fields:\n#\n# NAME, PERIOD_START_NANOS, PERIOD_END_NANOS, VALUE\nmetric,1796184936308511600,1796184988191931600,0\n')
    expect(report.headers).toEqual(['NAME', 'PERIOD_START_NANOS', 'PERIOD_END_NANOS', 'VALUE'])
    expect(report.rowCount).toBe(1)
    expect(report.row(0)).toEqual(['metric', '1796184936308511600', '1796184988191931600', '0'])
    expect(indexCsv('#row,7\n').row(0)).toEqual(['#row', '7'])
  })

  it('handles blank lines, uneven fields, a missing final line break and incomplete quotes', () => {
    const csv = indexCsv('one,two\n\nthree,\rfour,"still open')
    expect(csv.rowCount).toBe(4)
    expect(csv.row(1)).toEqual([''])
    expect(csv.row(2)).toEqual(['three', ''])
    expect(csv.row(3)).toEqual(['four', 'still open'])
    expect([...csv.columnValues(1)]).toEqual(['two', 'still open'])
    expect(csv.unfinished).toBe(true)
    expect(indexCsv('one,').row(0)).toEqual(['one', ''])
    expect(indexCsv('\ufeff').rowCount).toBe(0)
  })

  it('indexes wide files without requiring every column to be rendered', () => {
    const csv = indexCsv('x,'.repeat(CSV_PREVIEW_COLUMNS))
    expect(csv.columns).toBe(CSV_PREVIEW_COLUMNS + 1)
    expect(csv.row(0)).toHaveLength(CSV_PREVIEW_COLUMNS)
    expect([0, 25, 26, 51, 52, 702].map(csvColumnName)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA', 'AAA'])
    expect(isCsvFile('open-telemetry.CSV')).toBe(true)
    expect(isCsvFile('csv.txt')).toBe(false)
  })

  it('uses tabs for TSV, retaining commas and line breaks inside quoted cells', () => {
    const name = 'records.TSV'
    const table = indexCsv('이름\t코드\r\n"서울, 본사"\t007\r\n"메모\n다음 줄"\t=1+1', csvSeparatorOf(name))
    expect(isCsvFile(name)).toBe(true)
    expect(table.row(1)).toEqual(['서울, 본사', '007'])
    expect(table.row(2)).toEqual(['메모\n다음 줄', '=1+1'])
  })

  it('edits only the selected quoted CSV field, including when it has a BOM, trailing spaces and empty neighbours', () => {
    const source = '\ufefffirst,"old"  ,,\r\n"next",value,\r'
    const table = indexCsv(source)
    const field = table.fields(0)[1]
    const change = csvCellChange(field, 'new, "value"', ',')!
    expect(source.slice(0, change.from) + change.insert + source.slice(change.to)).toBe('\ufefffirst,"new, ""value"""  ,,\r\n"next",value,\r')
    expect(csvCellChange(table.fields(0)[3], 'last', ',')).toMatchObject({ from: source.indexOf('\r'), to: source.indexOf('\r'), insert: 'last' })
    expect(csvCellChange(indexCsv('single').fields(0)[0], '', ',')?.insert).toBe('""')
    expect(csvCellChange(indexCsv('one,"open').fields(0)[1], 'another', ',')).toBeNull()
  })

  it('quotes only the required TSV replacement and keeps a final field editable', () => {
    const table = indexCsv('x\told\t', '\t')
    expect(csvCellChange(table.fields(0)[1], '서울, 본사', '\t')?.insert).toBe('서울, 본사')
    expect(csvCellChange(table.fields(0)[2], '하나\t둘', '\t')?.insert).toBe('"하나\t둘"')
  })

  it('keeps mixed line endings outside the edited field and restores the original on undo', () => {
    const source = '\ufeff"old\rinside\nfield",2\r\nleft,right\nend,\r'
    const tracker = trackCsvLineEndings(csvLineEndings(source))
    let state = EditorState.create({ doc: toEditorText(source), extensions: [tracker.field, tracker.history, history()] })
    const target = { get state() { return state }, dispatch: (transaction: ReturnType<EditorState['update']>) => { state = transaction.state } }
    const raw = () => restoreCsvLineEndings(state.doc.toString(), state.field(tracker.field))
    const change = csvCellChange(indexCsv(state.doc.toString()).fields(0)[0], 'new', ',')!
    target.dispatch(state.update({ changes: change }))
    expect(raw()).toBe('\ufeff"new",2\r\nleft,right\nend,\r')
    expect(undo(target)).toBe(true)
    expect(raw()).toBe(source)
    expect(redo(target)).toBe(true)
    expect(raw()).toBe('\ufeff"new",2\r\nleft,right\nend,\r')
  })
})
