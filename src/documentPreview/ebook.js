'use strict'

const { DOMParser } = require('@xmldom/xmldom')
const { attr, child, elements, resolvePart } = require('./xml')

const OCF = 'urn:oasis:names:tc:opendocument:xmlns:container'
const OPF = 'http://www.idpf.org/2007/opf'
const XHTML = 'http://www.w3.org/1999/xhtml'
const SVG = 'http://www.w3.org/2000/svg'
const XMLENC = 'http://www.w3.org/2001/04/xmlenc#'
const FONT_OBFUSCATION = 'http://www.idpf.org/2008/embedding'
const ADOBE_OBFUSCATION = 'http://ns.adobe.com/pdf/enc#RC'
const CHAPTER_TYPE = 'application/xhtml+xml'
const MAX_CHAPTERS = 48
const MAX_CHAPTER_BYTES = 4 * 1024 * 1024
const MAX_BLOCKS = 800
const MAX_CHARACTERS = 160_000
const MAX_NODES = 80_000
const MAX_DEPTH = 64
const MAX_RUNS = 1200
const MAX_ROWS = 100
const MAX_COLUMNS = 32
const MAX_IMAGES = 20
const MAX_IMAGE_BYTES = 3 * 1024 * 1024
const MAX_TOTAL_IMAGE_BYTES = 6 * 1024 * 1024

