'use strict'

const path = require('node:path').posix
const { attr, child, descendants, elements, resolvePart, text } = require('./xml')
const { rasterImageMime } = require('./images')

const MAX_IMAGES = 128
const MAX_IMAGE_BYTES = 4 * 1024 * 1024
const MAX_WORKBOOK_IMAGE_BYTES = 10 * 1024 * 1024
const RICH_IMAGE = 'XLRICHVALUE'
const EMUS_PER_PIXEL = 9525
const DEFAULT_COLUMN_PIXELS = 64
const DEFAULT_ROW_PIXELS = 20

function index(value) {
  const number = /^\s*\d+\s*$/.test(value) ? Number(value) : -1
  return Number.isSafeInteger(number) ? number : -1
}

function relationshipId(node, name) {
  return node?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', name) ||
    node?.getAttributeNS('http://purl.oclc.org/ooxml/officeDocument/relationships', name) || ''
}

async function relationships(archive, part, includeHyperlinks = false) {
  const name = part ? path.join(path.dirname(part), '_rels', path.basename(part) + '.rels') : '_rels/.rels'
  const file = (await archive.xml(name))?.documentElement
  const targets = new Map()
  for (const relation of elements(file, 'Relationship')) {
    const id = attr(relation, 'Id')
    if (!id) continue
    const type = attr(relation, 'Type').split('/').pop()
    const address = attr(relation, 'Target')
    if (attr(relation, 'TargetMode').toLowerCase() === 'external') {
      if (includeHyperlinks && type === 'hyperlink') targets.set(id, { type, url: address })
      continue
    }
    const target = resolvePart(part, address)
    if (target) targets.set(id, { target, type })
  }
  return targets
}

function imagePart(relations, id) {
  const relation = relations.get(id)
  return relation?.type === 'image' ? relation.target : null
}

function createImageReader(archive) {
  const cache = new Map()
  let remaining = MAX_WORKBOOK_IMAGE_BYTES
  let count = 0
  return async part => {
    if (count >= MAX_IMAGES) return null
    if (!cache.has(part)) {
      let image = null
      try {
        const bytes = remaining > 0 ? await archive.bytes(part, Math.min(remaining, MAX_IMAGE_BYTES)) : null
        const mime = bytes && rasterImageMime(bytes)
        if (mime) {
          remaining -= bytes.length
          image = { mime, bytes: Uint8Array.from(bytes) }
        }
      } catch (error) {
        if (!/preview limit/i.test(error?.message ?? '')) throw error
      }
      cache.set(part, image)
    }
    const image = cache.get(part)
    if (image) count++
    return image
  }
}

async function* xlsxDrawings(archive, worksheetPath, worksheet) {
  const drawings = elements(worksheet, 'drawing')
  if (!drawings.length) return
  const parts = await relationships(archive, worksheetPath)
  for (const drawing of drawings) {
    const relation = parts.get(relationshipId(drawing, 'id'))
    if (relation?.type !== 'drawing') continue
    const root = (await archive.xml(relation.target))?.documentElement
    if (root?.localName !== 'wsDr') continue
    const images = await relationships(archive, relation.target)
    for (const anchor of elements(root)) {
      const from = child(anchor, 'from')
      const pos = child(anchor, 'pos')
      const row = pos ? Math.floor(index(attr(pos, 'y')) / EMUS_PER_PIXEL / DEFAULT_ROW_PIXELS) : index(text(child(from, 'row')))
      const column = pos ? Math.floor(index(attr(pos, 'x')) / EMUS_PER_PIXEL / DEFAULT_COLUMN_PIXELS) : index(text(child(from, 'col')))
      if (row < 0 || column < 0) continue
      const seen = new Set()
      for (const picture of descendants(anchor, 'pic')) {
        const blip = child(child(picture, 'blipFill'), 'blip')
        const part = imagePart(images, relationshipId(blip, 'embed'))
        if (!part || seen.has(part)) continue
        seen.add(part)
        const properties = child(child(picture, 'nvPicPr'), 'cNvPr')
        yield { row, column, part, alt: attr(properties, 'descr') || attr(properties, 'name') }
      }
    }
  }
}

async function xlsxCellPictures(archive, parts) {
  const partOf = type => [...parts.values()].find(relation => relation.type === type)?.target
  const metadataPart = partOf('sheetMetadata')
  const valuesPart = partOf('rdRichValue')
  const structurePart = partOf('rdRichValueStructure')
  const imagesPart = partOf('richValueRel')
  if (!metadataPart || !valuesPart || !structurePart || !imagesPart) return () => null
  const metadata = (await archive.xml(metadataPart))?.documentElement
  const types = elements(child(metadata, 'metadataTypes'), 'metadataType')
  const imageType = types.findIndex(type => attr(type, 'name') === RICH_IMAGE) + 1
  if (!imageType) return () => null
  const records = elements(child(metadata, 'valueMetadata'), 'bk')
  const future = elements(elements(metadata, 'futureMetadata').find(entry => attr(entry, 'name') === RICH_IMAGE), 'bk')
  const values = elements((await archive.xml(valuesPart))?.documentElement, 'rv')
  const keys = elements((await archive.xml(structurePart))?.documentElement, 's').map(structure =>
    attr(structure, 't') === '_localImage' ? elements(structure, 'k').map(key => attr(key, 'n')) : [])
  const rels = elements((await archive.xml(imagesPart))?.documentElement, 'rel')
  const images = await relationships(archive, imagesPart)

  return cell => {
    // Excel uses a one-based vm index, then zero-based indexes into future metadata and rich values.
    const record = records[index(attr(cell, 'vm')) - 1]
    const entry = elements(record, 'rc').find(item => index(attr(item, 't')) === imageType)
    const block = future[index(attr(entry, 'v'))]
    const value = values[index(attr(descendants(block, 'rvb')[0], 'i'))]
    const names = keys[index(attr(value, 's'))]
    if (!names?.length) return null
    const data = elements(value, 'v')
    const rel = rels[index(text(data[names.indexOf('_rvRel:LocalImageIdentifier')]))]
    const part = imagePart(images, relationshipId(rel, 'id'))
    return part ? { part, alt: text(data[names.indexOf('Text')]) } : null
  }
}

function length(value) {
  const match = /^(\d*\.?\d+)(px|pt|pc|in|cm|mm)?$/.exec(value)
  if (!match) return 0
  const units = { px: 1, pt: 96 / 72, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4 }
  return Number(match[1]) * (units[match[2]] || 1)
}

function* odsPictures(container) {
  for (const frame of descendants(container, 'frame')) {
    for (const image of elements(frame, 'image')) {
      const part = resolvePart('content.xml', attr(image, 'href'))
      if (!part) continue
      yield {
        row: Math.floor(length(attr(frame, 'y')) / DEFAULT_ROW_PIXELS),
        column: Math.floor(length(attr(frame, 'x')) / DEFAULT_COLUMN_PIXELS),
        part, alt: text(child(frame, 'desc')) || text(child(frame, 'title'))
      }
    }
  }
}

module.exports = { createImageReader, relationships, xlsxDrawings, xlsxCellPictures, odsPictures }
