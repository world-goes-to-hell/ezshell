// How this PC reaches a linked PC, and how it keeps itself reachable.
// Routes: `direct` (the other PC's Tailscale address), `loopback` (a way back that the other PC
// opened on this one) and `tunnel` (through a saved SSH session: the other PC itself, or a relay
// server both can reach). Publishing asks a saved session's server to listen on its loopback and
// hands what arrives there to this PC's own server.
// Nobody may be looking when these connect, so only saved host keys are accepted.
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.
const fs = require('fs')
const net = require('net')
const { connectOnce } = require('../remoteAccess/shells.js')
const { isTailnetAddress } = require('../remoteAccess/tailnet.js')
const { buildOptions, describeSshError } = require('../sshConnectionTest.js')
const { withHostKeyCheck, isHostKeyError } = require('../hostKeys/hostKeyCheck.js')

const CONNECT_TIMEOUT_MS = 20000
const RETRY_MIN_MS = 5000
const RETRY_MAX_MS = 60000
const PORT_TRIES = 4

const MESSAGES = {
  unknownSession: '거쳐 갈 저장 세션을 찾을 수 없습니다.',
  hostKey: '거쳐 갈 서버의 호스트 키가 저장되어 있지 않거나 바뀌었습니다. 그 세션에 한 번 접속해 확인한 뒤 다시 시도하세요.',
  tunnel: '거쳐 갈 서버에서 상대 PC 로 가는 길을 열지 못했습니다. 상대 PC 의 ezShell 이 켜져 있는지, 서버가 포트 전달을 허용하는지 확인하세요.',
  publish: '서버가 포트를 열어 주지 않았습니다. 서버의 AllowTcpForwarding 설정을 확인하세요.',
  unreachable: '상대 PC 에 연결하지 못했습니다. 상대 PC 가 켜져 있고 PC 연동이 켜져 있는지 확인하세요.',
  badRoute: '연결 방법을 알 수 없습니다. 연동을 해제하고 다시 연동하세요.'
}

/**
 * @param {object} deps
 * @param {(id: string) => object | null} deps.findSession a decrypted saved session
 * @param {object} deps.hostKeys the app's host key store
 */
