'use strict'

const path = require('node:path')

const FAMILIES = Object.freeze({
  docx: 'document', hwp: 'document', hwpx: 'document', odt: 'document', rtf: 'document',
  eml: 'document', epub: 'document',
  xlsx: 'spreadsheet', ods: 'spreadsheet',
  pptx: 'presentation', odp: 'presentation'
})
const MAX_OFFICE_BYTES = 20 * 1024 * 1024

function officeFormatOf(name) {
  const format = path.extname(name).slice(1).toLowerCase()
  return Object.hasOwn(FAMILIES, format) ? format : null
}

module.exports = { officeFormatOf, FAMILIES, MAX_OFFICE_BYTES }
