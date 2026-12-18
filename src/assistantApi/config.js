// AI assistant API settings in userData/assistant-api.json (main process only).
// The token is shown once when it is made; only its SHA-256 is kept, so the file alone lets nobody in.
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.
const fs = require('fs')
const crypto = require('crypto')

const DEFAULT_PORT = 8723
const MIN_PORT = 1024
const MAX_PORT = 65535
const HASH_PATTERN = /^[0-9a-f]{64}$/
const TOKEN_PATTERN = /^[0-9a-f]{64}$/

const isValidPort = value => Number.isInteger(value) && value >= MIN_PORT && value <= MAX_PORT
const hashToken = token => crypto.createHash('sha256').update(String(token)).digest('hex')

function createAssistantApiConfig({ filePath, fileSystem = fs, randomBytes = crypto.randomBytes, now = Date.now }) {
  function read() {
    try {
      const parsed = JSON.parse(fileSystem.readFileSync(filePath, 'utf8'))
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  function sanitize(raw) {
    const tokenHash = typeof raw.tokenHash === 'string' && HASH_PATTERN.test(raw.tokenHash) ? raw.tokenHash : null
    return {
      enabled: raw.enabled === true,
      port: isValidPort(raw.port) ? raw.port : DEFAULT_PORT,
      tokenHash,
      tokenCreatedAt: tokenHash && Number.isFinite(raw.tokenCreatedAt) ? raw.tokenCreatedAt : null
    }
  }

  let current = sanitize(read())

  function save(next) {
    fileSystem.writeFileSync(filePath, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 })
    current = next
    return current
  }

  return {
    get: () => current,
    setEnabled: isEnabled => save({ ...current, enabled: isEnabled === true }),
    setPort(port) {
      if (!isValidPort(port)) throw new Error(`포트는 ${MIN_PORT}~${MAX_PORT} 사이의 정수여야 합니다.`)
      return save({ ...current, port })
    },
    /** A new token: returned this once, the old one stops working */
    newToken() {
      const token = randomBytes(32).toString('hex')
      if (!TOKEN_PATTERN.test(token)) throw new Error('토큰을 만들지 못했습니다.')
      save({ ...current, tokenHash: hashToken(token), tokenCreatedAt: now() })
      return token
    },
    /** Both sides hashed first: the comparison takes the same time whatever was sent */
    tokenMatches(token) {
      if (!current.tokenHash || typeof token !== 'string' || !token) return false
      return crypto.timingSafeEqual(Buffer.from(hashToken(token), 'hex'), Buffer.from(current.tokenHash, 'hex'))
    }
  }
}

module.exports = { createAssistantApiConfig, DEFAULT_PORT, MIN_PORT, MAX_PORT }
