'use strict'

const PostalMime = require('postal-mime')
const { compile } = require('html-to-text')
const { MAX_OFFICE_BYTES } = require('./format')

const MAX_BODY_CHARACTERS = 160_000
const MAX_HTML_CHARACTERS = 1_000_000
const MAX_HEADER_CHARACTERS = 4096
const MAX_ATTACHMENT_NAMES = 100
const MAIL_HEADERS = new Set([
  'from', 'sender', 'to', 'cc', 'bcc', 'reply-to', 'subject', 'date', 'message-id', 'received', 'mime-version', 'content-type'
])
const MIME_OPTIONS = {
  forceRfc822Attachments: true,
  maxRfc822NestingDepth: 0,
  maxNestingDepth: 24,
  maxPartCount: 512,
  maxHeadersSize: 256 * 1024
}
const htmlToText = compile({
  wordwrap: false,
  limits: { maxDepth: 80 },
  selectors: [
    ...['head', 'script', 'style', 'iframe', 'object', 'embed', 'img', 'svg', 'template', '[hidden]'].map(selector => ({ selector, format: 'skip' })),
    { selector: 'a', options: { ignoreHref: true } }
  ]
})

function formatAddress(address) {
  if (!address) return ''
  if (address.group) return `${address.name}: ${formatAddresses(address.group)};`
  const { name, address: email } = address
  return name && email && name !== email ? `${name} <${email}>` : email || name || ''
}

function formatAddresses(addresses = []) {
  return addresses.map(formatAddress).filter(Boolean).join(', ')
}

function paragraph(text, heading) {
  return { kind: 'paragraph', runs: [{ text }], ...(heading && { heading }) }
}

/** Return a text-only preview. Attachment bytes and HTML stay in the parser. */
async function readMail(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength) throw new Error('Invalid EML message')
  if (bytes.byteLength > MAX_OFFICE_BYTES) throw new Error('EML preview limit')

  const source = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes
  let mail
  try {
    mail = await PostalMime.parse(source, MIME_OPTIONS)
  } catch (error) {
    if (typeof error?.code === 'string' && error.code.startsWith('EMAX')) {
      throw new Error('EML preview limit', { cause: error })
    }
    throw error
  }
  if (!mail.headers.some(({ key }) => MAIL_HEADERS.has(key))) throw new Error('Invalid EML message headers')

  let truncated = false
  const clip = (value, limit) => {
    if (value.length <= limit) return value
    truncated = true
    return value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '')
  }
  const singleLine = value => clip(value.replace(/[\u0000-\u0020\u007f]+/g, ' ').trim(), MAX_HEADER_CHARACTERS)
  const blocks = [paragraph(singleLine(mail.subject || '') || '제목 없음', 1)]
  const headers = [
    ['보낸 사람', formatAddress(mail.from ?? mail.sender)],
    ['받는 사람', formatAddresses(mail.to)],
    ['참조', formatAddresses(mail.cc)],
    ['숨은 참조', formatAddresses(mail.bcc)]
  ]
  for (const [label, value] of headers) {
    const text = singleLine(value)
    if (text) blocks.push({ kind: 'paragraph', runs: [{ text: `${label} `, bold: true }, { text }] })
  }

  const body = mail.text?.trimEnd() || (mail.html && htmlToText(clip(mail.html, MAX_HTML_CHARACTERS)))
  if (body) blocks.push(paragraph(clip(body, MAX_BODY_CHARACTERS).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')))

  const attachments = mail.attachments.filter(file => file.filename || !file.related)
  if (attachments.length) {
    blocks.push(paragraph('첨부파일', 2))
    for (const file of attachments.slice(0, MAX_ATTACHMENT_NAMES)) {
      const name = singleLine(file.filename || '')
      blocks.push(paragraph(name || (file.mimeType === 'message/rfc822' ? '첨부 메일' : '이름 없는 첨부파일')))
    }
    if (attachments.length > MAX_ATTACHMENT_NAMES) truncated = true
  }

  return { kind: 'document', blocks, ...(truncated && { truncated }) }
}

module.exports = { readMail }
