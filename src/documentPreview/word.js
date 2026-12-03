'use strict'

const path = require('node:path').posix
const { attr, child, descendants, elements, resolvePart, text } = require('./xml')
const { rasterImageMime } = require('./images')

const MAX_BLOCKS = 800
const MAX_CHARACTERS = 160_000
const MAX_RUNS = 1200
const MAX_ROWS = 100
const MAX_COLUMNS = 32
const MAX_IMAGES = 20
const MAX_IMAGE_BYTES = 3 * 1024 * 1024
const MAX_ALL_IMAGES_BYTES = 6 * 1024 * 1024
const MAX_SECTIONS = 48

function makePreview() {
  const blocks = []
  let truncated = false
  let characters = MAX_CHARACTERS
  let imageBytes = MAX_ALL_IMAGES_BYTES
  let images = MAX_IMAGES
  const full = () => blocks.length >= MAX_BLOCKS || characters <= 0
  function bounded(items, limit) {
    if (items.length <= limit) return items
    truncated = true
    return items.slice(0, limit)
  }
  function copyText(value) {
    const cap = Math.min(value.length, characters)
    const length = /[\uD800-\uDBFF]/.test(value.charAt(cap - 1)) && cap < value.length ? cap - 1 : cap
    if (length !== value.length) truncated = true
    characters -= cap
    return value.slice(0, length)
  }
  function add(block) {
    if (blocks.length >= MAX_BLOCKS) truncated = true
    else blocks.push(block)
  }
  return {
    full,
    bounded,
    omit() { truncated = true },
    finish() { return { kind: 'document', blocks, ...(truncated && { truncated: true }) } },
    paragraph(runs, heading) {
      add({
        kind: 'paragraph',
        runs: bounded(runs, MAX_RUNS).map(run => ({ ...run, text: copyText(run.text) })),
        ...(heading && { heading })
      })
    },
    table(rows, pictures = []) {
      if (!rows.length) return
      add({ kind: 'table', rows: bounded(rows, MAX_ROWS).map(row => bounded(row, MAX_COLUMNS).map(copyText)),
        ...(pictures.length && { images: pictures }) })
    },
    async image(read, alt, show = picture => add({ kind: 'image', ...picture })) {
      if (images === 0 || imageBytes === 0) { truncated = true; return }
      let bytes
      try {
        bytes = await read(Math.min(MAX_IMAGE_BYTES, imageBytes))
      } catch (error) {
        if (!/preview limit|larger than/i.test(error?.message ?? '')) throw error
        truncated = true
        return
      }
      if (!bytes) return
      const mime = rasterImageMime(bytes)
      if (!mime) { truncated = true; return }
      imageBytes -= bytes.length
      images--
      show({ mime, bytes: Uint8Array.from(bytes), ...(alt && { alt: copyText(alt) }) })
    }
  }
}

function* walk(root, open) {
  const pending = elements(root).reverse()
  while (pending.length) {
    const node = pending.pop()
    if (!open(node)) {
      yield node
      continue
    }
    for (let child = node.lastChild; child; child = child.previousSibling) {
      if (child.nodeType === 1) pending.push(child)
    }
  }
}

function positive(value, fallback = 1) {
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 ? number : fallback
}

function repeated(value, count, available, output) {
  if (count > available) output.omit()
  return Array(Math.min(count, available)).fill(value)
}

function headingLevel(value) {
  return Number(/^(?:heading|제목|개요)[ _-]*([1-6])$/i.exec(value)?.[1]) || undefined
}

/** Keeps tables and pictures in their document order even when anchored inside a paragraph. */
function paragraphWriter(output, heading, prefix = '') {
  let runs = prefix ? [{ text: prefix }] : []
  let content = false
  return {
    run(run) { if (run.text) runs.push(run) },
    flush() {
      if (runs.length > 0) output.paragraph(runs, heading)
      runs = []
      content = true
    },
    end() {
      if (runs.length > 0 || !content) output.paragraph(runs, heading)
    }
  }
}

