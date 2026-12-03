'use strict'

const DESTINATIONS = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'objdata', 'header', 'headerl', 'headerr',
  'headerf', 'footer', 'footerl', 'footerr', 'footerf', 'footnote', 'annotation', 'listtable', 'listoverridetable',
  'nonshppict', 'shp', 'shppict', 'datastore', 'themedata', 'filetbl', 'generator'
])
const SYMBOLS = {
  emdash: '\u2014', endash: '\u2013', bullet: '\u2022', lquote: '\u2018', rquote: '\u2019',
  ldblquote: '\u201c', rdblquote: '\u201d', emspace: '\u2003', enspace: '\u2002', qmspace: '\u2005',
  tab: '\t', line: '\n', cell: '\t'
}
const ENCODINGS = {
  874: 'windows-874', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 65001: 'utf-8',
  10000: 'macintosh', 1250: 'windows-1250', 1251: 'windows-1251', 1252: 'windows-1252',
  1253: 'windows-1253', 1254: 'windows-1254', 1255: 'windows-1255', 1256: 'windows-1256',
  1257: 'windows-1257', 1258: 'windows-1258'
}
const STYLES = { b: 'bold', i: 'italic', ul: 'underline' }
const MAX_RTF_BYTES = 4 * 1024 * 1024
const MAX_PARAGRAPH_RUNS = 1200
const MAX_CHARACTERS = 160_000
const CONTROL = /\\([a-z]{1,32})(-?[0-9]{1,12})? ?/iy

/** Traverse ordinary visible RTF groups and retain text with basic character styles. */
function readRtf(bytes, output) {
  if (bytes.length > MAX_RTF_BYTES) throw new Error('RTF preview limit')
  const input = bytes.toString('latin1')
  if (!/^\{\\rtf[1-9][0-9]*(?=[\\\s{}])/.test(input)) throw new Error('Invalid RTF header')
  const defaults = { skip: false, encoding: 'windows-1252', uc: 1, bold: false, italic: false, underline: false }
  const groups = []
  let state = { ...defaults }
  let pendingBytes = []
  let runs = []
  let fallback = 0
  let characters = 0
  let limited = false

  function add(value) {
    if (!value || state.skip) return
    characters += value.length
    const { bold, italic, underline } = state
    const last = runs.at(-1)
    if (last && !!last.bold === bold && !!last.italic === italic && !!last.underline === underline) {
      last.text += value
      return
    }
    if (runs.length >= MAX_PARAGRAPH_RUNS) { output.omit(); return }
    runs.push({ text: value, ...(bold && { bold }), ...(italic && { italic }), ...(underline && { underline }) })
  }
  function emitBytes() {
    if (!pendingBytes.length) return
    add(new TextDecoder(state.encoding).decode(Uint8Array.from(pendingBytes)))
    pendingBytes = []
  }
  function feedByte(byte) {
    if (fallback) { fallback--; return }
    if (state.skip) return
    pendingBytes.push(byte)
    // Avoid breaking a multibyte sequence. Ordinary ASCII after a large escaped run is a safe boundary.
    if (pendingBytes.length >= 4096 && byte <= 0x7f && state.encoding.startsWith('windows-')) emitBytes()
  }
  function special(value) {
    emitBytes()
    if (fallback) fallback--
    else add(value)
  }
  function paragraph() {
    emitBytes()
    if (state.skip) return
    output.paragraph(runs)
    runs = []
  }

  for (let index = 0; index < input.length;) {
    if (output.full() || characters >= MAX_CHARACTERS || pendingBytes.length >= MAX_CHARACTERS) {
      emitBytes()
      output.omit()
      limited = true
      break
    }
    const char = input[index]
    if (char === '\\' && input[index + 1] === "'") {
      const hex = input.slice(index + 2, index + 4)
      if (!/^[0-9a-f]{2}$/i.test(hex)) throw new Error('Invalid RTF escape')
      feedByte(Number.parseInt(hex, 16))
      index += 4
      continue
    }
    if (char === '{' || char === '}') {
      emitBytes()
      fallback = 0
      if (char === '{') {
        if (groups.length >= 160) throw new Error('RTF preview limit')
        groups.push(state)
        state = { ...state }
      } else {
        if (!groups.length) throw new Error('Invalid RTF group')
        state = groups.pop()
        if (!groups.length) break
      }
      index++
      continue
    }
    if (char !== '\\') {
      if (char !== '\r' && char !== '\n') feedByte(input.charCodeAt(index))
      index++
      continue
    }

    CONTROL.lastIndex = index
    const token = CONTROL.exec(input)
    if (!token) {
      const symbol = input[index + 1]
      if (symbol === '*') { emitBytes(); state.skip = true }
      if (symbol === '{' || symbol === '}' || symbol === '\\') feedByte(symbol.charCodeAt(0))
      if (symbol === '~') special('\u00a0')
      if (symbol === '_') special('\u2011')
      index += 2
      continue
    }
    const word = token[1].toLowerCase()
    const value = token[2] === undefined ? undefined : Number(token[2])
    index = CONTROL.lastIndex
    if (word === 'bin') {
      if (!Number.isSafeInteger(value) || value < 0 || index + value > input.length) throw new Error('Invalid RTF binary block')
      index += value
      continue
    }
    if (DESTINATIONS.has(word)) { emitBytes(); state.skip = true; continue }
    if (state.skip) continue
    if (word === 'u' && value !== undefined) {
      emitBytes()
      add(String.fromCharCode(value & 0xffff))
      fallback = state.uc
    } else if (word === 'uc') state.uc = Math.max(0, Math.min(32, value ?? 1))
    else if (word === 'ansicpg' && Object.hasOwn(ENCODINGS, value)) {
      emitBytes()
      state.encoding = ENCODINGS[value]
    } else if (word === 'par' || word === 'row') paragraph()
    else if (Object.hasOwn(SYMBOLS, word)) special(SYMBOLS[word])
    else if (Object.hasOwn(STYLES, word) || word === 'ulnone' || word === 'plain') {
      emitBytes()
      if (word === 'plain') state.bold = state.italic = state.underline = false
      else if (word === 'ulnone') state.underline = false
      else state[STYLES[word]] = value !== 0
    }
  }
  if (groups.length && !limited) throw new Error('Incomplete RTF group')
  emitBytes()
  if (runs.length) output.paragraph(runs)
}

module.exports = { readRtf }
