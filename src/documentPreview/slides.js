'use strict'

const { posix } = require('node:path')
const { elements, child, descendants, attr, text, resolvePart } = require('./xml')

const MAX_SLIDES = 60
const MAX_SLIDE_ITEMS = 180
const MAX_ITEMS = 3600
const MAX_TEXT = 4000
const MAX_TOTAL_TEXT = 500000
const MAX_IMAGE_BYTES = 4 * 1024 * 1024
const MAX_TOTAL_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_GROUP_DEPTH = 12

function number(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && Math.abs(parsed) <= 100_000_000 ? parsed : 0
}

function hex(value) {
  return /^[\da-f]{6}$/i.test(value) ? `#${value}` : /^#[\da-f]{6}$/i.test(value) ? value : undefined
}

function defaultTextColor(background) {
  const rgb = Number.parseInt(background.slice(1), 16)
  const brightness = (rgb >> 16) * 0.299 + ((rgb >> 8) & 255) * 0.587 + (rgb & 255) * 0.114
  return brightness < 128 ? '#ffffff' : '#000000'
}

function relationshipId(node, localName) {
  return node?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', localName) ||
    node?.getAttributeNS('http://purl.oclc.org/ooxml/officeDocument/relationships', localName) || ''
}

async function relationships(archive, part) {
  const name = posix.join(posix.dirname(part), '_rels', `${posix.basename(part)}.rels`)
  const root = (await archive.xml(name))?.documentElement
  const relations = new Map()
  for (const entry of elements(root, 'Relationship')) {
    if (attr(entry, 'TargetMode') === 'External') continue
    const target = resolvePart(part, attr(entry, 'Target'))
    if (target) relations.set(attr(entry, 'Id'), { target, type: attr(entry, 'Type').split('/').at(-1) })
  }
  return relations
}

function firstPart(relations, type) {
  return [...relations.values()].find(relation => relation.type === type)?.target
}

function imageMime(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return null
}

function slideReader(archive) {
  const images = new Map()
  let imageBytes = 0
  let itemCount = 0
  let textCount = 0
  const reader = {
    truncated: false,
    full(items) {
      if (items.length < MAX_SLIDE_ITEMS && itemCount < MAX_ITEMS) return false
      reader.truncated = true
      return true
    },
    add(items, item) {
      if (item.kind === 'text') {
        const limit = Math.min(MAX_TEXT, MAX_TOTAL_TEXT - textCount)
        if (item.text.length > limit) reader.truncated = true
        if (limit === 0) return
        item.text = item.text.slice(0, limit)
        textCount += item.text.length
      }
      if (!reader.full(items)) {
        items.push(item)
        itemCount++
      }
    },
    async image(part) {
      if (!part) return null
      if (images.has(part)) return images.get(part)
      const bytes = await archive.bytes(part)
      const mime = bytes && imageMime(bytes)
      let image = null
      if (mime) {
        if (bytes.length > MAX_IMAGE_BYTES || imageBytes + bytes.length > MAX_TOTAL_IMAGE_BYTES) {
          reader.truncated = true
        } else {
          imageBytes += bytes.length
          image = { mime, bytes: new Uint8Array(bytes) }
        }
      }
      images.set(part, image)
      return image
    }
  }
  return reader
}

function pptBox(transform, offset = 'off', extent = 'ext') {
  const origin = child(transform, offset)
  const dimensions = child(transform, extent)
  const width = number(attr(dimensions, 'cx'))
  const height = number(attr(dimensions, 'cy'))
  return width > 0 && height > 0
    ? { x: number(attr(origin, 'x')), y: number(attr(origin, 'y')), width, height }
    : null
}

function pptTree(root) {
  return child(child(root, 'cSld'), 'spTree')
}

function placeholder(node) {
  return child(child(child(node, 'nvSpPr'), 'nvPr'), 'ph')
}

function placeholderType(node) {
  const type = attr(node, 'type')
  if (type === 'ctrTitle') return 'title'
  return type || 'obj'
}

function matchPlaceholder(tree, target) {
  const candidates = elements(tree, 'sp').filter(node => placeholder(node))
  const id = attr(target, 'idx')
  return (id && candidates.find(node => attr(placeholder(node), 'idx') === id)) ||
    candidates.find(node => placeholderType(placeholder(node)) === placeholderType(target))
}

function joinText(parts, readPart, separator = '') {
  let result = ''
  for (const part of parts) {
    if (result) result += separator
    result += readPart(part)
    if (result.length > MAX_TEXT) return result.slice(0, MAX_TEXT + 1)
  }
  return result
}

