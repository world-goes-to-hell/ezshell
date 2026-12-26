// What this PC knows for PC linking: its own SSH identity, the linked PCs and the one-time
// registration code. Kept in userData/pc-link.json; private keys and the authenticator secret are
// sealed by the OS and never written in plain. Design: docs/plan/2026-12-24-pc-link.md
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.
const crypto = require('crypto')
const fs = require('fs')
const { utils } = require('ssh2')
const totp = require('../remoteAccess/totp.js')

/** 8722 is the phone's remote access, 8723 the AI assistant API */
const DEFAULT_PORT = 8724
/** 2.49.0 used the assistant API's port: nothing but the default ever wrote it, so it is moved */
const FIRST_DEFAULT_PORT = 8723
/** The link may be made at one PC and pasted at the other hours later; the authenticator code is asked too */
const PAIRING_MS = 24 * 60 * 60 * 1000
const MAX_PAIRING_FAILURES = 5
const MAX_PEERS = 8
/**
 * Ports this PC asks another SSH server to listen on (relay, or the way back through a tunnel).
 * Below the ranges Windows reserves (Hyper-V takes blocks out of 49152 and up, and more).
 */
const PUBLISH_PORT_MIN = 21000
const PUBLISH_PORT_MAX = 28999

const sameSecret = (a, b) => typeof a === 'string' && typeof b === 'string'
  && crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest())

const cleanName = (name, fallback = 'PC') => String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40) || fallback

/** The public half of an OpenSSH key line as the bytes SSH sends, or null when it is not one */
function publicKeyBytes(line) {
  const parsed = utils.parseKey(String(line ?? ''))
  if (parsed instanceof Error || Array.isArray(parsed) || parsed.type !== 'ssh-ed25519') return null
  return parsed.getPublicSSH()
}

const fingerprintOf = (bytes) => crypto.createHash('sha256').update(bytes).digest('base64')

const isPort = (port) => Number.isInteger(port) && port >= 1024 && port <= 65535

/**
 * A new ed25519 key pair that can be read back. ssh2's generator makes one that cannot be parsed
 * about once in 250 times (seen 2026-12-24): such a PC could never be linked, so it is made again.
 */
function generateKey(generate = () => utils.generateKeyPairSync('ed25519')) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const pair = generate()
    if (publicKeyBytes(pair.public) && !(utils.parseKey(pair.private) instanceof Error)) return pair
  }
  throw new Error('PC 연동에 쓸 키를 만들지 못했습니다.')
}

/**
 * @param {object} options
 * @param {string} options.filePath
 * @param {{ isAvailable?: () => boolean, seal: (text: string) => string | null, unseal: (sealed: string) => string | null }} options.sealer
 */
