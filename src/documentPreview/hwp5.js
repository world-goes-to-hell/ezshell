'use strict'

const { inflateRawSync } = require('node:zlib')
const cfb = require('cfb')

const SIGNATURE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
const PART_LIMIT = 8 * 1024 * 1024
const TOTAL_LIMIT = 32 * 1024 * 1024
const MAX_SECTIONS = 48
const MAX_ROWS = 100
const MAX_COLUMNS = 32
const MAX_RECORDS = 80_000
const MAX_PARAGRAPH_UNITS = 160_000

const BINARY_DATA = 18
const CHAR_SHAPE = 21
const PARA_HEADER = 66
const PARA_TEXT = 67
const PARA_CHAR_SHAPE = 68
const CTRL_HEADER = 71
const LIST_HEADER = 72
const TABLE = 77
const PICTURE = 85

function* records(stream) {
  let offset = 0
  let count = 0
  while (offset < stream.length) {
    if (++count > MAX_RECORDS) throw new Error('HWP preview limit')
    if (offset + 4 > stream.length) throw new Error('Invalid HWP record header')
    const header = stream.readUInt32LE(offset)
    let length = header >>> 20
    offset += 4
    if (length === 0xfff) {
      if (offset + 4 > stream.length) throw new Error('Invalid HWP record length')
      length = stream.readUInt32LE(offset)
      offset += 4
    }
    if (offset + length > stream.length) throw new Error('Incomplete HWP record')
    yield { tag: header & 0x3ff, level: (header >>> 10) & 0x3ff, data: stream.subarray(offset, offset + length) }
    offset += length
  }
}

function inflate(bytes, limit) {
  try {
    return inflateRawSync(bytes, { maxOutputLength: limit })
  } catch (error) {
    if (error.code === 'ERR_BUFFER_TOO_LARGE') throw new Error('HWP preview limit', { cause: error })
    throw error
  }
}

function imageData(bytes, compressed, limit, output) {
  if (compressed) {
    try {
      return inflate(bytes, limit)
    } catch (error) {
      if (/preview limit/.test(error.message)) throw error
      output.omit()
      return null
    }
  }
  if (bytes.length > limit) throw new Error('HWP image larger than preview limit')
  return bytes
}

function paragraphRuns(data, changes, styles, output) {
  const runs = []
  let shape, value = '', next = 0
  const length = Math.min(data.length, MAX_PARAGRAPH_UNITS * 2)
  if (length < data.length) output.omit()
  function flush() {
    if (!value) return
    runs.push({ text: value, ...shape })
    value = ''
  }
  for (let offset = 0; offset + 1 < length;) {
    while (next + 8 <= (changes?.length ?? 0) && changes.readUInt32LE(next) <= offset / 2) {
      flush()
      shape = styles[changes.readUInt32LE(next + 4)]
      next += 8
    }
    const code = data.readUInt16LE(offset)
    const longControl = (code >= 1 && code <= 9) || code === 11 || code === 12 || (code >= 14 && code <= 23)
    if (code >= 32) value += String.fromCharCode(code)
    else if (code === 9) value += '\t'
    else if (code === 10) value += '\n'
    else if (code === 24) value += '\u2010'
    else if (code === 30 || code === 31) value += ' '
    offset += longControl ? 16 : 2
  }
  flush()
  return runs
}

function readDocInfo(documentInfo, open, compressed) {
  const styles = []
  const binaries = []
  for (const { tag, data } of records(documentInfo ? open(documentInfo) : Buffer.alloc(0))) {
    if (tag === BINARY_DATA) {
      const flags = data.length >= 2 ? data.readUInt16LE(0) : 0
      const compression = flags & 0x30
      binaries.push((flags & 15) === 1 && data.length >= 4 ? {
        storageId: data.readUInt16LE(2),
        compressed: compression === 0x10 || (compression === 0 && compressed)
      } : null)
    }
    if (tag !== CHAR_SHAPE) continue
    const flags = data.length >= 50 ? data.readUInt32LE(46) : 0
    styles.push({
      ...(flags & 1 ? { italic: true } : {}),
      ...(flags & 2 ? { bold: true } : {}),
      ...(flags & 12 ? { underline: true } : {})
    })
  }
  return { styles, binaries }
}

function tableOf(controlLevel, data, output) {
  const height = data.readUInt16LE(4)
  const width = data.readUInt16LE(6)
  if (height > MAX_ROWS || width > MAX_COLUMNS) output.omit()
  const rows = Array.from({ length: Math.min(MAX_ROWS, height) }, () => Array(Math.min(MAX_COLUMNS, width)).fill(''))
  return { controlLevel, rows, width, height, cell: null, images: [] }
}

function tableCell(table, data) {
  // Some writers put two reserved bytes at the end of the ordinary six-byte list header.
  if (data.length < 32) return null
  const offset = data.length >= 34 ? 8 : 6
  const column = data.readUInt16LE(offset)
  const row = data.readUInt16LE(offset + 2)
  return row < table.rows.length && column < table.rows[row].length ? { row, column } : null
}

