// This PC talking to a linked PC's server (server.js), over a socket that routes.js opened.
// The other side's host key must be the one in the link: a different one is never accepted.
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.
const { Client } = require('ssh2')
const { readJsonLines } = require('./lines.js')
const { SSH_ALGORITHMS } = require('../sshAlgorithms.js')
const { fingerprintOf } = require('./store.js')
const { PAIR_USER } = require('./server.js')

const READY_TIMEOUT_MS = 20000
const KEEPALIVE_MS = 15000
const MAX_REPLY_BYTES = 4 * 1024 * 1024
// A chat's first frame holds the end of a transcript: a few MB of it
const MAX_CHAT_LINE = 16 * 1024 * 1024

const MESSAGES = {
  fingerprint: '상대 PC 의 키가 연동할 때와 다릅니다. 접속하지 않았습니다.',
  refused: '상대 PC 가 거절했습니다. 연동이 해제되었거나 상대 PC 가 잠겨 있을 수 있습니다.',
  pairRefused: '등록하지 못했습니다. 링크가 만료되었거나 이미 쓰였거나, 인증 앱의 코드가 맞지 않습니다.',
  reply: '상대 PC 의 답을 읽지 못했습니다.'
}

/**
 * @param {object} options
 * @param {object} options.sock a stream to the other PC's server
 * @param {string} options.fingerprint of its host key
 * @param {string} [options.privateKey] this PC's key, for a linked PC
 * @param {{ code: string, otp: string }} [options.pairing] for linking
 */
function connectPeer({ sock, fingerprint, privateKey = null, pairing = null, createClient = () => new Client() }) {
  return new Promise((resolve, reject) => {
    const conn = createClient()
    let mismatched = false
    conn.on('ready', () => resolve(conn))
    conn.on('error', (err) => {
      if (mismatched) return reject(new Error(MESSAGES.fingerprint))
      if (err.level === 'client-authentication') return reject(new Error(pairing ? MESSAGES.pairRefused : MESSAGES.refused))
      return reject(new Error(`상대 PC 에 연결하지 못했습니다. ${err.message}`))
    })
    conn.connect({
      sock,
      algorithms: SSH_ALGORITHMS,
      readyTimeout: READY_TIMEOUT_MS,
      keepaliveInterval: KEEPALIVE_MS,
      keepaliveCountMax: 3,
      hostVerifier: (key) => {
        mismatched = fingerprintOf(key) !== fingerprint
        return !mismatched
      },
      ...(pairing ? { username: PAIR_USER, password: `${pairing.code}\n${pairing.otp}` } : { username: 'ezshell', privateKey })
    })
  })
}

/** Runs one command and reads its JSON answer */
function request(conn, command, body = null) {
  return new Promise((resolve, reject) => {
    conn.exec(command, (err, channel) => {
      if (err) return reject(new Error(MESSAGES.refused))
      const chunks = []
      let bytes = 0
      channel.on('data', (data) => {
        bytes += data.length
        if (bytes > MAX_REPLY_BYTES) return channel.close()
        chunks.push(data)
      })
      channel.on('close', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8')))
        } catch {
          reject(new Error(MESSAGES.reply))
        }
      })
      return channel.end(body === null ? undefined : JSON.stringify(body))
    })
  })
}

/** A shell of the other PC's saved session (`open`) or one of its open tabs (`tab`) */
function openChannel(conn, kind, id, { cols = 80, rows = 24 } = {}) {
  return new Promise((resolve, reject) => {
    conn.exec(`ezshell-${kind} ${id}`, { pty: { term: 'xterm-256color', cols, rows } }, (err, channel) => (
      err ? reject(new Error(MESSAGES.refused)) : resolve(channel)
    ))
  })
}

const listPeer = (conn) => request(conn, 'ezshell-list')
const pairPeer = (conn, body) => request(conn, 'ezshell-pair', body)
/** Where the other PC lets a new agent start, and starting one there */
const listPlaces = (conn) => request(conn, 'ezshell-places')
const startPeerAgent = (conn, kind, key) => request(conn, `ezshell-start ${kind} ${key}`)
const runPeerPreset = (conn, action, treeId, presetId) => request(conn, `ezshell-run ${action} ${treeId} ${presetId}`)
/** Asks the other PC to drop this one; a PC that cannot be reached keeps a record that no longer works */
const unpairPeer = (conn) => new Promise((resolve) => {
  conn.exec('ezshell-unpair', (err, channel) => {
    if (err) return resolve()
    channel.on('close', resolve)
    return channel.resume()
  })
})

/** One agent chat of the other PC: its messages come to onMessage, ours go with send */
function openChat(conn, shellId, { onMessage, onClose }) {
  return new Promise((resolve, reject) => {
    conn.exec(`ezshell-chat ${shellId}`, (err, channel) => {
      if (err) return reject(new Error('상대 PC 가 채팅을 열지 않았습니다. 한 PC 에서 4개까지 열 수 있습니다.'))
      readJsonLines(channel, MAX_CHAT_LINE, onMessage, () => channel.close())
      channel.on('close', onClose)
      return resolve({
        send: (message) => channel.write(`${JSON.stringify(message)}\n`),
        close: () => channel.close()
      })
    })
  })
}

module.exports = { connectPeer, openChat, listPeer, pairPeer, unpairPeer, openChannel, listPlaces, startPeerAgent, runPeerPreset, MESSAGES }
