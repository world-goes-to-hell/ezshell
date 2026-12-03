'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { officeFormatOf } = require('../documentPreview/format')

const MAX_FILES = 10
const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_TOTAL_BYTES = 50 * 1024 * 1024
const TEXT_EXTENSIONS = new Set(['.txt', '.log', '.md', '.markdown', '.mdown', '.mkd', '.csv', '.tsv', '.json', '.xml', '.yaml', '.yml', '.ini', '.conf', '.sql'])

// The account headers belong only on this workspace's upload route. Raw links never leave main.
function uploadUrl(base, link) {
  if (typeof link !== 'string' || !link || link !== link.trim() || link.length > 4096 || /[\\\x00-\x1f\x7f]/.test(link) || link.startsWith('//')) return null
  try {
    const server = new URL(base)
    const prefix = server.pathname.replace(/\/$/, '') + '/file-upload/'
    const url = new URL(link.startsWith('/file-upload/') ? prefix + link.slice('/file-upload/'.length) : link, base + '/')
    if (url.origin !== server.origin || url.username || url.password || !url.pathname.startsWith(prefix)) return null
    const parts = url.pathname.slice(prefix.length).split('/')
    if (parts.length !== 2 || !/^[A-Za-z0-9]{1,64}$/.test(parts[0]) || !parts[1] ||
        /[\\/\x00-\x1f\x7f]/.test(decodeURIComponent(parts[1]))) return null
    // Use this app's credentials only. Uploaded messages can carry somebody else's URL parameters.
    url.search = ''
    url.hash = ''
    return url
  } catch {
    return null
  }
}

async function readUpload(response, limit) {
  const reader = response.body?.getReader()
  if (!reader) return Buffer.alloc(0)
  if (Number(response.headers.get('content-length')) > limit) {
    void reader.cancel().catch(() => {})
    throw new Error('too-large')
  }
  let size = 0
  const chunks = []
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        void reader.cancel().catch(() => {})
        throw new Error('too-large')
      }
      chunks.push(Buffer.from(value))
    }
    return Buffer.concat(chunks, size)
  } finally {
    reader.releaseLock()
  }
}

function imagePreviewType(bytes) {
  if (bytes.length < 12) return null
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  if (/^ftypavi[fs]$/.test(bytes.toString('ascii', 4, 12))) return 'image/avif'
  return null
}

function downloadFileName(url) {
  const name = decodeURIComponent(url.pathname.split('/').at(-1))
    .replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '_').trim().replace(/[. ]+$/, '')
  if (!name) return 'attachment'
  return /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(name) ? '_' + name : name
}

function documentPreviewKind(url) {
  const name = downloadFileName(url)
  const extension = path.extname(name).toLowerCase()
  if (extension === '.pdf') return 'pdf'
  if (officeFormatOf(name)) return 'office'
  return TEXT_EXTENSIONS.has(extension) ? 'text' : null
}

function textPreview(bytes) {
  const encodings = bytes[0] === 0xff && bytes[1] === 0xfe ? ['utf-16le']
    : bytes[0] === 0xfe && bytes[1] === 0xff ? ['utf-16be'] : ['utf-8', 'euc-kr']
  for (const encoding of encodings) {
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
      return /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text) ? null : text
    } catch { /* Try the fallback encoding when the bytes do not decode. */ }
  }
  return null
}

async function saveUpload(response, destination, signal, canSave) {
  const temporary = path.join(path.dirname(destination), '.ezshell-' + randomUUID() + '.part')
  let file
  try {
    signal.throwIfAborted()
    file = await fs.open(temporary, 'wx', 0o600)
    await pipeline(Readable.fromWeb(response.body), file.createWriteStream(), { signal })
    signal.throwIfAborted()
    if (!canSave()) throw new Error('attachment-changed')
    await fs.rename(temporary, destination)
  } finally {
    if (file) {
      await file.close().catch(() => {})
      await fs.unlink(temporary).catch(() => {})
    }
    if (response.body && !response.body.locked) await response.body.cancel().catch(() => {})
  }
}

module.exports = { uploadUrl, readUpload, saveUpload, imagePreviewType, downloadFileName, documentPreviewKind, textPreview,
  MAX_FILES, MAX_FILE_BYTES, MAX_TOTAL_BYTES }
