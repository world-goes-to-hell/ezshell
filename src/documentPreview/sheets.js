'use strict'

const path = require('node:path').posix
const { attr, child, descendants, elements, text } = require('./xml')
const { createImageReader, relationships, xlsxDrawings, xlsxCellPictures, odsPictures } = require('./sheetImages')

const MAX_SHEETS = 32
const MAX_ROWS = 1000
const MAX_COLUMNS = 64
const MAX_WORKBOOK_CELLS = 160_000
const MAX_WORKBOOK_TEXT = 2_000_000
const MAX_CELL_TEXT = 32_767

function wholeNumber(value, fallback) {
  if (!/^\d+$/.test(value)) return fallback
  return Math.min(Number.MAX_SAFE_INTEGER, Number(value))
}

function repeatOf(node, name) {
  return wholeNumber(attr(node, name), 1) || 1
}

function sheetName(name, index) {
  return name.trim().slice(0, 255) || `시트 ${index + 1}`
}

function createGrid(budget, readImage) {
  const rows = []
  const images = []
  const links = []
  const shortened = new Map()
  let truncated = false
  return {
    set(row, column, value) {
      if (!value) return
      if (row >= MAX_ROWS || column >= MAX_COLUMNS) {
        truncated = true
        return
      }
      const addedCells = Math.max(0, column + 1 - (rows[row]?.length ?? 0))
      const previous = rows[row]?.[column] ?? ''
      const availableText = budget.text + previous.length
      if (addedCells > budget.cells || availableText <= 0) {
        truncated = true
        return
      }
      const limit = Math.min(availableText, MAX_CELL_TEXT)
      const shown = value.length > limit ? value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '') : value
      while (rows.length <= row) rows.push([])
      while (rows[row].length <= column) rows[row].push('')
      rows[row][column] = shown
      budget.cells -= addedCells
      budget.text = availableText - shown.length
      const slot = row * MAX_COLUMNS + column
      if (shown.length < value.length) {
        shortened.set(slot, [row, column])
        truncated = true
      } else {
        shortened.delete(slot)
      }
    },
    link(row, column, url) {
      if (!url || url.length > 4096 || !/^https?:\/\//i.test(url)) return true
      if (row >= MAX_ROWS || column >= MAX_COLUMNS || url.length > budget.text) {
        truncated = true
        return false
      }
      links.push({ row, column, url })
      budget.text -= url.length
      return true
    },
    async image(row, column, { part, alt }) {
      if (row < MAX_ROWS && column < MAX_COLUMNS) {
        const image = await readImage(part).catch(() => null)
        if (image) {
          images.push({ row, column, ...image, ...(alt && { alt: alt.slice(0, 200) }) })
          return true
        }
      }
      truncated = true
      return false
    },
    limit() { truncated = true },
    result(name) {
      return { name, rows, ...(images.length && { images }), ...(links.length && { links }),
        ...(shortened.size && { shortenedCells: [...shortened.values()] }), ...(truncated && { truncated: true }) }
    }
  }
}

// SpreadsheetML strings can be split into rich-text runs. Skip phonetic guide runs.
function richText(node) {
  let value = ''
  for (const part of elements(node)) {
    const fragment = part.localName === 't' ? text(part) : part.localName === 'r' ? text(child(part, 't')) : ''
    value += fragment.slice(0, MAX_CELL_TEXT + 1 - value.length)
    if (value.length > MAX_CELL_TEXT) break
  }
  return value
}

function rowOfReference(reference, fallback) {
  const match = /^\$?[A-Z]{1,3}\$?(\d+)$/i.exec(reference)
  const number = match ? wholeNumber(match[1], 0) : 0
  return number ? number - 1 : fallback
}

function columnOfReference(reference, fallback) {
  const match = /^\$?([A-Z]{1,3})\$?\d+$/i.exec(reference)
  if (!match) return fallback
  let column = 0
  for (const letter of match[1].toUpperCase()) column = column * 26 + letter.charCodeAt(0) - 64
  return column - 1
}

function xlsxValue(cell, sharedString) {
  const type = attr(cell, 't')
  if (type === 'inlineStr') return richText(child(cell, 'is'))
  // For a formula, v contains the cached result. A formula with no stored result has an empty cell.
  const value = text(child(cell, 'v'))
  if (type === 's') return sharedString(wholeNumber(value, -1))
  if (type === 'b') return value === '1' ? 'TRUE' : value === '0' ? 'FALSE' : value
  return value
}

