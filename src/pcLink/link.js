// The registration link as one pasteable line. It carries how to reach a PC, the fingerprint of its
// host key and a one-time code. It is read from the clipboard, so every field is checked.
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.
const { isPort, cleanName } = require('./store.js')
const { isTailnetAddress } = require('../remoteAccess/tailnet.js')

const PREFIX = 'ezshell-link:'
const MAX_LINK_CHARS = 2000
const INVALID = 'PC 연동 링크가 아닙니다. 상대 PC 에서 새 링크를 만들어 붙여넣으세요.'

/** @param {{ name, fingerprint, code, port, host?, relayPort? }} info */
function encodeLink({ name, fingerprint, code, port, host = null, relayPort = null }) {
  const body = { v: 1, n: name, f: fingerprint, c: code, p: port, ...(host ? { h: host } : {}), ...(relayPort ? { r: relayPort } : {}) }
  return PREFIX + Buffer.from(JSON.stringify(body), 'utf-8').toString('base64url')
}

/** The link's content; throws with a message for the screen when it is not a usable link */
function decodeLink(text) {
  const line = typeof text === 'string' ? text.trim() : ''
  if (!line.startsWith(PREFIX) || line.length > MAX_LINK_CHARS) throw new Error(INVALID)
  let body
  try {
    body = JSON.parse(Buffer.from(line.slice(PREFIX.length), 'base64url').toString('utf-8'))
  } catch {
    throw new Error(INVALID)
  }
  const isValid = body && body.v === 1 && typeof body.f === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(body.f)
    && typeof body.c === 'string' && /^[A-Za-z0-9_-]{20,64}$/.test(body.c) && isPort(body.p)
    && (body.h === undefined || isTailnetAddress(body.h)) && (body.r === undefined || isPort(body.r))
  if (!isValid) throw new Error(INVALID)
  return { name: cleanName(body.n), fingerprint: body.f, code: body.c, port: body.p, host: body.h ?? null, relayPort: body.r ?? null }
}

module.exports = { encodeLink, decodeLink, PREFIX }