const BOLD = 1, ITALIC = 2, UNDERLINE = 4
const STYLES = new Map([['b', BOLD], ['strong', BOLD], ['em', ITALIC], ['i', ITALIC], ['u', UNDERLINE]])
const BLOCK = new Set('address article aside blockquote caption dd div dl dt figcaption figure footer header li main nav ol p pre section ul'.split(' '))
const INLINE = new Set('a abbr b bdi bdo cite code del dfn em i ins kbd mark picture q rp rt ruby s samp small span strong sub sup time u var wbr'.split(' '))
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const FONT_TYPES = /^(?:font\/(?:ttf|otf|woff2?)|application\/(?:font-(?:sfnt|woff)|(?:x-)?font-(?:ttf|otf)|vnd\.ms-opentype))$/
const SPACE = /[\t\r\n\f ]+/g
const SIMPLE_DOCTYPE = /^(\s*(?:<\?xml\s[^?]*\?>\s*)?(?:<!--(?:(?!-->)[\s\S])*-->\s*)*)<!DOCTYPE\s+html(?:\s+PUBLIC\s+(['"])-\/\/W3C\/\/DTD XHTML (?:1\.0 (?:Strict|Transitional|Frameset)|1\.1)\/\/EN\2\s+(['"])https?:\/\/www\.w3\.org\/TR\/(?:xhtml1\/DTD\/xhtml1-(?:strict|transitional|frameset)\.dtd|xhtml11\/DTD\/xhtml11\.dtd)\3)?\s*>/i

function hasName(node, name, namespace) {
  return node?.localName === name && node.namespaceURI === namespace
}

function readChapter(bytes) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
  // Legacy XHTML can declare a standard DTD. Drop that declaration and use only the parser's built-in entity names.
  const source = new TextDecoder(encoding, { fatal: true }).decode(bytes).replace(SIMPLE_DOCTYPE, '$1')
  if (/<!\s*(?:doctype|entity)\b/i.test(source)) throw new Error('EPUB XML declarations are not supported')
  const reject = () => { throw new Error('Invalid EPUB chapter XML') }
  const doc = new DOMParser({ errorHandler: { warning: reject, error: reject, fatalError: reject } })
    .parseFromString(source, 'text/html')
  const root = doc?.documentElement
  const body = child(root, 'body')
  if (!hasName(root, 'html', XHTML) || !hasName(body, 'body', XHTML)) throw new Error('Missing EPUB chapter body')
  return { body, title: child(child(root, 'head'), 'title') }
}

async function readPackage(archive) {
  const mimetype = await archive.bytes('mimetype', 64)
  if (mimetype?.toString('utf8') !== 'application/epub+zip') throw new Error('Invalid EPUB media type')
  const container = (await archive.xml('META-INF/container.xml'))?.documentElement
  if (!hasName(container, 'container', OCF)) throw new Error('Invalid EPUB container')
  const rootfile = child(child(container, 'rootfiles'), 'rootfile')
  const rootHref = attr(rootfile, 'full-path')
  const packageName = rootHref.startsWith('/') ? null : resolvePart('', rootHref)
  if (!hasName(rootfile, 'rootfile', OCF) || attr(rootfile, 'media-type') !== 'application/oebps-package+xml' ||
      !packageName) throw new Error('Invalid EPUB package path')
  const packageRoot = (await archive.xml(packageName))?.documentElement
  if (!hasName(packageRoot, 'package', OPF)) throw new Error('Invalid EPUB package')
  const manifest = new Map()
  const resources = new Map()
  for (const item of elements(child(packageRoot, 'manifest'), 'item')) {
    if (!hasName(item, 'item', OPF)) continue
    const id = attr(item, 'id'), href = attr(item, 'href'), type = attr(item, 'media-type')
    if (!id || !href || !type || manifest.has(id)) throw new Error('Invalid EPUB manifest item')
    const part = resolvePart(packageName, href)
    if (part && resources.has(part)) throw new Error('Duplicate EPUB manifest resource')
    manifest.set(id, { part, type, fallback: attr(item, 'fallback') })
    if (part) resources.set(part, type)
  }
  const spine = elements(child(packageRoot, 'spine'), 'itemref').filter(item => hasName(item, 'itemref', OPF))
  if (!spine.length) throw new Error('Missing EPUB reading order')
  return { manifest, resources, spine }
}

async function checkProtection(archive, resources, names) {
  if (names.has('META-INF/license.lcpl')) throw new Error('DRM-protected EPUB is not supported')
  if (!names.has('META-INF/encryption.xml')) return
  const root = (await archive.xml('META-INF/encryption.xml'))?.documentElement
  const entries = elements(root)
  if (!hasName(root, 'encryption', OCF) || entries.length === 0) throw new Error('Invalid EPUB encryption metadata')
  for (const entry of entries) {
    const method = child(entry, 'EncryptionMethod')
    const reference = child(child(entry, 'CipherData'), 'CipherReference')
    const algorithm = attr(method, 'Algorithm')
    const part = resolvePart('', attr(reference, 'URI'))
    // Obfuscated fonts are unused by the preview. Reject all other encryption without reading the protected parts.
    if (!hasName(entry, 'EncryptedData', XMLENC) || !hasName(method, 'EncryptionMethod', XMLENC) ||
        !hasName(reference, 'CipherReference', XMLENC) ||
        (algorithm !== FONT_OBFUSCATION && algorithm !== ADOBE_OBFUSCATION) || !names.has(part) ||
        !FONT_TYPES.test(resources.get(part) ?? '')) throw new Error('DRM-protected EPUB is not supported')
  }
}

function chapterPart(manifest, id) {
  const seen = new Set()
  let entry = manifest.get(id)
  if (!entry) throw new Error('Unknown EPUB spine item')
  while (entry) {
    if (entry.type === CHAPTER_TYPE && entry.part) return entry.part
    if (!entry.fallback) return null
    if (seen.has(entry.fallback)) throw new Error('Cyclic EPUB manifest fallback')
    seen.add(entry.fallback)
    entry = manifest.get(entry.fallback)
  }
  throw new Error('Unknown EPUB manifest fallback')
}

function createPreview() {
  const blocks = []
  let truncated = false, characters = MAX_CHARACTERS, nodes = MAX_NODES
  return {
    blocks,
    full: () => blocks.length >= MAX_BLOCKS || characters === 0 || nodes === 0,
    visit() {
      if (nodes > 0) { nodes--; return true }
      truncated = true
      return false
    },
    omit() { truncated = true },
    take(value) {
      if (value.length <= characters) { characters -= value.length; return value }
      const length = /[\uD800-\uDBFF]/.test(value.charAt(characters - 1)) ? characters - 1 : characters
      characters = 0
      truncated = true
      return value.slice(0, length)
    },
    add(block, index = blocks.length) {
      if (blocks.length >= MAX_BLOCKS) truncated = true
      else blocks.splice(index, 0, block)
    },
    result: () => ({ kind: 'document', blocks, ...(truncated && { truncated: true }) })
  }
}

function* flow(root, preview, depth = 0, style = 0, heading, pre = false) {
  if (depth > MAX_DEPTH) { preview.omit(); return }
  for (let node = root.firstChild; node; node = node.nextSibling) {
    if (!preview.visit()) return
    if (node.nodeType === 3 || node.nodeType === 4) {
      if (root.namespaceURI === XHTML) yield { kind: 'text', value: node.nodeValue, style, heading, pre }
      continue
    }
    if (node.nodeType !== 1 || node.hasAttribute('hidden')) continue
    const tag = node.localName
    if (node.namespaceURI === SVG) {
      // Common EPUB covers wrap a package image in SVG. Read the raster reference only.
      if (tag === 'svg' || tag === 'g') yield* flow(node, preview, depth + 1)
      if (tag === 'image') yield { kind: 'image', src: attr(node, 'href') || attr(node, 'xlink:href'), alt: '' }
      continue
    }
    if (node.namespaceURI !== XHTML || root.namespaceURI === SVG) continue
    if (tag === 'img') { yield { kind: 'image', src: attr(node, 'src'), alt: attr(node, 'alt') }; continue }
    if (tag === 'table') { yield { kind: 'table', node }; continue }
    if (tag === 'br') { yield { kind: 'text', value: '\n', style, heading, pre: true }; continue }
    const level = /^h([1-6])$/.exec(tag)?.[1]
    const block = level || BLOCK.has(tag)
    if (!block && !INLINE.has(tag)) continue
    if (block) yield { kind: 'boundary' }
    yield* flow(node, preview, depth + 1, style | (STYLES.get(tag) ?? 0), level ? Number(level) : heading, pre || tag === 'pre')
    if (block) yield { kind: 'boundary' }
  }
}

function plainText(node, preview) {
  const chunks = []
  let separator = ''
  for (const item of flow(node, preview)) {
    if (item.kind === 'boundary') {
      if (chunks.length) separator = '\n'
    } else if (item.kind === 'text') {
      if (item.pre) {
        chunks.push(preview.take(separator + item.value))
        separator = ''
      } else {
        const value = item.value.replace(SPACE, ' ')
        const visible = value.replace(/^ | $/g, '')
        if (visible) {
          chunks.push(preview.take((separator || (chunks.length && value.startsWith(' ') ? ' ' : '')) + visible))
          separator = value.endsWith(' ') ? ' ' : ''
        } else if (chunks.length && value && !separator) separator = ' '
      }
    }
  }
  return chunks.join('')
}

function* tableRows(table) {
  for (const row of elements(table)) {
    if (hasName(row, 'tr', XHTML)) yield row
    if (row.namespaceURI === XHTML && /^(?:thead|tbody|tfoot)$/.test(row.localName)) {
      yield* elements(row, 'tr').filter(node => node.namespaceURI === XHTML)
    }
  }
}

function readTable(table, preview) {
  const rows = []
  for (const row of tableRows(table)) {
    if (rows.length === MAX_ROWS || preview.full()) { preview.omit(); break }
    const values = []
    for (const cell of elements(row)) {
      if (cell.namespaceURI !== XHTML || !/^(?:th|td)$/.test(cell.localName)) continue
      if (values.length === MAX_COLUMNS || preview.full()) { preview.omit(); break }
      values.push(plainText(cell, preview))
    }
    if (values.length) rows.push(values)
  }
  if (rows.length) preview.add({ kind: 'table', rows })
}

function matchesImage(bytes, type) {
  if (bytes.length < 12) return false
  switch (type) {
    case 'image/png': return bytes.readBigUInt64BE() === 0x89504e470d0a1a0an
    case 'image/jpeg': return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    case 'image/gif': return /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))
    case 'image/webp': return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
    default: return false
  }
}