function wordTextPart(part) {
  switch (part.localName) {
    case 't': return text(part)
    case 'tab': return '\t'
    case 'br':
    case 'cr': return '\n'
    case 'noBreakHyphen': return '\u2011'
    default: return ''
  }
}

function wordStyle(properties, name) {
  const property = child(properties, name)
  if (!property) return undefined
  return !/^(?:0|false|off|none)$/i.test(attr(property, 'val'))
}

function wordCellText(cell) {
  return descendants(cell, 'p').map(paragraph =>
    [...walk(paragraph, node => WORD_INLINE.has(node.localName))]
      .filter(node => node.localName === 'r').flatMap(node => elements(node).map(wordTextPart)).join('')
  ).join('\n')
}

async function cellPictures(output, pictures, archive, references, row, column) {
  for (const { part, alt } of references) {
    await output.image(limit => archive.bytes(part, limit), alt.slice(0, 200), image => pictures.push({ row, column, ...image }))
  }
}

function* wordPictures(node, images) {
  const properties = descendants(node, 'docPr')[0]
  const alt = attr(properties, 'descr') || attr(properties, 'title')
  for (const image of [...descendants(node, 'blip'), ...descendants(node, 'imagedata')]) {
    const part = images.get(attr(image, 'embed') || attr(image, 'id'))
    if (part) yield { part, alt }
  }
}

function* wordCellPictures(cell, images) {
  for (const paragraph of descendants(cell, 'p')) {
    for (const run of walk(paragraph, node => WORD_INLINE.has(node.localName))) {
      if (run.localName !== 'r') continue
      for (const part of elements(run)) {
        if (part.localName === 'drawing' || part.localName === 'pict') yield* wordPictures(part, images)
      }
    }
  }
}

const WORD_INLINE = new Set(['hyperlink', 'ins', 'moveTo', 'sdt', 'sdtContent', 'smartTag', 'customXml', 'fldSimple'])
const WORD_BLOCK_WRAPPERS = new Set(['sdt', 'sdtContent', 'ins', 'moveTo', 'customXml'])
const WORD_NS = /^http:\/\/(?:schemas\.openxmlformats\.org\/wordprocessingml\/2006|purl\.oclc\.org\/ooxml\/wordprocessingml)\/main$/