function pptText(body) {
  return joinText(elements(body, 'p'), paragraph => joinText(elements(paragraph), run => {
    if (run.localName === 'br') return '\n'
    return run.localName === 'r' || run.localName === 'fld' ? text(child(run, 't')) : ''
  }), '\n').trim()
}

function pptColor(properties, theme) {
  const fill = child(properties, 'solidFill') || properties
  const direct = hex(attr(child(fill, 'srgbClr'), 'val'))
  const system = hex(attr(child(fill, 'sysClr'), 'lastClr'))
  const scheme = attr(child(fill, 'schemeClr'), 'val')
  return direct || system || (Object.hasOwn(theme, scheme) ? theme[scheme] : undefined)
}

async function pptGuide(archive, relations, cache) {
  const layoutPart = firstPart(relations, 'slideLayout')
  if (cache.has(layoutPart)) return cache.get(layoutPart)
  const layout = layoutPart ? (await archive.xml(layoutPart))?.documentElement : null
  const masterPart = layoutPart ? firstPart(await relationships(archive, layoutPart), 'slideMaster') : null
  const master = masterPart ? (await archive.xml(masterPart))?.documentElement : null
  const themePart = masterPart && firstPart(await relationships(archive, masterPart), 'theme')
  const themeRoot = (await archive.xml(themePart || 'ppt/theme/theme1.xml'))?.documentElement
  const scheme = child(child(themeRoot, 'themeElements'), 'clrScheme')
  const theme = Object.create(null)
  for (const color of elements(scheme)) theme[color.localName] = pptColor(color, {})
  const colorMap = child(master, 'clrMap')
  for (const [name, fallback] of Object.entries({ bg1: 'lt1', bg2: 'lt2', tx1: 'dk1', tx2: 'dk2' })) {
    theme[name] = theme[attr(colorMap, name) || fallback]
  }
  const guide = { layout, master, theme }
  cache.set(layoutPart, guide)
  return guide
}

function pptBackground(root, theme) {
  const background = child(child(root, 'cSld'), 'bg')
  return pptColor(child(background, 'bgPr'), theme) || pptColor(child(background, 'bgRef'), theme)
}

function pptTextStyle(body, fallback, title, height, theme, background) {
  const paragraph = child(body, 'p')
  const firstRun = elements(paragraph).find(node => node.localName === 'r' || node.localName === 'fld')
  const run = child(firstRun, 'rPr')
  const defaults = child(child(paragraph, 'pPr'), 'defRPr') ||
    child(child(child(child(fallback, 'txBody'), 'lstStyle'), 'lvl1pPr'), 'defRPr')
  const size = number(attr(run, 'sz') || attr(defaults, 'sz')) * 127
  return {
    fontSize: size || height * (title ? 0.085 : 0.045),
    bold: ['1', 'true'].includes(attr(run, 'b') || attr(defaults, 'b')) || title,
    color: pptColor(run, theme) || pptColor(defaults, theme) || theme.tx1 || defaultTextColor(background)
  }
}

