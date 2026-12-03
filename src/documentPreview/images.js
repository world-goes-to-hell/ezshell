'use strict'

function rasterImageMime(bytes) {
  if (bytes.length < 12) return null
  if (bytes.readBigUInt64BE() === 0x89504e470d0a1a0an) return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return null
}

module.exports = { rasterImageMime }
