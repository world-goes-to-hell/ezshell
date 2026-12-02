import { describe, expect, it } from 'vitest'
import { csvColumnName, CSV_PREVIEW_COLUMNS, indexCsv, isCsvFile } from './csvPreview'

describe('CSV preview', () => {
  it('keeps commas, escaped quotes, embedded newlines and exact cell text', () => {
    const csv = indexCsv('\ufeff이름,시각,코드,내용,\r\n"서버, 서울",1796184936308511600,007,"첫 줄\r\n""다음 줄""",=1+1\r\n')
    expect(csv.columns).toBe(5)
    expect(csv.rowCount).toBe(2)
    expect(csv.row(0)).toEqual(['이름', '시각', '코드', '내용', ''])
    expect(csv.row(1)).toEqual(['서버, 서울', '1796184936308511600', '007', '첫 줄\r\n"다음 줄"', '=1+1'])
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
})