async function readDocx(archive, output) {
  const root = (await archive.xml('_rels/.rels'))?.documentElement
  const main = elements(root, 'Relationship').find(node => attr(node, 'Type').endsWith('/officeDocument'))
  const mainPart = main
    ? (attr(main, 'TargetMode').toLowerCase() !== 'external' ? resolvePart('', attr(main, 'Target')) : null)
    : 'word/document.xml'
  if (!mainPart) throw new Error('Invalid DOCX document relationship')
  const document = (await archive.xml(mainPart))?.documentElement
  const body = child(document, 'body')
  if (document?.localName !== 'document' || !WORD_NS.test(document.namespaceURI ?? '') || !body) throw new Error('Missing DOCX document body')
  const parent = path.dirname(mainPart)
  const relationsPart = path.join(parent, '_rels', path.basename(mainPart) + '.rels')
  const relations = elements((await archive.xml(relationsPart))?.documentElement, 'Relationship')
    .filter(node => attr(node, 'TargetMode').toLowerCase() !== 'external')
  const styleLink = relations.find(node => attr(node, 'Type').endsWith('/styles'))
  const stylesPart = styleLink ? resolvePart(mainPart, attr(styleLink, 'Target')) : path.join(parent, 'styles.xml')
  const styles = new Map(descendants(stylesPart ? await archive.xml(stylesPart) : null, 'style').map(node => [attr(node, 'styleId'), node]))
  const images = new Map(relations.filter(node => attr(node, 'Type').endsWith('/image'))
    .map(node => [attr(node, 'Id'), resolvePart(mainPart, attr(node, 'Target'))]))

  for (const node of walk(body, element => WORD_BLOCK_WRAPPERS.has(element.localName))) {
    if (output.full()) { output.omit(); break }
    if (node.localName === 'tbl') {
      const rows = []
      const pictures = []
      for (const row of output.bounded(elements(node, 'tr'), MAX_ROWS)) {
        const cells = []
        for (const cell of elements(row, 'tc')) {
          if (cells.length === MAX_COLUMNS) { output.omit(); break }
          await cellPictures(output, pictures, archive, wordCellPictures(cell, images), rows.length, cells.length)
          cells.push(wordCellText(cell))
          cells.push(...repeated('', positive(attr(child(child(cell, 'tcPr'), 'gridSpan'), 'val')) - 1, MAX_COLUMNS - cells.length, output))
        }
        rows.push(cells)
      }
      output.table(rows, pictures)
    }
    if (node.localName !== 'p') continue
    const properties = child(node, 'pPr')
    const styleId = attr(child(properties, 'pStyle'), 'val')
    const style = styles.get(styleId)
    const heading = headingLevel(styleId) ?? headingLevel(attr(child(style, 'name'), 'val'))
    const paragraph = paragraphWriter(output, heading, child(properties, 'numPr') ? '• ' : '')
    const inherited = child(style, 'rPr')
    for (const run of walk(node, element => WORD_INLINE.has(element.localName))) {
      if (run.localName !== 'r') continue
      const format = child(run, 'rPr')
      const style = child(styles.get(attr(child(format, 'rStyle'), 'val')), 'rPr')
      const options = {
        ...(wordStyle(format, 'b') ?? wordStyle(style, 'b') ?? wordStyle(inherited, 'b') ? { bold: true } : {}),
        ...(wordStyle(format, 'i') ?? wordStyle(style, 'i') ?? wordStyle(inherited, 'i') ? { italic: true } : {}),
        ...(wordStyle(format, 'u') ?? wordStyle(style, 'u') ?? wordStyle(inherited, 'u') ? { underline: true } : {})
      }
      for (const part of elements(run)) {
        if (part.localName === 'drawing' || part.localName === 'pict') {
          for (const { part: image, alt } of wordPictures(part, images)) {
            paragraph.flush()
            await output.image(limit => archive.bytes(image, limit), alt)
          }
          continue
        }
        const value = wordTextPart(part)
        if (value) paragraph.run({ text: value, ...options })
      }
    }
    paragraph.end()
  }
}

function hwpxText(node) {
  let value = ''
  for (let part = node.firstChild; part; part = part.nextSibling) {
    if (part.nodeType === 3 || part.nodeType === 4) value += part.nodeValue ?? ''
    else if (part.localName === 'lineBreak') value += '\n'
    else if (part.localName === 'tab') value += '\t'
    else if (part.localName === 'nbSpace' || part.localName === 'fwSpace') value += ' '
  }
  return value
}

function hwpxPath(known, target) {
  const absolute = resolvePart('', `/${target}`)
  return known.has(absolute) ? absolute : resolvePart('Contents/content.hpf', target)
}

async function hwpxTable(node, output, archive, picturesIn) {
  const rows = []
  const pictures = []
  for (const row of output.bounded(elements(node, 'tr'), MAX_ROWS)) {
    const cells = []
    for (const cell of elements(row, 'tc')) {
      if (cells.length >= MAX_COLUMNS) { output.omit(); break }
      await cellPictures(output, pictures, archive, picturesIn(cell), rows.length, cells.length)
      const paragraphs = descendants(cell, 'p')
      cells.push(paragraphs.map(paragraph =>
        elements(paragraph, 'run').flatMap(run => elements(run, 't').map(hwpxText)).join('')
      ).join('\n'))
      cells.push(...repeated('', positive(attr(child(cell, 'cellSpan'), 'colSpan')) - 1, MAX_COLUMNS - cells.length, output))
    }
    rows.push(cells)
  }
  output.table(rows, pictures)
}