function createPcLinkStore({ filePath, sealer, now = Date.now, randomBytes = crypto.randomBytes, defaultName = 'PC' }) {
  let state = { enabled: false, port: DEFAULT_PORT, name: '', identity: null, relay: null, sealedPeers: null }
  try {
    const saved = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
    if (saved && typeof saved === 'object') {
      state = {
        enabled: saved.enabled === true,
        port: isPort(saved.port) && saved.port !== FIRST_DEFAULT_PORT ? saved.port : DEFAULT_PORT,
        name: typeof saved.name === 'string' ? saved.name : '',
        identity: saved.identity && typeof saved.identity.hostPublic === 'string' ? saved.identity : null,
        relay: saved.relay && typeof saved.relay.sessionId === 'string' && isPort(saved.relay.port) ? saved.relay : null,
        // Sealed like the keys: a key written into the file by hand must not become a linked PC
        sealedPeers: typeof saved.sealedPeers === 'string' ? saved.sealedPeers : null
      }
    }
  } catch {
    // No file yet, or unreadable: linking starts switched off with nobody linked
  }
  // Memory only: gone after use, a restart or a newer one
  let pairing = null
  // The private half of the identity, opened (memory only)
  let opened = null

  const save = (next) => {
    state = next
    fs.writeFileSync(filePath, JSON.stringify(state, null, 2), { encoding: 'utf-8', mode: 0o600 })
  }

  let openedPeers = { sealed: null, list: [] }
  function readPeers() {
    const sealed = state.sealedPeers
    if (!sealed) return []
    if (openedPeers.sealed === sealed) return openedPeers.list
    try {
      const list = JSON.parse(sealer.unseal(sealed)).filter((peer) => peer && typeof peer.id === 'string' && typeof peer.fingerprint === 'string')
      openedPeers = { sealed, list }
      return list
    } catch {
      // Not openable now (before the OS store is ready, or another account): looked at again next time
      return []
    }
  }

  function writePeers(list) {
    const sealed = sealer.seal(JSON.stringify(list))
    if (!sealed) throw new Error('이 PC 에서는 연동 목록을 안전하게 보관할 수 없습니다.')
    openedPeers = { sealed, list }
    save({ ...state, sealedPeers: sealed })
  }

  function makeIdentity() {
    const host = generateKey()
    const user = generateKey()
    const secrets = { hostKey: host.private, userKey: user.private, totpSecret: totp.generateSecret() }
    const sealed = sealer.seal(JSON.stringify(secrets))
    if (!sealed) throw new Error('이 PC 에서는 비밀 키를 안전하게 보관할 수 없어 PC 연동을 켤 수 없습니다.')
    return { identity: { hostPublic: host.public, userPublic: user.public, sealed }, secrets }
  }

  /** The private keys and the authenticator secret, or null when there is no identity or it cannot be opened */
  function secrets() {
    if (!opened && state.identity) {
      try {
        const text = sealer.unseal(state.identity.sealed)
        opened = text ? JSON.parse(text) : null
      } catch {
        // Sealed by another Windows account, or the OS store is not available
      }
    }
    return opened
  }

  function setEnabled(enabled) {
    const on = enabled === true
    if (on && !secrets()) {
      const made = makeIdentity()
      opened = made.secrets
      // A new identity cannot be what the linked PCs registered: they are dropped with the old one
      save({ ...state, enabled: true, identity: made.identity, sealedPeers: null })
      return
    }
    save({ ...state, enabled: on })
  }

  function setName(name) {
    save({ ...state, name: cleanName(name, '') })
  }

  const randomPublishPort = () => PUBLISH_PORT_MIN + randomBytes(4).readUInt32BE(0) % (PUBLISH_PORT_MAX - PUBLISH_PORT_MIN + 1)

  /** The SSH server this PC keeps itself reachable on, as a saved session's id; null for none */
  function setRelay(sessionId) {
    if (!sessionId) return save({ ...state, relay: null })
    const port = state.relay?.port ?? randomPublishPort()
    save({ ...state, relay: { sessionId: String(sessionId), port } })
  }

  /** A new one-time code; the one before stops working */
  function startPairing() {
    pairing = { code: randomBytes(18).toString('base64url'), expiresAt: now() + PAIRING_MS, failures: 0, counter: -1 }
    return { code: pairing.code, expiresAt: pairing.expiresAt }
  }

  /**
   * Whether the one-time code and the authenticator's code are both right. The code then stops
   * working; five wrong tries cancel it.
   */
  function redeemPairing(code, otp) {
    const keys = secrets()
    if (!pairing || now() >= pairing.expiresAt || !keys) return false
    // The code is 144 random bits: a wrong one is noise from someone who never saw the link, and must
    // not cancel it. Only tries at the authenticator code are counted.
    if (!sameSecret(code, pairing.code)) return false
    const counter = totp.verify(keys.totpSecret, otp, { now: now(), afterCounter: pairing.counter })
    if (counter === null) {
      const failures = pairing.failures + 1
      pairing = failures >= MAX_PAIRING_FAILURES ? null : { ...pairing, failures }
      return false
    }
    pairing = null
    return true
  }

  /**
   * Registers a linked PC, replacing an earlier record of the same PC (its host key).
   * @param {{ name, publicKey, hostPublicKey, route, publish }} peer
   */
  function addPeer({ name, publicKey, hostPublicKey, route, publish = null }) {
    const user = publicKeyBytes(publicKey)
    const host = publicKeyBytes(hostPublicKey)
    if (!user || !host) throw new Error('상대 PC 의 키를 읽을 수 없습니다.')
    const fingerprint = fingerprintOf(host)
    const others = readPeers().filter((peer) => peer.fingerprint !== fingerprint)
    if (others.length >= MAX_PEERS) throw new Error(`연동할 수 있는 PC 는 ${MAX_PEERS}대까지입니다. 쓰지 않는 PC 를 해제하세요.`)
    const record = { id: randomBytes(8).toString('hex'), name: cleanName(name), fingerprint, publicKey: String(publicKey).trim(), route, publish, createdAt: now() }
    writePeers([...others, record])
    return record
  }

  function removePeer(id) {
    writePeers(readPeers().filter((peer) => peer.id !== id))
  }

  /** The linked PC that owns this key (the bytes SSH sent), or null */
  function peerByKey(bytes) {
    return readPeers().find((peer) => publicKeyBytes(peer.publicKey)?.equals(bytes)) ?? null
  }

  return {
    setEnabled,
    setName,
    setRelay,
    startPairing,
    cancelPairing: () => { pairing = null },
    redeemPairing,
    addPeer,
    removePeer,
    peerByKey,
    secrets,
    publishPort: randomPublishPort,
    peer: (id) => readPeers().find((peer) => peer.id === id) ?? null,
    peers: readPeers,
    get enabled() { return state.enabled },
    get port() { return state.port },
    get name() { return state.name || defaultName },
    get relay() { return state.relay },
    get hostPublicKey() { return state.identity?.hostPublic ?? null },
    get userPublicKey() { return state.identity?.userPublic ?? null },
    get fingerprint() {
      const bytes = state.identity ? publicKeyBytes(state.identity.hostPublic) : null
      return bytes ? fingerprintOf(bytes) : null
    }
  }
}

module.exports = { createPcLinkStore, generateKey, publicKeyBytes, fingerprintOf, cleanName, isPort, DEFAULT_PORT, PAIRING_MS, MAX_PAIRING_FAILURES, MAX_PEERS }
