'use strict'

const yauzl = require('yauzl')
const { parseXml, validPartName } = require('./xml')

const MAX_ENTRIES = 6000
const MAX_PART_BYTES = 10 * 1024 * 1024
const MAX_XML_BYTES = 8 * 1024 * 1024
const MAX_EXPANDED_BYTES = 40 * 1024 * 1024

function openZip(buffer) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true }, (error, zip) => {
      if (error) reject(error)
      else resolve(zip)
    })
  })
}

async function openPackage(buffer) {
  const zip = await openZip(buffer)
  const entries = new Map()
  let streamError
  zip.on('error', error => { streamError = error })
  try {
    if (zip.entryCount > MAX_ENTRIES) throw new Error('Too many document parts')
    await new Promise((resolve, reject) => {
      zip.once('error', reject)
      zip.once('end', resolve)
      zip.on('entry', entry => {
        const name = entry.fileName
        if (!name.endsWith('/')) {
          if (!validPartName(name) || entries.has(name)) {
            reject(new Error('Invalid or duplicate document part'))
            return
          }
          entries.set(name, entry)
        }
        zip.readEntry()
      })
      zip.readEntry()
    })
  } catch (error) {
    zip.close()
    throw error
  }
  let bytesRead = 0
  function bytes(name, limit = MAX_PART_BYTES) {
    if (streamError) throw streamError
    const entry = entries.get(name)
    if (!entry) return Promise.resolve(null)
    if (entry.uncompressedSize > limit || bytesRead + entry.uncompressedSize > MAX_EXPANDED_BYTES) {
      throw new Error('Document expands beyond preview limits')
    }
    bytesRead += entry.uncompressedSize
    return new Promise((resolve, reject) => {
      zip.openReadStream(entry, (error, stream) => {
        if (error) { reject(error); return }
        const chunks = []
        stream.on('data', chunk => chunks.push(chunk))
        stream.once('error', reject)
        stream.once('end', () => resolve(Buffer.concat(chunks, entry.uncompressedSize)))
      })
    })
  }
  return {
    names: Object.freeze([...entries.keys()]),
    bytes,
    async xml(name) {
      const input = await bytes(name, MAX_XML_BYTES)
      return input && parseXml(input)
    },
    close: () => zip.close()
  }
}

module.exports = { openPackage }