async function readHwpx(archive, output) {
  const known = new Set(archive.names)
  const manifest = await archive.xml('Contents/content.hpf')
  const items = new Map(descendants(manifest, 'item').map(node => [attr(node, 'id'), hwpxPath(known, attr(node, 'href'))]))
  function* picturesIn(node) {
    for (const picture of node.localName === 'pic' ? [node] : descendants(node, 'pic')) {
      const ref = attr(descendants(picture, 'img')[0], 'binaryItemIDRef')
      if (!ref) continue
      const part = items.get(ref) ?? archive.names.find(name => name.startsWith(`BinData/${ref}.`))
      if (part) yield { part, alt: text(child(picture, 'shapeComment')) }
    }
  }
  const sections = manifest
    ? descendants(manifest, 'itemref').map(node => items.get(attr(node, 'idref')))
      .filter(name => /^Contents\/section[^/]*\.xml$/i.test(name ?? '') && known.has(name))
    : []
  if (!sections.length) {
    sections.push(...archive.names.filter(name => /^Contents\/section\d+\.xml$/i.test(name)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })))
  }
  if (!sections.length) throw new Error('Missing HWPX document sections')
  const header = await archive.xml('Contents/header.xml')
  const styles = new Map(descendants(header, 'style').map(node => [attr(node, 'id'), node]))
  const characters = new Map(descendants(header, 'charPr').map(node => [attr(node, 'id'), node]))
  const properties = new Map(descendants(header, 'paraPr').map(node => [attr(node, 'id'), node]))
  for (const name of output.bounded(sections, MAX_SECTIONS)) {
    const section = (await archive.xml(name))?.documentElement
    if (!section || section.localName !== 'sec' || !/hancom\.co\.kr\/hwpml\/\d+\/section$|owpml\.org\/owpml\/\d+\/section$/i.test(section.namespaceURI ?? '')) {
      throw new Error('Invalid HWPX section')
    }
    for (const node of elements(section, 'p')) {
      if (output.full()) { output.omit(); return }
      const style = styles.get(attr(node, 'styleIDRef'))
      const outline = child(properties.get(attr(node, 'paraPrIDRef')), 'heading')
      const level = attr(outline, 'type') === 'OUTLINE' ? Math.min(6, Number(attr(outline, 'level')) + 1) : undefined
      const heading = headingLevel(attr(style, 'engName')) ?? headingLevel(attr(style, 'name')) ?? level
      const paragraph = paragraphWriter(output, heading, attr(outline, 'type') === 'BULLET' ? '• ' : '')
      for (const run of elements(node, 'run')) {
        const character = characters.get(attr(run, 'charPrIDRef'))
        const format = {
          ...(child(character, 'bold') || attr(character, 'bold') === '1' ? { bold: true } : {}),
          ...(child(character, 'italic') || attr(character, 'italic') === '1' ? { italic: true } : {}),
          ...(child(character, 'underline') && attr(child(character, 'underline'), 'type') !== 'NONE' ? { underline: true } : {})
        }
        for (const part of walk(run, element => element.localName === 'ctrl')) {
          if (part.localName === 't') paragraph.run({ text: hwpxText(part), ...format })
          if (part.localName === 'tbl') {
            paragraph.flush()
            await hwpxTable(part, output, archive, picturesIn)
          }
          if (part.localName === 'pic') {
            for (const { part: image, alt } of picturesIn(part)) {
              paragraph.flush()
              await output.image(limit => archive.bytes(image, limit), alt)
            }
          }
        }
      }
      paragraph.end()
    }
  }
}

function* odtInline(node, inherited = {}, styles = new Map(), depth = 0) {
  if (depth > 60) return
  const properties = styles.get(attr(node, 'style-name'))
  const format = { ...inherited, ...properties }
  for (let part = node.firstChild; part; part = part.nextSibling) {
    if (part.nodeType === 3 || part.nodeType === 4) yield { text: part.nodeValue ?? '', ...format }
    else if (part.localName === 's') yield { text: ' '.repeat(Math.min(128, positive(attr(part, 'c')))), ...format }
    else if (part.localName === 'tab') yield { text: '\t', ...format }
    else if (part.localName === 'line-break') yield { text: '\n', ...format }
    else if (part.localName === 'frame') yield { frame: part }
    else if (part.localName === 'span' || part.localName === 'a') yield* odtInline(part, format, styles, depth + 1)
  }
}

