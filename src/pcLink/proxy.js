// A linked PC's connection, once it has opened one of this PC's servers (a saved session or an open
// SSH tab), uses that server as a tab of this PC does: sftp, commands, forwarded ports and, for a
// followed tab, more shells. Everything goes to that server and nowhere else: with no server opened
// every request is refused, and nothing here reaches this PC's own files or network.
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.
const { claim, release } = require('../forwardClaims.js')

/** Channels one connection of a linked PC holds at once (a proxied browser opens many) */
const MAX_CHANNELS = 128
const MAX_FORWARDS = 32

const isPort = (value) => Number.isInteger(value) && value >= 0 && value <= 65535
const quietly = (run) => {
  try {
    run()
  } catch {
    // Already closed
  }
}

/** A session channel and the target's: bytes both ways, the exit status, and either end closing */
function joinSession(channel, stream) {
  channel.pipe(stream)
  stream.pipe(channel, { end: false })
  stream.stderr?.pipe(channel.stderr, { end: false })
  stream.on('exit', (code) => quietly(() => channel.exit(typeof code === 'number' ? code : 1)))
  stream.on('close', () => quietly(() => channel.end()))
  stream.on('error', () => quietly(() => channel.close()))
  channel.on('error', () => quietly(() => stream.close()))
}

function joinTunnel(channel, stream) {
  channel.pipe(stream)
  stream.pipe(channel)
  stream.on('close', () => quietly(() => channel.close()))
  stream.on('error', () => quietly(() => channel.close()))
  channel.on('error', () => quietly(() => stream.close()))
}

/**
 * @param {object} deps
 * @param {object} deps.client the linked PC's connection (an ssh2 server connection)
 * @param {() => boolean} deps.isAllowed still linked and unlocked: asked for every channel
 * @param {(kind: string, more?: object) => void} deps.log what was used, never its content
 */
