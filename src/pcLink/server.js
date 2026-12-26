// What a linked PC talks to: a small SSH server with a few commands of its own and no shell, files or
// network of this PC. A connection that opened one of this PC's saved sessions or SSH tabs may also
// use that server (sftp, commands, forwarding: proxy.js). A linked PC signs in with its registered
// key; a PC being linked signs in with the one-time code and the authenticator's code, and may only
// register.
// It does not depend on Electron: what it serves is given in `backend`.
// Design: docs/plan/2026-12-24-pc-link.md
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.
const net = require('net')
const { randomUUID } = require('node:crypto')
const { serveChat } = require('./chatChannel.js')
const { createTargetProxy } = require('./proxy.js')
const { StringDecoder } = require('string_decoder')
const { Server, utils } = require('ssh2')

const AUTH_TIMEOUT_MS = 20000
const KEEPALIVE_MS = 30000
/** Connections that have not signed in yet */
const MAX_WAITING = 10
// An unlinked or unpaired connection is closed for good this long after it was told to end
const CUT_AFTER_MS = 1000
/** Tabs one linked PC may follow at once */
const MAX_TABS = 12
// Agent chats of one linked PC, over all its connections
const MAX_CHATS = 4
// Opens and actions of its chats in a minute: far above what a person does, and it bounds the log
const MAX_CHAT_REQUESTS = 60
const MAX_REQUEST_BYTES = 8 * 1024
/** A linked PC that stopped reading a tab: the channel is closed before main's memory fills */
const MAX_TAB_BACKLOG = 4 * 1024 * 1024
const PAIR_USER = 'pair'

// Agents a linked PC may start on this one
const MAX_STARTS = 5
const START_WINDOW_MS = 10 * 60_000
const MESSAGES = {
  noTab: '켜 둔 탭을 찾을 수 없습니다. 상대 PC 에서 닫았을 수 있습니다.',
  tooManyTabs: `이어 보는 탭은 ${MAX_TABS}개까지입니다.`,
  tooManyStarts: `상대 PC 에서 새 작업은 10분에 ${MAX_STARTS}번까지 시작할 수 있습니다.`,
  tooManyRequests: '요청이 너무 잦습니다. 잠시 뒤에 다시 해 주세요.'
}

const COMMAND = /^ezshell-(list|open|tab|chat|places|start|run|pair|unpair)(?: ([^\u0000-\u001f]{1,200}))?$/

/**
 * @param {object} deps
 * @param {object} deps.store pcLink/store.js
 * @param {object} deps.backend `list()`, `shells` (remoteAccess/shells.js), `tabs.attach(id, handlers)` and `tabs.write(id, data)`
 * @param {(request: object) => object} deps.onPair registers the PC that just proved the code; returns the answer for it
 * @param {(peerId: string) => void} deps.onUnpair the linked PC asked to be removed
 */