function odtPicture(frame, archive) {
  const part = resolvePart('content.xml', attr(child(frame, 'image'), 'href'))
  return part && archive.names.includes(part) ? { part, alt: text(child(frame, 'desc')) || text(child(frame, 'title')) } : null
}

async function odtTable(table, output, archive) {
  const rows = []
  const pictures = []
  for (const row of walk(table, node => ['table-rows', 'table-header-rows', 'table-row-group'].includes(node.localName))) {
    if (row.localName !== 'table-row') continue
    if (rows.length >= MAX_ROWS) { output.omit(); break }
    const cells = []
    const images = new Map()
    for (const cell of elements(row)) {
      if (cell.localName !== 'table-cell' && cell.localName !== 'covered-table-cell') continue
      if (cells.length >= MAX_COLUMNS) { output.omit(); break }
      const value = elements(cell, 'p').map(p => [...odtInline(p)].map(run => run.text ?? '').join('')).join('\n')
      const values = repeated(value, positive(attr(cell, 'number-columns-repeated')), MAX_COLUMNS - cells.length, output)
      const refs = descendants(cell, 'frame').map(frame => odtPicture(frame, archive)).filter(Boolean)
      if (refs.length) for (let offset = 0; offset < values.length; offset++) images.set(cells.length + offset, refs)
      cells.push(...values)
    }
    const repeatedRows = repeated(cells, positive(attr(row, 'number-rows-repeated')), MAX_ROWS - rows.length, output)
    for (const repeatedRow of repeatedRows) {
      for (const [column, refs] of images) await cellPictures(output, pictures, archive, refs, rows.length, column)
      rows.push(repeatedRow)
    }
  }
  output.table(rows, pictures)
}

async function readOdt(archive, output) {
  const document = await archive.xml('content.xml')
  const body = child(child(document?.documentElement, 'body'), 'text')
  if (body?.namespaceURI !== 'urn:oasis:names:tc:opendocument:xmlns:office:1.0') throw new Error('Missing ODT document body')
  const styles = new Map()
  for (const item of [await archive.xml('styles.xml'), document]) {
    for (const style of descendants(item, 'style')) {
      const properties = child(style, 'text-properties')
      const bold = attr(properties, 'font-weight')
      const italic = attr(properties, 'font-style')
      const underline = attr(properties, 'text-underline-style')
      styles.set(attr(style, 'name'), {
        ...(bold ? { bold: bold === 'bold' || Number(bold) >= 600 } : {}),
        ...(italic ? { italic: italic === 'italic' || italic === 'oblique' } : {}),
        ...(underline ? { underline: underline !== 'none' } : {})
      })
    }
  }
  const wrappers = new Set(['section', 'list', 'list-item', 'list-header', 'numbered-paragraph'])
  for (const node of walk(body, element => wrappers.has(element.localName))) {
    if (output.full()) { output.omit(); break }
    if (node.localName === 'table') await odtTable(node, output, archive)
    if (node.localName !== 'p' && node.localName !== 'h' && node.localName !== 'frame') continue
    const heading = node.localName === 'h' ? Math.min(6, positive(attr(node, 'outline-level'))) : undefined
    const paragraph = paragraphWriter(output, heading, node.parentNode?.localName === 'list-item' ? '• ' : '')
    const inlines = node.localName === 'frame' ? [{ frame: node }] : odtInline(node, {}, styles)
    for (const run of inlines) {
      if (!run.frame) { paragraph.run(run); continue }
      const picture = odtPicture(run.frame, archive)
      if (!picture) continue
      paragraph.flush()
      await output.image(limit => archive.bytes(picture.part, limit), picture.alt)
    }
    paragraph.end()
  }
}

async function readWord(format, archive, bytes) {
  const preview = makePreview()
  switch (format) {
    case 'docx': await readDocx(archive, preview); break
    case 'hwpx': await readHwpx(archive, preview); break
    case 'odt': await readOdt(archive, preview); break
    case 'hwp': await require('./hwp5').readHwp5(bytes, preview); break
    case 'rtf': require('./rtf').readRtf(bytes, preview); break
    default: throw new Error('Unsupported word document')
  }
  return preview.finish()
}

module.exports = { readWord }