function createTargetProxy({ client, isAllowed, log = () => {} }) {
  /** The ssh2 client of the server this connection opened, or null */
  let find = () => null
  let followsTab = false
  let isClosed = false
  let channels = 0
  const open = new Set()
  /** `${bindAddr}:${port}` → { conn, port, listener, onGone } */
  const forwards = new Map()
  const noted = new Set()

  const note = (kind, more) => {
    if (noted.has(kind)) return
    noted.add(kind)
    log(kind, more)
  }
  const server = () => (!isClosed && isAllowed() ? find() : null)

  /**
   * Opens a channel on the target and joins it with the one asked for.
   * @param {(conn: object, done: (err: Error | null, stream: object) => void) => void} start
   */
  function through(start, accept, reject, join, joined = () => {}) {
    const conn = channels < MAX_CHANNELS ? server() : null
    if (!conn) return reject?.()
    channels += 1
    let isFree = false
    const free = () => {
      if (isFree) return
      isFree = true
      channels -= 1
    }
    const refuse = () => {
      free()
      if (!isClosed) reject?.()
    }
    try {
      start(conn, (err, stream) => {
        if (err) return refuse()
        const channel = !isClosed && isAllowed() ? accept() : null
        if (!channel) {
          quietly(() => stream.close())
          return refuse()
        }
        const end = () => {
          quietly(() => stream.close())
          quietly(() => channel.close())
        }
        open.add(end)
        channel.on('close', () => {
          free()
          open.delete(end)
          quietly(() => stream.close())
        })
        join(channel, stream)
        return joined(channel, stream)
      })
    } catch {
      // The target's connection ended meanwhile
      refuse()
    }
    return undefined
  }

  const ptyOf = (size) => ({ term: size.term || 'xterm-256color', cols: size.cols, rows: size.rows })

  function exec(command, size, accept, reject) {
    const options = size.term ? { pty: ptyOf(size) } : {}
    through((conn, done) => conn.exec(command, options, done), accept, reject, joinSession, (channel, stream) => {
      if (size.term) size.apply = () => quietly(() => stream.setWindow(size.rows, size.cols, 0, 0))
    })
  }

  /** Another shell of a followed tab's server (a split pane): the tab's own shell is shared by `serveTab` */
  function shell(size, accept, reject) {
    if (!followsTab) return reject?.()
    return through((conn, done) => conn.shell(ptyOf(size), done), accept, reject, joinSession, (channel, stream) => {
      size.apply = () => quietly(() => stream.setWindow(size.rows, size.cols, 0, 0))
    })
  }

  function subsystem(name, accept, reject) {
    if (name !== 'sftp') return reject?.()
    note('sftp')
    return through((conn, done) => conn.subsys('sftp', done), accept, reject, joinSession)
  }

  /** `ssh -L`, `-D` and database tunnels: the connection is made from the target, never from this PC */
  function tcpip(accept, reject, info) {
    note('tunnel')
    through((conn, done) => conn.forwardOut(info.srcIP, info.srcPort, info.destIP, info.destPort, done), accept, reject, joinTunnel)
  }

  /** A connection to a port the target forwards for this PC: carried back to it */
  function carry(bindAddr, port, info, acceptIncoming, rejectIncoming) {
    if (!server() || channels >= MAX_CHANNELS) return rejectIncoming()
    channels += 1
    try {
      return client.forwardOut(bindAddr, port, info.srcIP, info.srcPort, (err, channel) => {
        if (err) {
          channels -= 1
          return rejectIncoming()
        }
        const stream = acceptIncoming()
        const end = () => {
          quietly(() => stream.close())
          quietly(() => channel.close())
        }
        open.add(end)
        channel.on('close', () => {
          channels -= 1
          open.delete(end)
          quietly(() => stream.close())
        })
        return joinTunnel(channel, stream)
      })
    } catch {
      channels -= 1
      return rejectIncoming()
    }
  }

  function drop(key, { cancel = true } = {}) {
    const forward = forwards.get(key)
    if (!forward) return false
    forwards.delete(key)
    const { conn, port, listener, onGone } = forward
    conn.removeListener('tcp connection', listener)
    conn.removeListener('close', onGone)
    release(conn, forward.bindAddr, port)
    if (cancel) quietly(() => conn.unforwardIn(forward.bindAddr, port, () => {}))
    return true
  }

  function listen(bindAddr, bindPort, done) {
    const conn = server()
    if (!conn) return done(null)
    try {
      return conn.forwardIn(bindAddr, bindPort, (err, actual) => {
        if (err) return done(null)
        const port = actual || bindPort
        if (!server()) {
          quietly(() => conn.unforwardIn(bindAddr, port, () => {}))
          return done(null)
        }
        const key = `${bindAddr}:${port}`
        const listener = (info, accept, reject) => {
          // ssh2 reports the address the forward was asked for
          if (info.destPort === port && info.destIP === bindAddr) carry(bindAddr, port, info, accept, reject)
        }
        // The shell whose connection held the port closed: another one of this connection takes over
        const onGone = () => {
          drop(key, { cancel: false })
          listen(bindAddr, port, () => {})
        }
        claim(conn, bindAddr, port)
        conn.on('tcp connection', listener)
        conn.once('close', onGone)
        forwards.set(key, { conn, bindAddr, port, listener, onGone })
        return done(port)
      })
    } catch {
      return done(null)
    }
  }

  /** `ssh -R`: the port is opened on the target, and what comes there goes to this PC */
  function request(accept, reject, name, info) {
    const bindAddr = String(info?.bindAddr ?? '')
    const bindPort = info?.bindPort
    if (!isPort(bindPort) || bindAddr.length > 255) return reject?.()
    if (name === 'cancel-tcpip-forward') return drop(`${bindAddr}:${bindPort}`) ? accept?.() : reject?.()
    if (name !== 'tcpip-forward' || forwards.size >= MAX_FORWARDS) return reject?.()
    note('forward', { port: bindPort })
    return listen(bindAddr, bindPort, (port) => (port === null ? reject?.() : accept?.(port)))
  }

  return {
    /** The server this connection opened: from now on its channels may be used */
    use(findConnection, { isTab = false } = {}) {
      find = findConnection
      followsTab = isTab
    },
    exec,
    shell,
    subsystem,
    tcpip,
    request,
    close() {
      isClosed = true
      for (const key of [...forwards.keys()]) drop(key)
      for (const end of open) end()
      open.clear()
    }
  }
}

module.exports = { createTargetProxy, MAX_CHANNELS, MAX_FORWARDS }