async function xlsxRows(worksheet, sharedString, grid, cellPicture) {
  let nextRow = 0
  for (const row of elements(child(worksheet, 'sheetData'), 'row')) {
    const cells = elements(row, 'c')
    const declaredRow = wholeNumber(attr(row, 'r'), 0)
    const rowNumber = declaredRow ? declaredRow - 1 : rowOfReference(attr(cells[0], 'r'), nextRow)
    let nextColumn = 0
    for (const cell of cells) {
      const column = columnOfReference(attr(cell, 'r'), nextColumn)
      const picture = attr(cell, 'vm') && cellPicture?.(cell)
      const shown = picture && await grid.image(rowNumber, column, picture)
      if (!shown || attr(cell, 't') !== 'e') grid.set(rowNumber, column, xlsxValue(cell, sharedString))
      // Read a literal HYPERLINK destination without evaluating a formula or resolving references.
      const formula = /^\s*(?:_xlfn\.)?HYPERLINK\s*\(\s*"([^"]*)"\s*[,)]/i.exec(text(child(cell, 'f')))
      if (formula) grid.link(rowNumber, column, formula[1])
      if (!cellPicture && attr(cell, 'vm')) grid.limit()
      nextColumn = column + 1
    }
    nextRow = rowNumber + 1
  }
}

async function xlsxLinks(archive, part, worksheet, grid) {
  const links = elements(child(worksheet, 'hyperlinks'), 'hyperlink')
  if (!links.length) return
  const relations = await relationships(archive, part, true)
  for (const link of links) {
    const relation = relations.get(attr(link, 'r:id') || attr(link, 'id'))
    if (relation?.type !== 'hyperlink' || !relation.url) continue
    const [reference] = attr(link, 'ref').split(':', 1)
    const row = rowOfReference(reference, -1)
    const column = columnOfReference(reference, -1)
    if (row >= 0 && column >= 0) grid.link(row, column, relation.url)
  }
}

async function xlsxSheets(archive, makeGrid) {
  const root = await relationships(archive, '')
  const workbookPath = [...root.values()].find(relation => relation.type === 'officeDocument')?.target || 'xl/workbook.xml'
  const workbook = (await archive.xml(workbookPath))?.documentElement
  if (workbook?.localName !== 'workbook') throw new Error('Invalid spreadsheet workbook')
  const parts = await relationships(archive, workbookPath)
  const stringsPath = [...parts.values()].find(relation => relation.type === 'sharedStrings')?.target
    || path.join(path.dirname(workbookPath), 'sharedStrings.xml')
  const strings = elements((await archive.xml(stringsPath))?.documentElement, 'si')
  const cache = new Map()
  const sharedString = index => {
    if (!strings[index]) return ''
    if (!cache.has(index)) cache.set(index, richText(strings[index]))
    return cache.get(index)
  }
  const declaredSheets = elements(child(workbook, 'sheets'), 'sheet')
  const definitions = declaredSheets.flatMap((sheet, index) => {
    const relation = parts.get(attr(sheet, 'r:id') || attr(sheet, 'id'))
    return relation?.type === 'worksheet' ? [{ relation, name: sheetName(attr(sheet, 'name'), index) }] : []
  })
  const cellPicture = await xlsxCellPictures(archive, parts).catch(() => null)
  const sheets = []
  for (const { relation, name } of definitions.slice(0, MAX_SHEETS)) {
    const worksheet = (await archive.xml(relation.target))?.documentElement
    if (worksheet?.localName !== 'worksheet') throw new Error('Invalid worksheet')
    const grid = makeGrid()
    await xlsxRows(worksheet, sharedString, grid, cellPicture)
    try { await xlsxLinks(archive, relation.target, worksheet, grid) } catch { grid.limit() }
    try {
      for await (const picture of xlsxDrawings(archive, relation.target, worksheet)) {
        await grid.image(picture.row, picture.column, picture)
      }
    } catch { grid.limit() }
    sheets.push(grid.result(name))
  }
  return { sheets, truncated: sheets.length < declaredSheets.length }
}

const ODS_ROW_CONTAINERS = new Set(['table-row-group', 'table-header-rows', 'table-rows'])

function* odsRows(node) {
  const stack = [elements(node)[Symbol.iterator]()]
  while (stack.length) {
    const { value, done } = stack.at(-1).next()
    if (done) stack.pop()
    else if (value.localName === 'table-row') yield value
    else if (ODS_ROW_CONTAINERS.has(value.localName)) stack.push(elements(value)[Symbol.iterator]())
  }
}