const isLimit = error => /preview limit/i.test(error?.message ?? '')

function imageReader(archive, resources, preview) {
  let remaining = MAX_IMAGES, capacity = MAX_TOTAL_IMAGE_BYTES
  return async (chapter, { src, alt }) => {
    const part = resolvePart(chapter, src)
    if (!part) return null
    const mime = resources.get(part)
    if (!IMAGE_TYPES.has(mime) || !remaining || !capacity) { preview.omit(); return null }
    let bytes
    try { bytes = await archive.bytes(part, Math.min(MAX_IMAGE_BYTES, capacity)) }
    catch (error) {
      if (!isLimit(error)) throw error
      preview.omit()
      return null
    }
    if (!bytes || !matchesImage(bytes, mime)) { preview.omit(); return null }
    remaining--
    capacity -= bytes.length
    return { kind: 'image', mime, bytes: Uint8Array.from(bytes), ...(alt && { alt }) }
  }
}

async function readContent(body, preview, readImage) {
  let runs = [], heading, space = false, previousStyle
  function flush() {
    if (runs.length) preview.add({ kind: 'paragraph', runs, ...(heading && { heading }) })
    runs = []
    space = false
    previousStyle = undefined
  }
  for (const item of flow(body, preview)) {
    if (preview.full()) { preview.omit(); break }
    if (item.kind === 'boundary') { flush(); continue }
    if (item.kind === 'table') { flush(); readTable(item.node, preview); continue }
    if (item.kind === 'image') {
      const image = await readImage(item)
      if (image) {
        flush()
        if (image.alt) image.alt = preview.take(image.alt)
        preview.add(image)
      }
      continue
    }
    const normalized = item.pre ? item.value : item.value.replace(SPACE, ' ')
    const visible = item.pre ? normalized : normalized.replace(/^ | $/g, '')
    if (!visible) { space ||= Boolean(runs.length && normalized); continue }
    const separate = !item.pre && runs.length && (space || normalized.startsWith(' ')) && !runs.at(-1).text.endsWith('\n')
    space = !item.pre && normalized.endsWith(' ')
    if (item.style !== previousStyle && runs.length >= MAX_RUNS) { preview.omit(); continue }
    const value = preview.take((separate ? ' ' : '') + visible)
    if (!value) continue
    heading = item.heading
    if (item.style === previousStyle) runs.at(-1).text += value
    else runs.push({ text: value, ...(item.style & BOLD && { bold: true }),
      ...(item.style & ITALIC && { italic: true }), ...(item.style & UNDERLINE && { underline: true }) })
    previousStyle = item.style
  }
  flush()
}

