'use strict'

const MAX_FILES = 10
const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_TOTAL_BYTES = 50 * 1024 * 1024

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

module.exports = { uploadUrl, readUpload, MAX_FILES, MAX_FILE_BYTES, MAX_TOTAL_BYTES }