function createPcLinkServer({ store, backend, onPair, onUnpair = () => {}, isLocked = () => false, log = () => {}, onChange = () => {}, authTimeoutMs = AUTH_TIMEOUT_MS }) {
  let ssh = null
  let listeners = []
  const clients = new Set()
  // Both keyed by the caller's address and port: every open socket, and those not signed in yet.
  // ssh2 reports a connection only after its greeting, so the limits start at the socket.
  const sockets = new Map()
  const unsigned = new Map()

  function signedIn(key) {
    clearTimeout(unsigned.get(key)?.timer)
    unsigned.delete(key)
  }

  /** Ends a connection whether or not the other side cooperates */
  function cut(client) {
    client.end()
    setTimeout(() => client.socket?.destroy(), CUT_AFTER_MS).unref?.()
  }

  function authenticate(client, context) {
    if (isLocked()) return context.reject()
    if (context.method === 'password' && context.username === PAIR_USER) {
      // One try per connection
      if (client.hasTriedPairing) return context.reject()
      client.hasTriedPairing = true
      const [code, otp] = String(context.password).split('\n')
      if (!store.redeemPairing(code, otp)) {
        log('pair-failed')
        return context.reject()
      }
      client.isPairing = true
      return context.accept()
    }
    if (context.method !== 'publickey') return context.reject(['publickey', 'password'])
    const peer = store.peerByKey(context.key.data)
    if (!peer) return context.reject(['publickey'])
    // Without a signature the client is only asking whether this key would do
    if (context.signature) {
      const key = utils.parseKey(peer.publicKey)
      if (key.verify(context.blob, context.signature, context.hashAlgo) !== true) return context.reject(['publickey'])
      client.peerId = peer.id
      client.peerName = peer.name
    }
    return context.accept()
  }

  /** Still a linked PC, and the app unlocked: looked at again for every channel and every input */
  const isAllowed = (client) => !isLocked() && Boolean(client.peerId) && Boolean(store.peer(client.peerId))

  function finish(channel, code, text) {
    if (!channel) return
    if (text) channel.write(`\r\n${text}\r\n`)
    channel.exit(code)
    channel.end()
  }

  async function serveShell(client, sessionId, size, accept) {
    const { shells } = backend
    const early = []
    const input = new StringDecoder('utf8')
    let channel = null
    let shellId = null
    let ended = false
    let isPaused = false
    const send = (text) => {
      if (channel.write(text) || shellId === null || isPaused) return
      isPaused = true
      shells.setPaused(shellId, client, true)
      channel.once('drain', () => {
        isPaused = false
        shells.setPaused(shellId, client, false)
      })
    }
    try {
      const opened = await shells.open(sessionId, {
        cols: size.cols,
        rows: size.rows,
        owner: client,
        onData: (text) => (channel ? send(text) : early.push(text)),
        onClose: () => {
          ended = true
          finish(channel, 0)
        }
      })
      shellId = opened.shellId
    } catch (err) {
      finish(accept(), 1, err.message)
      return
    }
    client.proxy.use(() => shells.clientOf?.(client) ?? null)
    channel = accept()
    if (!channel) {
      shells.close(shellId, client)
      return
    }
    log('open', { pc: client.peerName })
    for (const text of early.splice(0)) send(text)
    if (ended) {
      finish(channel, 0)
      return
    }
    size.apply = () => shells.resize(shellId, client, size.cols, size.rows)
    size.apply()
    channel.on('data', (data) => {
      if (isAllowed(client)) shells.write(shellId, client, input.write(data))
    })
    channel.on('close', () => shells.close(shellId, client))
  }

  function serveTab(client, tabId, size, accept) {
    if (client.tabs.size >= MAX_TABS) return finish(accept(), 1, MESSAGES.tooManyTabs)
    const input = new StringDecoder('utf8')
    let channel = null
    const followed = backend.tabs.attach(tabId, {
      onData: (text) => {
        if (!channel) return
        if (channel.writableLength > MAX_TAB_BACKLOG) return channel.close()
        // ssh2 takes writes while the SSH window is open, however much the socket still holds
        if (client.socket?.writableLength > MAX_TAB_BACKLOG) return client.socket.destroy()
        channel.write(text)
      },
      onEnd: () => finish(channel, 0)
    })
    if (!followed) return finish(accept(), 1, MESSAGES.noTab)
    client.proxy.use(() => backend.tabs.connection?.(tabId) ?? null, { isTab: true })
    channel = accept()
    if (!channel) return followed.detach()
    log('tab', { pc: client.peerName })
    client.tabs.add(followed.detach)
    channel.write(followed.snapshot)
    // Only later changes: the size the channel was opened with is a default, not the viewer's window
    size.apply = () => followed.resize?.(size.cols, size.rows)
    channel.on('data', (data) => {
      if (isAllowed(client)) backend.tabs.write(tabId, input.write(data))
    })
    channel.on('close', () => {
      followed.detach()
      client.tabs.delete(followed.detach)
    })
    return undefined
  }

  function servePair(client, accept) {
    const channel = accept()
    if (!channel) return
    const chunks = []
    let bytes = 0
    channel.on('data', (data) => {
      bytes += data.length
      if (bytes > MAX_REQUEST_BYTES) return channel.close()
      chunks.push(data)
    })
    channel.on('end', () => {
      // One registration per code, however many channels the connection opens
      if (!client.isPairing || isLocked()) return finish(channel, 1)
      client.isPairing = false
      let reply
      try {
        reply = { ok: true, ...onPair(JSON.parse(Buffer.concat(chunks).toString('utf-8'))) }
        onChange()
      } catch (err) {
        reply = { ok: false, error: String(err.message).slice(0, 200) }
      }
      channel.end(JSON.stringify(reply))
      channel.exit(0)
    })
  }

  function serveCommand(client, info, size, accept, reject) {
    const match = COMMAND.exec(info.command)
    if (!match) {
      // A command for the server this connection opened; `ezshell-` ones are this PC's only
      if (info.command.startsWith('ezshell-') || !isAllowed(client)) return reject()
      return client.proxy.exec(info.command, size, accept, reject)
    }
    const [, name, argument] = match
    if (name === 'pair') return client.isPairing ? servePair(client, accept) : reject()
    if (!isAllowed(client)) return reject()
    if (name === 'list') {
      const channel = accept()
      if (!channel) return undefined
      return void Promise.resolve()
        .then(() => backend.list())
        .then((list) => answer(channel, isAllowed(client) ? { name: store.name, ...list } : {}))
        .catch((err) => { log('error', { message: String(err.message).slice(0, 200) }); channel.close() })
    }
    if (name === 'unpair') {
      finish(accept(), 0)
      return onUnpair(client.peerId)
    }
    if (name === 'places') return backend.starter ? void servePlaces(client, accept) : reject()
    if (!argument) return reject()
    if (name === 'tab') return serveTab(client, argument, size, accept)
    if (name === 'chat') return followChat(client, argument, accept, reject)
    if (name === 'start') return backend.starter ? void serveStart(client, argument, accept) : reject()
    if (name === 'run') return backend.runs ? void serveRun(client, argument, accept) : reject()
    // Kept for the connection: splitting the pane asks for a plain shell, which is the same session again
    client.sessionId = argument
    return void serveShell(client, argument, size, accept).catch((err) => log('error', { message: String(err.message).slice(0, 200) }))
  }

  /** Writes one JSON answer of a command and ends its channel */
  function answer(channel, value) {
    channel.write(JSON.stringify(value))
    channel.exit(0)
    channel.end()
  }

  async function servePlaces(client, accept) {
    const channel = accept()
    if (!channel) return
    if (!takeChatRequest(client)) return answer(channel, { ok: false, error: MESSAGES.tooManyRequests })
    const places = await backend.starter.places().catch(() => null)
    answer(channel, places && isAllowed(client) ? { ok: true, places } : { ok: false })
  }

  /** peerId → when it asked to start an agent, in the running window */
  const starts = new Map()
  async function serveStart(client, argument, accept) {
    const channel = accept()
    if (!channel) return
    const recent = (starts.get(client.peerId) ?? []).filter((at) => Date.now() - at < START_WINDOW_MS)
    if (recent.length >= MAX_STARTS) return answer(channel, { ok: false, error: MESSAGES.tooManyStarts })
    starts.set(client.peerId, [...recent, Date.now()])
    const [kind, key] = argument.split(' ')
    try {
      const { shellId } = await backend.starter.start(kind, key, () => isAllowed(client))
      log('start', { pc: client.peerName, kind })
      answer(channel, { ok: true, shellId })
    } catch (err) {
      answer(channel, { ok: false, error: String(err.message).slice(0, 200) })
    }
  }

  /** Starting or stopping one of this PC's run configurations: the chat requests' limit is shared */
  async function serveRun(client, argument, accept) {
    const channel = accept()
    if (!channel) return
    if (!takeChatRequest(client)) return answer(channel, { ok: false, error: MESSAGES.tooManyRequests })
    const [action, treeId, presetId] = argument.split(' ')
    const result = await backend.runs.act(treeId, presetId, action, () => isAllowed(client))
      .catch(() => ({ ok: false }))
    if (result.ok) log('run', { pc: client.peerName, action, treeId, presetId })
    answer(channel, result)
  }

  /** peerId → { since, count } of the chat requests in the running minute */
  const chatRequests = new Map()
  function takeChatRequest(client) {
    let window = chatRequests.get(client.peerId)
    if (!window || Date.now() - window.since >= 60_000) chatRequests.set(client.peerId, window = { since: Date.now(), count: 0 })
    window.count += 1
    if (window.count === MAX_CHAT_REQUESTS + 1) log('chat-flood', { pc: client.peerName })
    return window.count <= MAX_CHAT_REQUESTS
  }

  function followChat(client, shellId, accept, reject) {
    const open = [...clients].reduce((sum, other) => sum + (other.peerId === client.peerId ? other.chats.size : 0), 0)
    if (!backend.agents || open >= MAX_CHATS || !takeChatRequest(client)) return reject()
    const channel = accept()
    if (!channel) return undefined
    log('chat', { pc: client.peerName })
    const viewer = `pc:${client.peerId}:${randomUUID()}`
    const stop = serveChat({ channel, socket: client.socket, bridge: backend.agents, viewer, shellId, isAllowed: () => isAllowed(client), take: () => takeChatRequest(client), log: (what, more) => log(what, { pc: client.peerName, ...more }) })
    client.chats.add(stop)
    channel.on('close', () => {
      stop()
      client.chats.delete(stop)
    })
    return undefined
  }

  function serveSession(client, session) {
    const size = { cols: 80, rows: 24, apply: null }
    const resize = (accept, info) => {
      size.cols = info.cols
      size.rows = info.rows
      if (isAllowed(client)) size.apply?.()
      accept?.()
    }
    session.on('pty', (accept, reject, info) => {
      size.term = String(info.term || 'xterm-256color').slice(0, 64)
      resize(accept, info)
    })
    session.on('window-change', (accept, reject, info) => resize(accept, info))
    session.on('exec', (accept, reject, info) => serveCommand(client, info, size, accept, reject))
    session.on('subsystem', (accept, reject, info) => {
      if (!isAllowed(client)) return reject()
      return client.proxy.subsystem(info.name, accept, reject)
    })
    session.on('shell', (accept, reject) => {
      if (!isAllowed(client)) return reject()
      if (!client.sessionId) return client.proxy.shell(size, accept, reject)
      return void serveShell(client, client.sessionId, size, accept).catch((err) => log('error', { message: String(err.message).slice(0, 200) }))
    })
  }

  function onConnection(client, info) {
    const key = `${info.ip}|${info.port}`
    client.socket = sockets.get(key)
    client.tabs = new Set()
    client.chats = new Set()
    client.proxy = createTargetProxy({ client, isAllowed: () => isAllowed(client), log: (what, more) => log(what, { pc: client.peerName, ...more }) })
    clients.add(client)
    client.on('authentication', (context) => authenticate(client, context))
    client.on('ready', () => {
      signedIn(key)
      if (client.peerId) {
        log('connect', { pc: client.peerName })
        onChange()
      }
    })
    // Agent forwarding has no listener: ssh2 refuses it. The rest goes to the opened server or nowhere
    client.on('session', (accept) => serveSession(client, accept()))
    client.on('tcpip', (accept, reject, forwardInfo) => {
      if (!isAllowed(client)) return reject()
      return client.proxy.tcpip(accept, reject, forwardInfo)
    })
    client.on('request', (accept, reject, name, requestInfo) => {
      if (!isAllowed(client)) return reject?.()
      return client.proxy.request(accept, reject, name, requestInfo)
    })
    client.on('error', () => client.end())
    client.on('close', () => {
      signedIn(key)
      clients.delete(client)
      client.proxy.close()
      for (const detach of client.tabs) detach()
      for (const stop of client.chats) stop()
      client.chats.clear()
      client.tabs.clear()
      backend.shells.closeAll(client)
      if (client.peerId) onChange()
    })
  }

  function accept(socket, isAllowedAddress, perAddress) {
    socket.on('error', () => socket.destroy())
    const address = socket.remoteAddress
    const fromThere = [...unsigned.values()].filter((entry) => entry.address === address).length
    if (!isAllowedAddress(address) || isLocked() || unsigned.size >= MAX_WAITING || fromThere >= perAddress) {
      socket.destroy()
      return
    }
    const key = `${address}|${socket.remotePort}`
    const timer = setTimeout(() => socket.destroy(), authTimeoutMs)
    timer.unref?.()
    sockets.set(key, socket)
    unsigned.set(key, { address, timer })
    socket.on('close', () => {
      if (sockets.get(key) !== socket) return
      sockets.delete(key)
      signedIn(key)
    })
    ssh.injectSocket(socket)
  }

  /** @param {Array<{ host: string, port: number, allow: (address: string) => boolean }>} addresses */
  async function start(addresses) {
    stop()
    const secrets = store.secrets()
    if (!secrets) throw new Error('PC 연동의 비밀 키를 열 수 없습니다.')
    ssh = new Server({ hostKeys: [secrets.hostKey], keepaliveInterval: KEEPALIVE_MS, keepaliveCountMax: 3 }, onConnection)
    const ports = []
    for (const { host, port, allow, perAddress = MAX_WAITING } of addresses) {
      const listener = net.createServer((socket) => accept(socket, allow, perAddress))
      await new Promise((resolve, reject) => {
        listener.once('error', reject)
        listener.listen(port, host, resolve)
      })
      listeners.push(listener)
      ports.push(listener.address().port)
    }
    return ports
  }

  function stop() {
    for (const listener of listeners) listener.close()
    listeners = []
    for (const client of clients) client.end()
    for (const socket of sockets.values()) socket.destroy()
    sockets.clear()
    for (const key of [...unsigned.keys()]) signedIn(key)
    backend.shells.closeAll()
    ssh = null
  }

  /** The linked PC was removed: what it has open ends now */
  function disconnectPeer(peerId) {
    for (const client of clients) {
      if (client.peerId !== peerId) continue
      backend.shells.closeAll(client)
      cut(client)
    }
  }

  return {
    start,
    stop,
    disconnectPeer,
    get isRunning() { return listeners.length > 0 },
    connected: () => [...new Set([...clients].map((client) => client.peerId).filter(Boolean))]
  }
}

module.exports = { createPcLinkServer, PAIR_USER, MAX_WAITING, MAX_TABS }