function odsParagraph(paragraph) {
  const stack = Array.from(paragraph.childNodes).reverse()
  let value = ''
  // Keep one extra character so the output can report that this cell was shortened.
  const limit = MAX_CELL_TEXT + 1
  while (stack.length && value.length < limit) {
    const node = stack.pop()
    const remaining = limit - value.length
    if (node.nodeType === 3 || node.nodeType === 4) value += node.data.slice(0, remaining)
    else if (node.localName === 's') value += ' '.repeat(Math.min(repeatOf(node, 'c'), remaining))
    else if (node.localName === 'line-break') value += '\n'
    else if (node.localName === 'tab') value += '\t'
    else if (node.childNodes) {
      for (let index = node.childNodes.length - 1; index >= 0; index--) stack.push(node.childNodes[index])
    }
  }
  return value
}

function odsValue(cell) {
  const display = elements(cell).filter(node => node.localName === 'p' || node.localName === 'h')
  let value = ''
  for (const paragraph of display) {
    value += (value ? '\n' : '') + odsParagraph(paragraph)
    if (value.length > MAX_CELL_TEXT) break
  }
  if (value) return value
  if (attr(cell, 'value-type') === 'boolean') {
    const boolean = attr(cell, 'boolean-value')
    return boolean === 'true' || boolean === '1' ? 'TRUE' : boolean ? 'FALSE' : ''
  }
  return attr(cell, 'string-value') || attr(cell, 'date-value') || attr(cell, 'time-value') || attr(cell, 'value')
}

async function odsCellImages(cell, grid, row, column, rowRepeat, columnRepeat) {
  for (const picture of odsPictures(cell)) {
    for (let y = row; y < Math.min(row + rowRepeat, MAX_ROWS); y++) {
      for (let x = column; x < Math.min(column + columnRepeat, MAX_COLUMNS); x++) {
        if (!await grid.image(y, x, picture)) return
      }
    }
    if (row + rowRepeat > MAX_ROWS || column + columnRepeat > MAX_COLUMNS) grid.limit()
  }
}

async function odsSheet(sheet, grid, name) {
  let rowNumber = 0
  for (const row of odsRows(sheet)) {
    const rowRepeat = repeatOf(row, 'number-rows-repeated')
    let column = 0
    for (const cell of elements(row)) {
      if (cell.localName !== 'table-cell' && cell.localName !== 'covered-table-cell') continue
      const columnRepeat = repeatOf(cell, 'number-columns-repeated')
      const value = odsValue(cell)
      const links = descendants(cell, 'a').map(link => attr(link, 'href')).filter(url => url.length <= 4096 && /^https?:\/\//i.test(url))
      // Applications can store unused rows or columns as very large runs of empty cells.
      // Keep their coordinates for later values without allocating the empty runs.
      if (value || links.length) {
        const endRow = Math.min(rowNumber + rowRepeat, MAX_ROWS)
        const endColumn = Math.min(column + columnRepeat, MAX_COLUMNS)
        for (let y = rowNumber; y < endRow; y++) {
          for (let x = column; x < endColumn; x++) {
            grid.set(y, x, value)
            for (const url of links) {
              if (!grid.link(y, x, url)) break
            }
          }
        }
        if (rowNumber + rowRepeat > MAX_ROWS || column + columnRepeat > MAX_COLUMNS) grid.limit()
      }
      if (child(cell, 'frame') || child(cell, 'p')) await odsCellImages(cell, grid, rowNumber, column, rowRepeat, columnRepeat)
      column = Math.min(Number.MAX_SAFE_INTEGER, column + columnRepeat)
    }
    rowNumber = Math.min(Number.MAX_SAFE_INTEGER, rowNumber + rowRepeat)
  }
  for (const picture of odsPictures(child(sheet, 'shapes'))) await grid.image(picture.row, picture.column, picture)
  return grid.result(name)
}

async function odsSheets(archive, makeGrid) {
  const root = (await archive.xml('content.xml'))?.documentElement
  const document = child(child(root, 'body'), 'spreadsheet')
  if (!document) throw new Error('Invalid OpenDocument spreadsheet')
  const definitions = elements(document, 'table')
  const sheets = []
  for (const sheet of definitions.slice(0, MAX_SHEETS)) {
    sheets.push(await odsSheet(sheet, makeGrid(), sheetName(attr(sheet, 'name'), sheets.length)))
  }
  return { sheets, truncated: definitions.length > MAX_SHEETS }
}

async function readSheets(format, archive) {
  const budget = { cells: MAX_WORKBOOK_CELLS, text: MAX_WORKBOOK_TEXT }
  const readImage = createImageReader(archive)
  const makeGrid = () => createGrid(budget, readImage)
  const { sheets, truncated } = await (format === 'ods' ? odsSheets(archive, makeGrid) : xlsxSheets(archive, makeGrid))
  return { kind: 'spreadsheet', sheets, ...(truncated ? { truncated: true } : {}) }
}

module.exports = { readSheets }
