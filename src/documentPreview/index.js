'use strict'

const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')
const { FAMILIES, MAX_OFFICE_BYTES } = require('./format')

const INVALID = '문서 내용을 읽을 수 없습니다. 손상되었거나 암호화된 파일인지 확인해 주세요.'
const LIMIT = '문서가 커서 미리볼 수 없습니다.'
const TIMEOUT = '문서 읽기가 오래 걸려 미리보기를 중단했습니다.'
const BUSY = '다른 문서를 읽는 중입니다. 잠시 뒤 다시 열어 주세요.'
let active = 0

class OfficePreviewError extends Error {
  constructor(message) {
    super(message)
    this.userMessage = message
  }
}

async function convert(format, bytes) {
  if (!Object.hasOwn(FAMILIES, format)) throw new Error('Unknown document format')
  if (format === 'eml') return await require('./mail').readMail(bytes)
  const family = FAMILIES[format]
  const archive = format === 'hwp' || format === 'rtf' ? null : await require('./archive').openPackage(bytes)
  try {
    if (format === 'epub') return await require('./ebook').readEbook(archive)
    if (family === 'document') return await require('./word').readWord(format, archive, bytes)
    if (family === 'spreadsheet') return await require('./sheets').readSheets(format, archive)
    return await require('./slides').readSlides(format, archive)
  } finally {
    archive?.close()
  }
}

/** Parse untrusted files outside main; every invocation owns its worker and its cancellation. */
async function readOfficePreview(format, bytes, { signal } = {}) {
  signal?.throwIfAborted()
  if (bytes.byteLength > MAX_OFFICE_BYTES) throw new OfficePreviewError(LIMIT)
  if (active >= 3) throw new OfficePreviewError(BUSY)
  active++
  let worker
  let timer
  let abort
  try {
    return await new Promise((resolve, reject) => {
      worker = new Worker(__filename, {
        workerData: { office: true, format, bytes },
        resourceLimits: { maxOldGenerationSizeMb: 128 }
      })
      abort = () => reject(signal.reason)
      signal?.addEventListener('abort', abort, { once: true })
      timer = setTimeout(() => reject(new OfficePreviewError(TIMEOUT)), 9000)
      worker.once('error', () => reject(new OfficePreviewError(INVALID)))
      worker.once('exit', () => reject(new OfficePreviewError(INVALID)))
      worker.once('message', result => {
        if (result.preview) resolve(result.preview)
        else reject(new OfficePreviewError(result.limited ? LIMIT : INVALID))
      })
    })
  } finally {
    clearTimeout(timer)
    if (abort) signal?.removeEventListener('abort', abort)
    await worker?.terminate().catch(() => {})
    active--
  }
}

if (!isMainThread && workerData?.office) {
  const { format, bytes } = workerData
  convert(format, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
    .then(preview => parentPort.postMessage({ preview }), error => parentPort.postMessage({
      limited: /preview limit|too many document parts/i.test(error?.message ?? '')
    }))
}

module.exports = { OfficePreviewError, readOfficePreview }