async function readEbook(archive) {
  const names = new Set(archive.names)
  const { manifest, resources, spine } = await readPackage(archive)
  await checkProtection(archive, resources, names)
  const preview = createPreview()
  const readImage = imageReader(archive, resources, preview)
  let chapters = 0, sizeError
  for (const item of spine.slice(0, MAX_CHAPTERS)) {
    if (preview.full()) { preview.omit(); break }
    const part = chapterPart(manifest, attr(item, 'idref'))
    if (!part) { preview.omit(); continue }
    let bytes
    try { bytes = await archive.bytes(part, MAX_CHAPTER_BYTES) }
    catch (error) {
      if (!isLimit(error)) throw error
      sizeError = error
      preview.omit()
      continue
    }
    if (!bytes) throw new Error('Missing EPUB chapter')
    const start = preview.blocks.length
    const { body, title } = readChapter(bytes)
    await readContent(body, preview, item => readImage(part, item))
    if (title && !preview.full() && !preview.blocks.slice(start).some(block => block.heading)) {
      const value = plainText(title, preview)
      if (value) preview.add({ kind: 'paragraph', heading: 1, runs: [{ text: value }] }, start)
    }
    chapters++
  }
  if (!chapters) throw sizeError ?? new Error('No EPUB chapters can be previewed')
  if (spine.length > MAX_CHAPTERS) preview.omit()
  return preview.result()
}

module.exports = { readEbook }
