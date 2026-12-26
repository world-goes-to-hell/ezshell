const { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } = require('fs')
const { lstat, open } = require('node:fs/promises')
const { randomUUID } = require('crypto')
const { tmpdir } = require('os')
const { join } = require('path')

const MAX_TEXT = 1024 * 1024 - 16
const MAX_PIXELS = 24 * 1024 * 1024
const MAX_IMAGE_BYTES = MAX_PIXELS * 4
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function checkedText(text) {
  if (text.length > MAX_TEXT) throw new Error('붙여넣을 텍스트가 너무 깁니다.')
  return text
}

/** Frame headers of JPEG: SOF0..SOF15 without the table segments that share the range */
const isFrameHeader = (marker) => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc

/** The size a PNG or JPEG header names; null when it is one of them and names none, undefined for others */
function namedSize(data) {
  if (!Buffer.isBuffer(data)) return undefined
  if (data.subarray(0, 8).equals(PNG_SIGNATURE)) {
    if (data.length < 24 || data.toString('latin1', 12, 16) !== 'IHDR') return null
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
  }
  if (data[0] !== 0xff || data[1] !== 0xd8) return undefined
  for (let at = 2; at + 9 <= data.length;) {
    if (data[at] !== 0xff) return null
    const marker = data[at + 1]
    if (marker === 0xff) { at += 1; continue }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue }
    if (isFrameHeader(marker)) return { width: data.readUInt16BE(at + 7), height: data.readUInt16BE(at + 5) }
    // The picture data starts and no frame was named
    if (marker === 0xda || marker === 0xd9) return null
    at += 2 + data.readUInt16BE(at + 2)
  }
  return null
}

function createLocalTerminalClipboard(clipboard, nativeImage, platform = process.platform) {
  let directory
  const files = new Set()

  async function readText() {
    return checkedText(await clipboard.readText())
  }

  async function read({ includeImageWithText = false } = {}) {
    if (!includeImageWithText) {
      const text = await readText()
      if (text) return { text }
    }
    const items = await clipboard.read()
    const plain = includeImageWithText && items.find(item => item.types.includes('text/plain'))
    const text = plain ? checkedText(await (await plain.getType('text/plain')).text()) : ''
    for (const type of ['image/png', 'image/jpeg']) {
      const item = items.find(candidate => candidate.types.includes(type))
      if (item) return { text, image: { item, type } }
    }
    return { text }
  }

  async function decodeImage({ item, type }) {
    const blob = await item.getType(type)
    if (blob.size > MAX_IMAGE_BYTES) throw new Error('붙여넣을 이미지가 너무 큽니다.')
    return decodeBuffer(Buffer.from(await blob.arrayBuffer()))
  }

  function decodeBuffer(buffer) {
    // A small file can name a huge picture: its size is checked before decoding takes the memory
    const named = namedSize(buffer)
    if (named === null) throw new Error('이미지를 읽지 못했습니다.')
    if (named && named.width * named.height > MAX_PIXELS) throw new Error('이미지가 너무 큽니다.')
    const image = nativeImage.createFromBuffer(buffer)
    if (image.isEmpty()) throw new Error('이미지를 읽지 못했습니다.')
    const { width, height } = image.getSize()
    if (width * height > MAX_PIXELS) throw new Error('이미지가 너무 큽니다.')
    return image
  }

  async function readImageFile(path, expected) {
    const file = await open(path, 'r')
    try {
      const stat = await file.stat()
      if (!stat.isFile()) throw new Error('이미지 파일을 선택해 주세요.')
      if (expected && (stat.dev !== expected.dev || stat.ino !== expected.ino)) throw new Error('이미지 파일이 바뀌었습니다.')
      if (stat.size > MAX_IMAGE_BYTES) throw new Error('이미지가 너무 큽니다.')
      const data = Buffer.alloc(stat.size)
      const { bytesRead } = await file.read(data, 0, data.length, 0)
      return data.subarray(0, bytesRead)
    } finally {
      await file.close()
    }
  }

  async function decodeImageFile(path) {
    return decodeBuffer(await readImageFile(path))
  }

  async function decodeImageBytes(data) {
    if (data.length > MAX_IMAGE_BYTES) throw new Error('이미지가 너무 큽니다.')
    return decodeBuffer(data)
  }

  async function readStoredImage(path) {
    if (!files.has(path)) throw new Error('저장한 이미지가 없습니다.')
    const entry = await lstat(path)
    if (!entry.isFile()) throw new Error('이미지 파일이 바뀌었습니다.')
    const data = await readImageFile(path, entry)
    if (!data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) throw new Error('저장한 PNG를 읽지 못했습니다.')
    return data
  }

  function storeImage(image) {
    directory ??= mkdtempSync(join(tmpdir(), 'ezshell-clipboard-'))
    const file = join(directory, randomUUID() + '.png')
    if (/[\x00-\x1f\x7f]/.test(file)) throw new Error('임시 이미지 경로를 붙여넣을 수 없습니다.')
    writeFileSync(file, image.toPNG(), { flag: 'wx', mode: 0o600 })
    files.add(file)
    return file
  }

  function discardImage(file) {
    if (!files.has(file)) return
    try {
      unlinkSync(file)
      files.delete(file)
    } catch {}
  }

  function saveImage(image) {
    const file = storeImage(image)
    if (platform === 'win32') return /[\s'&()$!;\x60]/.test(file) ? "'" + file.replace(/'/g, "''") + "'" : file
    return /[^\w./-]/.test(file) ? "'" + file.replace(/'/g, "'\\''") + "'" : file
  }

  function dispose() {
    for (const file of files) discardImage(file)
    files.clear()
    if (!directory) return
    try { rmdirSync(directory) } catch {}
    directory = undefined
  }

  return { read, readText, decodeImage, decodeImageFile, decodeImageBytes, readStoredImage, storeImage, discardImage, saveImage, dispose }
}

module.exports = { createLocalTerminalClipboard }
