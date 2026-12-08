import { invertedEffects } from '@codemirror/commands'
import { StateEffect, StateField } from '@codemirror/state'

export const CSV_PREVIEW_COLUMNS = 256
export const isCsvFile = (name: string) => /\.(?:csv|tsv)$/i.test(name)
export const csvSeparatorOf = (name: string) => /\.tsv$/i.test(name) ? '\t' : ','

const METRICS_BANNER = '# OpenTelemetry Metrics report:'
const delimiters = { ',': /[,\r\n]/g, '\t': /[\t\r\n]/g }
type Separator = keyof typeof delimiters

export interface CsvCell {
  value: string
  from: number
  to: number
  quoted: boolean
  editable: boolean
  onlyField?: boolean
}

/** Read one CSV record. Indexing can count fields without allocating their strings. */
function scanRecord(text: string, start: number, separator: Separator, cell?: (field: CsvCell) => void, onlyColumn?: number) {
  const delimiter = delimiters[separator]
  let columns = 0
  let boundary: string | undefined
  let position = start
  do {
    const readCell = cell && columns < CSV_PREVIEW_COLUMNS && (onlyColumn === undefined || onlyColumn === columns)
    const opening = position
    let closing = -1
    if (text[position] === '"') {
      closing = text.indexOf('"', position + 1)
      while (closing !== -1 && text[closing + 1] === '"') closing = text.indexOf('"', closing + 2)
      if (closing === -1) {
        // Useful while editing a quote or when the exporter has only written part of its last row.
        if (readCell) cell({
          value: text.slice(opening + 1).replace(/""/g, '"'), from: opening, to: text.length, quoted: true, editable: false
        })
        return { next: text.length, columns: columns + 1, unfinished: true }
      }
      position = closing + 1
    }
    delimiter.lastIndex = position
    const match = delimiter.exec(text)
    const end = match?.index ?? text.length
    if (readCell) {
      const quoted = closing !== -1 && (position === end || /^[ \t]*$/.test(text.slice(position, end)))
      cell({ value: quoted ? text.slice(opening + 1, closing).replace(/""/g, '"') : text.slice(opening, end),
        from: opening, to: quoted ? closing + 1 : end, quoted, editable: closing === -1 || quoted,
        onlyField: opening === start && match?.[0] !== separator })
    }
    columns++
    boundary = match?.[0]
    position = end + (boundary === '\r' && text[end + 1] === '\n' ? 2 : boundary ? 1 : 0)
  } while (boundary === separator)
  return { next: position, columns, unfinished: false }
}

/** Rows are indexed by offset. Only visible cells are decoded, even for a large file. */
export function indexCsv(text: string, separator: Separator = ',') {
  let start = text.charCodeAt(0) === 0xfeff ? 1 : 0
  const headers: string[] = []
  // These reports place the field names in a comment after the exporter's own description.
  if (separator === ',' && text.startsWith(METRICS_BANNER, start)) {
    const eol = /\r\n?|\n/g
    while (text[start] === '#') {
      eol.lastIndex = start
      const newline = eol.exec(text)
      const line = text.slice(start + 1, newline?.index ?? text.length).trim()
      if (/^NAME,\s*PERIOD_START_NANOS,\s*PERIOD_END_NANOS,\s*VALUE$/i.test(line)) scanRecord(line, 0, separator, cell => headers.push(cell.value))
      start = newline ? eol.lastIndex : text.length
    }
  }

  const positions: number[] = []
  let columns = headers.length
  let unfinished = false
  while (start < text.length) {
    positions.push(start)
    const record = scanRecord(text, start, separator)
    columns = Math.max(columns, record.columns)
    unfinished = record.unfinished
    start = record.next
  }
  function fields(index: number) {
    const cells: CsvCell[] = []
    const offset = positions[index]
    if (offset !== undefined) scanRecord(text, offset, separator, cell => cells.push(cell))
    return cells
  }
  function* columnValues(column: number) {
    let value = ''
    const capture = (cell: CsvCell) => { value = cell.value }
    for (const offset of positions) {
      value = ''
      scanRecord(text, offset, separator, capture, column)
      if (value) yield value
    }
  }
  return { headers: headers.map(header => header.trim()), columns, rowCount: positions.length, unfinished, fields, columnValues,
    row: (index: number) => fields(index).map(cell => cell.value) }
}

export function csvCellChange(cell: CsvCell, value: string, separator: Separator) {
  if (!cell.editable || value === cell.value) return null
  const quote = cell.quoted || value.includes(separator) || /["\r\n]/.test(value) || value.startsWith('\ufeff') || (cell.onlyField && value === '')
  return { from: cell.from, to: cell.to, insert: quote ? `"${value.replace(/"/g, '""')}"` : value }
}

// CodeMirror uses one LF per break. Keep the on-disk break sequence alongside local table documents.
export const csvLineEndings = (text: string) => (text.match(/\r\n?|\n/g) ?? [])
  .map(value => value === '\r\n' ? 'D' : value === '\r' ? 'R' : 'L').join('')

export function restoreCsvLineEndings(text: string, endings: string) {
  let index = 0
  return text.replace(/\n/g, () => {
    const ending = endings[index++]
    return ending === 'D' ? '\r\n' : ending === 'R' ? '\r' : '\n'
  })
}

const replaceEndings = StateEffect.define<string>()

export function trackCsvLineEndings(initial: string) {
  const field = StateField.define<string>({
    create: () => initial,
    update(endings, transaction) {
      for (let index = transaction.effects.length - 1; index >= 0; index--) {
        const effect = transaction.effects[index]
        if (effect.is(replaceEndings)) return effect.value
      }
      if (!transaction.docChanged) return endings
      const { doc } = transaction.startState
      let previous = 0
      let next = ''
      transaction.changes.iterChanges((from, to, _from, _to, inserted) => {
        const first = doc.lineAt(from).number - 1
        const last = doc.lineAt(to).number - 1
        const retained = endings.slice(first, Math.min(last, first + inserted.lines - 1))
        const fallback = endings[first] ?? endings[first - 1] ?? 'L'
        next += endings.slice(previous, first) + retained + fallback.repeat(inserted.lines - 1 - retained.length)
        previous = last
      })
      return next + endings.slice(previous)
    }
  })
  const history = invertedEffects.of(transaction => {
    const before = transaction.startState.field(field)
    return before === transaction.state.field(field) ? [] : [replaceEndings.of(before)]
  })
  return { field, history, reset: (endings: string) => replaceEndings.of(endings) }
}

export function csvColumnName(index: number) {
  let column = ''
  for (let number = index + 1; number > 0; number = Math.floor((number - 1) / 26)) {
    column = String.fromCharCode(65 + (number - 1) % 26) + column
  }
  return column
}