async function readSection(stream, styles, readPicture, output) {
  let tableControl = null
  let table = null
  let paragraph = null
  function flushParagraph() {
    if (!paragraph?.data) { paragraph = null; return }
    const runs = paragraphRuns(paragraph.data, paragraph.changes, styles, output)
    if (paragraph.cell && table) {
      const { row, column } = paragraph.cell
      const previous = table.rows[row][column]
      table.rows[row][column] = (previous ? previous + '\n' : '') + runs.map(run => run.text).join('')
    } else if (paragraph.level === 0 && (runs.length || paragraph.data.length === 2)) {
      output.paragraph(runs)
    }
    paragraph = null
  }
  function flushTable() {
    if (table) output.table(table.rows, table.images)
    table = null
    tableControl = null
  }
  for (const { tag, level, data } of records(stream)) {
    if (output.full()) { output.omit(); return }
    if (tag !== PARA_TEXT && tag !== PARA_CHAR_SHAPE) flushParagraph()
    if (tableControl !== null && level <= tableControl) flushTable()
    if (tag === PARA_HEADER) paragraph = { level, cell: table && table.controlLevel + 1 === level ? table.cell : null }
    if (tag === PARA_TEXT && paragraph?.level === level - 1) paragraph.data = data
    if (tag === PARA_CHAR_SHAPE && paragraph?.level === level - 1) paragraph.changes = data
    if (tag === CTRL_HEADER && !table && level === 1 && data.toString('ascii', 0, 4) === ' lbt') tableControl = level
    if (tag === TABLE && tableControl === level - 1 && !table && data.length >= 8) table = tableOf(tableControl, data, output)
    if (tag === LIST_HEADER && table && table.controlLevel === level - 1) table.cell = tableCell(table, data)
    // Shape-picture payload: border, points, clip (60 bytes), margins (8), picture effects (3), ID (2).
    if (tag === PICTURE && data.length >= 73) {
      const image = readPicture(data.readUInt16LE(71))
      if (image) {
        const cell = table?.cell
        const images = table?.images
        await output.image(limit => imageData(image.bytes, image.compressed, limit, output), undefined,
          cell && images ? picture => images.push({ ...cell, ...picture }) : undefined)
      }
    }
  }
  flushParagraph()
  flushTable()
}

/** HWP 5.x CFB container and the BodyText records described in Hancom's HWP 5.0 file format. */
async function readHwp5(bytes, output) {
  if (!bytes.subarray(0, SIGNATURE.length).equals(SIGNATURE)) throw new Error('Invalid HWP container')
  const file = cfb.read(bytes, { type: 'buffer' })
  const header = cfb.find(file, '/FileHeader')?.content
  if (!header || header.length < 40 || header.toString('ascii', 0, 17) !== 'HWP Document File' || header[35] !== 5) {
    throw new Error('Unsupported HWP version')
  }
  const flags = header.readUInt32LE(36)
  if (flags & 0x16) throw new Error('Protected HWP document')
  const compressed = Boolean(flags & 1)
  let remaining = TOTAL_LIMIT
  function open(part) {
    const limit = Math.min(remaining, PART_LIMIT)
    if (part.length > PART_LIMIT || limit <= 0) throw new Error('HWP preview limit')
    const data = compressed ? inflate(part, limit) : part
    if (data.length > limit) throw new Error('HWP preview limit')
    remaining -= data.length
    return data
  }
  const { styles, binaries } = readDocInfo(cfb.find(file, '/DocInfo')?.content, open, compressed)
  const root = file.FullPaths[0]?.length ?? 0
  const sections = []
  const images = new Map()
  for (let index = 0; index < file.FullPaths.length; index++) {
    const entry = file.FullPaths[index].slice(root)
    if (/^BodyText\/Section\d+$/i.test(entry)) {
      sections.push({ order: Number(entry.slice(16)), bytes: file.FileIndex[index].content })
    }
    const image = /^BinData\/BIN([0-9a-f]{4})\.(?:png|jpe?g|gif|webp)$/i.exec(entry)
    if (image && file.FileIndex[index].content) images.set(Number.parseInt(image[1], 16), file.FileIndex[index].content)
  }
  if (!sections.length) throw new Error('Missing HWP section stream')
  function readPicture(index) {
    const item = binaries.length ? binaries[index - 1] : { storageId: index, compressed }
    const bytes = item && images.get(item.storageId)
    return bytes ? { bytes, compressed: item.compressed } : null
  }
  sections.sort((a, b) => a.order - b.order)
  for (const section of output.bounded(sections, MAX_SECTIONS)) {
    if (output.full()) { output.omit(); return }
    if (section.bytes) await readSection(open(section.bytes), styles, readPicture, output)
  }
}

module.exports = { readHwp5 }