async function drawPptTree(tree, place, depth, state) {
  const { reader, items, relations, guide, width, height, background } = state
  if (depth > MAX_GROUP_DEPTH) {
    reader.truncated = true
    return
  }
  for (const node of elements(tree)) {
    if (reader.full(items)) break
    if (node.localName === 'grpSp') {
      const transform = child(child(node, 'grpSpPr'), 'xfrm')
      const box = pptBox(transform)
      const children = pptBox(transform, 'chOff', 'chExt')
      const groupPlace = box && children ? (item => place({
        x: box.x + (item.x - children.x) * box.width / children.width,
        y: box.y + (item.y - children.y) * box.height / children.height,
        width: item.width * box.width / children.width,
        height: item.height * box.height / children.height
      })) : place
      await drawPptTree(node, groupPlace, depth + 1, state)
      continue
    }
    const properties = child(node, 'spPr')
    const ph = placeholder(node)
    const type = placeholderType(ph)
    const layout = ph && matchPlaceholder(pptTree(guide.layout), ph)
    const master = ph && matchPlaceholder(pptTree(guide.master), layout ? placeholder(layout) : ph)
    const fallback = layout || master
    let bounds = pptBox(child(properties, 'xfrm')) || pptBox(child(child(layout, 'spPr'), 'xfrm')) ||
      pptBox(child(child(master, 'spPr'), 'xfrm'))
    if (node.localName === 'pic' && bounds) {
      const embed = relationshipId(child(child(node, 'blipFill'), 'blip'), 'embed')
      const relation = relations.get(embed)
      const image = await reader.image(relation?.type === 'image' ? relation.target : null)
      const alt = attr(child(child(node, 'nvPicPr'), 'cNvPr'), 'descr').slice(0, 200)
      if (image) reader.add(items, { kind: 'image', ...place(bounds), ...image, alt })
      continue
    }
    if (node.localName !== 'sp') continue
    const body = child(node, 'txBody')
    const content = pptText(body)
    if (content.length > MAX_TEXT) reader.truncated = true
    const title = Boolean(ph && type === 'title')
    if (title && content) state.title = content.split('\n', 1)[0].slice(0, 160)
    if (!bounds && content) {
      const top = title ? 0.06 : Math.min(0.78, 0.22 + 0.16 * state.overflowingBoxes++)
      bounds = { x: width * 0.07, y: height * top, width: width * 0.86, height: height * (title ? 0.15 : 0.22) }
    }
    if (!bounds) continue
    const position = place(bounds)
    const fill = pptColor(properties, guide.theme)
    const stroke = pptColor(child(properties, 'ln'), guide.theme)
    if (fill || stroke) {
      const geometry = attr(child(properties, 'prstGeom'), 'prst') === 'ellipse' ? 'ellipse' : undefined
      reader.add(items, { kind: 'shape', ...position, fill, stroke, geometry })
    }
    if (content) {
      reader.add(items, { kind: 'text', ...position, text: content,
        ...pptTextStyle(body, fallback, title, height, guide.theme, background) })
    }
  }
}

async function readPptx(archive, reader) {
  const part = 'ppt/presentation.xml'
  const root = (await archive.xml(part))?.documentElement
  if (root?.localName !== 'presentation') throw new Error('발표 자료 형식을 확인하지 못했습니다.')
  const dimensions = child(root, 'sldSz')
  const width = number(attr(dimensions, 'cx')) || 9144000
  const height = number(attr(dimensions, 'cy')) || 6858000
  if (width <= 0 || height <= 0) throw new Error('슬라이드 크기를 확인하지 못했습니다.')
  const slideList = elements(child(root, 'sldIdLst'), 'sldId')
  const presentationRelationships = await relationships(archive, part)
  const slides = []
  const cache = new Map()
  if (slideList.length > MAX_SLIDES) reader.truncated = true
  for (const entry of slideList.slice(0, MAX_SLIDES)) {
    const relation = presentationRelationships.get(relationshipId(entry, 'id'))
    const slide = relation?.type === 'slide' && (await archive.xml(relation.target))?.documentElement
    if (slide?.localName !== 'sld') {
      reader.truncated = true
      continue
    }
    const relations = await relationships(archive, relation.target)
    const guide = await pptGuide(archive, relations, cache)
    const background = pptBackground(slide, guide.theme) || pptBackground(guide.layout, guide.theme) ||
      pptBackground(guide.master, guide.theme) || guide.theme.bg1 || '#ffffff'
    const items = []
    const state = { reader, items, relations, guide, width, height, background, title: '', overflowingBoxes: 0 }
    await drawPptTree(pptTree(slide), value => value, 0, state)
    slides.push({ width, height, background, items, title: state.title || attr(child(slide, 'cSld'), 'name').slice(0, 160) })
  }
  return slides
}

const UNITS = { px: 1, pt: 96 / 72, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4 }

function length(value) {
  const match = /^(-?\d*\.?\d+)(px|pt|pc|in|cm|mm)?$/.exec(value)
  return match ? number(match[1]) * (UNITS[match[2]] || 1) : 0
}

function namedNodes(roots, type) {
  const nodes = new Map()
  for (const root of roots) for (const node of descendants(root, type)) nodes.set(attr(node, 'name'), node)
  return nodes
}

function odpText(node, depth = 0) {
  if (depth > 24) return ''
  let result = ''
  for (const part of Array.from(node?.childNodes ?? [])) {
    if (part.nodeType === 3 || part.nodeType === 4) result += part.nodeValue
    else if (part.localName === 's') result += ' '.repeat(Math.max(1, Math.min(16, number(attr(part, 'c')))))
    else if (part.localName === 'tab') result += '\t'
    else if (part.localName === 'line-break') result += '\n'
    else if (part.nodeType === 1) result += odpText(part, depth + 1)
    if (result.length > MAX_TEXT) return result.slice(0, MAX_TEXT + 1)
  }
  return result
}