function createRoutes({ findSession, hostKeys, readFile = fs.readFileSync, connect = connectOnce, retryMs = RETRY_MIN_MS }) {
  async function connectSaved(sessionId) {
    const session = findSession(sessionId)
    if (!session) throw new Error(MESSAGES.unknownSession)
    const options = buildOptions({ ...session, connectTimeout: CONNECT_TIMEOUT_MS }, readFile)
    try {
      return await withHostKeyCheck({ store: hostKeys }, (verifierFor) => connect(options, verifierFor))
    } catch (err) {
      throw new Error(isHostKeyError(err) ? MESSAGES.hostKey : describeSshError(err).error)
    }
  }

  const tcp = (port, host) => new Promise((resolve, reject) => {
    const socket = net.connect(port, host)
    const fail = () => {
      socket.destroy()
      reject(new Error(MESSAGES.unreachable))
    }
    const timer = setTimeout(fail, CONNECT_TIMEOUT_MS)
    socket.once('error', fail)
    socket.once('connect', () => {
      clearTimeout(timer)
      socket.off('error', fail)
      socket.on('error', () => socket.destroy())
      resolve({ sock: socket, close: () => socket.destroy() })
    })
  })

  /** A port that this session's server does open on request, so a link is not made with one it never will */
  async function findPublishPort(sessionId, pickPort) {
    const connection = await connectSaved(sessionId)
    const { client } = connection
    try {
      for (let attempt = 0; attempt < PORT_TRIES; attempt += 1) {
        const port = pickPort()
        const isOpen = await new Promise((resolve) => client.forwardIn('127.0.0.1', port, (err) => resolve(!err)))
        if (!isOpen) continue
        await new Promise((resolve) => client.unforwardIn('127.0.0.1', port, () => resolve()))
        return port
      }
      throw new Error(MESSAGES.publish)
    } finally {
      connection.clients.forEach((item) => item.end())
    }
  }

  /** A stream to the linked PC's server, with `close` for what was opened to get it */
  async function openSocket(route) {
    if (route?.kind === 'direct' && isTailnetAddress(route.host)) return tcp(route.port, route.host)
    if (route?.kind === 'loopback') return tcp(route.port, '127.0.0.1')
    if (route?.kind !== 'tunnel') throw new Error(MESSAGES.badRoute)
    const connection = await connectSaved(route.sessionId)
    const close = () => connection.clients.forEach((client) => client.end())
    connection.client.on('error', close)
    return new Promise((resolve, reject) => {
      connection.client.forwardOut('127.0.0.1', 0, '127.0.0.1', route.port, (err, stream) => {
        if (err) {
          close()
          return reject(new Error(MESSAGES.tunnel))
        }
        return resolve({ sock: stream, close })
      })
    })
  }

  /**
   * Keeps this PC reachable through saved sessions' servers, reconnecting until told otherwise.
   * @param {() => number} localPort where this PC's own server listens
   */
  function createPublisher({ localPort, onChange = () => {} }) {
    const entries = new Map()

    function carry(entry, info, accept, reject) {
      if (info.destPort !== entry.port) return reject()
      const stream = accept()
      const local = net.connect(localPort(), '127.0.0.1')
      const end = () => {
        stream.destroy()
        local.destroy()
      }
      local.on('error', end)
      stream.on('error', end)
      local.on('close', end)
      stream.on('close', end)
      return stream.pipe(local).pipe(stream)
    }

    function retry(entry, error) {
      if (entry.isStopped || entry.timer) return
      entry.isUp = false
      entry.error = error
      entry.connection?.clients.forEach((client) => client.end())
      entry.connection = null
      entry.timer = setTimeout(() => {
        entry.timer = null
        void open(entry)
      }, entry.delay)
      entry.timer.unref?.()
      entry.delay = Math.min(entry.delay * 2, RETRY_MAX_MS)
      onChange()
    }

    async function open(entry) {
      let connection
      try {
        connection = await connectSaved(entry.sessionId)
      } catch (err) {
        return retry(entry, err.message)
      }
      if (entry.isStopped) return connection.clients.forEach((client) => client.end())
      entry.connection = connection
      const { client } = connection
      const lost = () => {
        if (entry.connection === connection) retry(entry, '서버와의 연결이 끊겼습니다.')
      }
      client.on('close', lost)
      client.on('error', lost)
      client.on('tcp connection', (info, accept, reject) => carry(entry, info, accept, reject))
      return client.forwardIn('127.0.0.1', entry.port, (err) => {
        if (entry.connection !== connection) return
        if (err) return retry(entry, MESSAGES.publish)
        entry.isUp = true
        entry.error = null
        entry.delay = retryMs
        onChange()
      })
    }

    function close(entry) {
      entry.isStopped = true
      clearTimeout(entry.timer)
      entry.connection?.clients.forEach((client) => client.end())
      entry.connection = null
    }

    /** @param {Array<{ sessionId: string, port: number }>} wanted what should be open now */
    function sync(wanted) {
      const next = new Map(wanted.map((item) => [`${item.sessionId}:${item.port}`, item]))
      for (const [key, entry] of entries) {
        if (next.has(key)) continue
        close(entry)
        entries.delete(key)
      }
      for (const [key, { sessionId, port }] of next) {
        if (entries.has(key)) continue
        const entry = { sessionId, port, connection: null, timer: null, delay: retryMs, isUp: false, isStopped: false, error: null }
        entries.set(key, entry)
        void open(entry)
      }
    }

    return {
      sync,
      stop: () => sync([]),
      status: () => [...entries.values()].map(({ sessionId, port, isUp, error }) => ({ sessionId, port, isUp, error }))
    }
  }

  return { openSocket, createPublisher, findPublishPort }
}

module.exports = { createRoutes, MESSAGES }
