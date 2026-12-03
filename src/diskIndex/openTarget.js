// What double-clicking a "이 PC" result does (docs/architecture/disk-index.md): a file ezShell's file window shows
// (text, an image, a PDF, a supported Office document) opens there; any other file (an exe, a zip: bytes with NUL in the first
// 8KB) is shown in Explorer; a folder opens in Explorer. Nothing is run with its default program. The path goes
// through the same local path and link checks as the files Windows Explorer hands to ezShell (localPreview.js).
// Loaded by main.js at runtime (copied to out/main/src): CommonJS, no Electron.

const fs = require('fs')
const { isPreviewLocalPath, resolveLocalPreviewPath } = require('../agentChat/localPreview.js')
const { previewKind } = require('../remoteFiles/fileKind.js')
const { officeFormatOf } = require('../documentPreview/format')

const SNIFF_BYTES = 8192

async function looksBinary(file) {
  const handle = await fs.promises.open(file, 'r')
  try {
    const buffer = Buffer.alloc(SNIFF_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, SNIFF_BYTES, 0)
    return buffer.subarray(0, bytesRead).includes(0)
  } finally {
    await handle.close()
  }
}

/**
 * { kind, path }: 'viewable' (ezShell opens it), 'binary' (Explorer), 'folder', 'missing', or 'refused' (not a
 * plain local path, a device, a link leaving this PC, or unreadable)
 */
async function classifyLocalPath(requested) {
  if (!isPreviewLocalPath(requested)) return { kind: 'refused', path: null }
  let found
  try {
    found = await resolveLocalPreviewPath(requested)
  } catch (error) {
    return { kind: error?.code === 'ENOENT' ? 'missing' : 'refused', path: null }
  }
  if (found.stat.isDirectory()) return { kind: 'folder', path: found.path }
  if (!found.stat.isFile()) return { kind: 'refused', path: null }
  if (officeFormatOf(found.path) || previewKind(found.path).kind !== 'text') return { kind: 'viewable', path: found.path }
  try {
    return { kind: (await looksBinary(found.path)) ? 'binary' : 'viewable', path: found.path }
  } catch {
    return { kind: 'refused', path: null }
  }
}

module.exports = { classifyLocalPath }