async function drawOdpPage(page, state, depth = 0) {
  const { reader, items, styles, width, height, background } = state
  if (depth > MAX_GROUP_DEPTH) {
    reader.truncated = true
    return
  }
  for (const node of elements(page)) {
    if (reader.full(items)) break
    if (node.localName === 'g') {
      await drawOdpPage(node, state, depth + 1)
      continue
    }
    if (!['frame', 'rect', 'ellipse', 'circle', 'custom-shape'].includes(node.localName)) continue
    const isTitle = attr(node, 'class') === 'title' || attr(node, 'class') === 'subtitle'
    const position = {
      x: length(attr(node, 'x')), y: length(attr(node, 'y')),
      width: length(attr(node, 'width')), height: length(attr(node, 'height'))
    }
    if (position.width <= 0 || position.height <= 0) continue
    const graphics = child(styles.get(attr(node, 'style-name')), 'graphic-properties')
    const fill = hex(attr(graphics, 'fill-color'))
    const stroke = hex(attr(graphics, 'stroke-color'))
    if (fill || stroke) {
      const geometry = ['ellipse', 'circle'].includes(node.localName) ? 'ellipse' : undefined
      reader.add(items, { kind: 'shape', ...position, fill, stroke, geometry })
    }
    const imageNode = child(node, 'image')
    const image = imageNode && await reader.image(resolvePart('content.xml', attr(imageNode, 'href')))
    if (image) reader.add(items, { kind: 'image', ...position, ...image, alt: text(child(node, 'title')).slice(0, 200) })
    const paragraphs = elements(child(node, 'text-box') || node).filter(item => item.localName === 'p' || item.localName === 'h')
    const content = joinText(paragraphs, item => odpText(item), '\n').trim()
    if (!content) continue
    if (content.length > MAX_TEXT) reader.truncated = true
    if (isTitle && !state.title) state.title = content.split('\n', 1)[0].slice(0, 160)
    const first = child(paragraphs[0], 'span') || paragraphs[0]
    const style = child(styles.get(attr(first, 'style-name') || attr(paragraphs[0], 'style-name')), 'text-properties')
    reader.add(items, {
      kind: 'text', ...position, text: content, color: hex(attr(style, 'color')) || defaultTextColor(background),
      bold: attr(style, 'font-weight') === 'bold' || isTitle,
      fontSize: length(attr(style, 'font-size')) || Math.min(width, height) * (isTitle ? 0.075 : 0.045)
    })
  }
}

async function readOdp(archive, reader) {
  const root = (await archive.xml('content.xml'))?.documentElement
  const presentation = child(child(root, 'body'), 'presentation')
  if (!presentation) throw new Error('발표 자료 형식을 확인하지 못했습니다.')
  const styleDocument = (await archive.xml('styles.xml'))?.documentElement
  const roots = [styleDocument, root]
  const styles = namedNodes(roots, 'style')
  const masters = namedNodes(roots, 'master-page')
  const pageLayouts = namedNodes(roots, 'page-layout')
  const pages = elements(presentation, 'page')
  const slides = []
  if (pages.length > MAX_SLIDES) reader.truncated = true
  for (const page of pages.slice(0, MAX_SLIDES)) {
    const master = masters.get(attr(page, 'master-page-name'))
    const layout = pageLayouts.get(attr(master, 'page-layout-name'))
    const properties = child(layout, 'page-layout-properties')
    const width = length(attr(properties, 'page-width')) || 1280
    const height = length(attr(properties, 'page-height')) || 720
    if (width <= 0 || height <= 0) throw new Error('슬라이드 크기를 확인하지 못했습니다.')
    const pageStyle = styles.get(attr(page, 'style-name') || attr(master, 'style-name'))
    const background = hex(attr(child(pageStyle, 'drawing-page-properties'), 'fill-color')) || '#ffffff'
    const state = { reader, styles, width, height, background, items: [], title: '' }
    await drawOdpPage(page, state)
    const title = state.title || attr(page, 'name').slice(0, 160)
    slides.push({ title, width, height, background, items: state.items })
  }
  return slides
}

async function readSlides(format, archive) {
  const reader = slideReader(archive)
  const slides = await (format === 'odp' ? readOdp : readPptx)(archive, reader)
  return { kind: 'presentation', slides, ...(reader.truncated && { truncated: true }) }
}

module.exports = { readSlides }
