export const CSV_PREVIEW_COLUMNS = 256
export const isCsvFile = (name: string) => /\.csv$/i.test(name)

const METRICS_BANNER = '# OpenTelemetry Metrics report:'
const delimiter = /[,\r\n]/g

/** Read one CSV record. Indexing can count fields without allocating their strings. */
function scanRecord(text: string, start: number, cells?: string[]) {
  let columns = 0
  let boundary: string | undefined
  let position = start
  do {
    const opening = position
    let closing = -1
    if (text[position] === '"') {
      closing = text.indexOf('"', position + 1)
      while (closing !== -1 && text[closing + 1] === '"') closing = text.indexOf('"', closing + 2)
      if (closing === -1) {
        // Useful while editing a quote or when the exporter has only written part of its last row.
        if (cells && columns < CSV_PREVIEW_COLUMNS) cells.push(text.slice(opening + 1).replace(/""/g, '"'))
        return { next: text.length, columns: columns + 1, unfinished: true }
      }
      position = closing + 1
    }
    delimiter.lastIndex = position
    const match = delimiter.exec(text)
    const end = match?.index ?? text.length
    if (cells && columns < CSV_PREVIEW_COLUMNS) {
      const quoted = closing !== -1 && (position === end || /^[ \t]*$/.test(text.slice(position, end)))
      cells.push(quoted ? text.slice(opening + 1, closing).replace(/""/g, '"') : text.slice(opening, end))
    }
    columns++
    boundary = match?.[0]
    position = end + (boundary === '\r' && text[end + 1] === '\n' ? 2 : boundary ? 1 : 0)
  } while (boundary === ',')
  return { next: position, columns, unfinished: false }
}

/** Rows are indexed by offset. Only visible cells are decoded, even for a large file. */
export function indexCsv(text: string) {
  let start = text.charCodeAt(0) === 0xfeff ? 1 : 0
  const headers: string[] = []
  // These reports place the field names in a comment after the exporter's own description.
  if (text.startsWith(METRICS_BANNER, start)) {
    const eol = /\r\n?|\n/g
    while (text[start] === '#') {
      eol.lastIndex = start
      const newline = eol.exec(text)
      const line = text.slice(start + 1, newline?.index ?? text.length).trim()
      if (/^NAME,\s*PERIOD_START_NANOS,\s*PERIOD_END_NANOS,\s*VALUE$/i.test(line)) scanRecord(line, 0, headers)
      start = newline ? eol.lastIndex : text.length
    }
  }

  const positions: number[] = []
  let columns = headers.length
  let unfinished = false
  while (start < text.length) {
    positions.push(start)
    const record = scanRecord(text, start)
    columns = Math.max(columns, record.columns)
    unfinished = record.unfinished
    start = record.next
  }
  return {
    headers: headers.map(header => header.trim()), columns, rowCount: positions.length, unfinished,
    row(index: number) {
      const cells: string[] = []
      const offset = positions[index]
      if (offset !== undefined) scanRecord(text, offset, cells)
      return cells
    }
  }
}

export function csvColumnName(index: number) {
  let column = ''
  for (let number = index + 1; number > 0; number = Math.floor((number - 1) / 26)) {
    column = String.fromCharCode(65 + (number - 1) % 26) + column
  }
  return column
}
