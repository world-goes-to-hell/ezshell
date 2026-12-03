'use strict'

const { DOMParser } = require('@xmldom/xmldom')
const path = require('node:path').posix

function parseXml(input) {
  const source = typeof input === 'string' ? input : new TextDecoder(
    input[0] === 0xff && input[1] === 0xfe ? 'utf-16le'
      : input[0] === 0xfe && input[1] === 0xff ? 'utf-16be' : 'utf-8', { fatal: true }
  ).decode(input)
  if (/<!\s*(?:doctype|entity)\b/i.test(source)) throw new Error('XML declarations are not supported')
  const reject = () => { throw new Error('Invalid document XML') }
  const doc = new DOMParser({ errorHandler: { warning: reject, error: reject, fatalError: reject } })
    .parseFromString(source, 'application/xml')
  if (!doc.documentElement) reject()
  return doc
}

function elements(node, name) {
  const nodes = []
  for (let element = node?.firstChild; element; element = element.nextSibling) {
    if (element.nodeType === 1 && (name === undefined || element.localName === name)) nodes.push(element)
  }
  return nodes
}

function child(node, name) {
  for (let element = node?.firstChild; element; element = element.nextSibling) {
    if (element.nodeType === 1 && element.localName === name) return element
  }
  return null
}

function descendants(node, name) {
  const matches = []
  const pending = elements(node).reverse()
  while (pending.length) {
    const element = pending.pop()
    if (element.localName === name) matches.push(element)
    for (let nested = element.lastChild; nested; nested = nested.previousSibling) {
      if (nested.nodeType === 1) pending.push(nested)
    }
  }
  return matches
}

function attr(node, name) {
  const exact = node?.getAttributeNode?.(name)
  if (exact) return exact.value
  if (!name.includes(':')) {
    for (let index = 0; index < (node?.attributes?.length ?? 0); index++) {
      const attribute = node.attributes.item(index)
      if (attribute.localName === name) return attribute.value
    }
  }
  return ''
}

const text = node => node?.textContent ?? ''

function validPartName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 2048 &&
    !/[\\:\x00-\x1f\x7f?#]/.test(name) && name.split('/').every(segment => segment && segment !== '.' && segment !== '..')
}

/** Resolve document relationships within the ZIP, without interpreting them as external URLs. */
function resolvePart(part, target) {
  if (typeof target !== 'string' || !target || /[\\:\x00-\x1f\x7f?#]|%(?:2f|5c)/i.test(target)) return null
  let decoded
  try { decoded = decodeURIComponent(target) } catch { return null }
  if (decoded.startsWith('//') || /[\\:\x00-\x1f\x7f?#]/.test(decoded)) return null
  const resolved = path.normalize(decoded.startsWith('/') ? decoded.slice(1) : path.join(path.dirname(part), decoded))
  return validPartName(resolved) ? resolved : null
}

module.exports = { parseXml, elements, child, descendants, attr, text, validPartName, resolvePart }
