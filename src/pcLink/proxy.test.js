// @vitest-environment node
// The other PC's saved server, reached through a linked PC: real ssh2 on all three sides
// (this PC → the linked PC's server → the target server).
import fs from 'node:fs'
import net from 'node:net'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { Client, Server } from 'ssh2'
import { afterEach, describe, expect, it } from 'vitest'
import { createPcLinkStore, generateKey } from './store.js'
import { createPcLinkServer } from './server.js'
import { connectPeer, openChannel, pairPeer } from './client.js'
import totp from '../remoteAccess/totp.js'

// The same copy of the module the server requires at runtime
const { isClaimed } = createRequire(import.meta.url)('../forwardClaims.js')
const sealer = { seal: (text) => Buffer.from(text).toString('base64'), unseal: (sealed) => Buffer.from(sealed, 'base64').toString() }
const cleanups = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const eventually = async (check) => {
  for (let i = 0; i < 100; i += 1) {
    if (check()) return true
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return false
}

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))

/** The server behind the linked PC: says what reached it */
async function startTarget() {
  const seen = { exec: [], forwards: new Set(), sizes: [] }
  /** port → the connection that asked for it */
  const askers = new Map()
  const ssh = new Server({ hostKeys: [generateKey().private] }, (client) => {
    client.on('error', () => {})
    client.on('authentication', (context) => context.accept())
    client.on('session', (accept) => {
      const session = accept()
      session.on('pty', (acceptPty, reject, info) => { seen.sizes.push([info.cols, info.rows]); acceptPty?.() })
      session.on('window-change', (acceptChange, reject, info) => { seen.sizes.push([info.cols, info.rows]); acceptChange?.() })
      session.on('shell', (acceptShell) => {
        const channel = acceptShell()
        channel.write('대상 셸> ')
        channel.on('data', (data) => channel.write(`받음:${data}`))
      })
      session.on('exec', (acceptExec, reject, info) => {
        seen.exec.push(info.command)
        const channel = acceptExec()
        channel.write(`out:${info.command}`)
        channel.stderr.write('err')
        channel.exit(3)
        channel.end()
      })
      // Only `subsystem`: the bytes come back as they are, which is what a pipe must keep
      session.on('subsystem', (acceptSub) => {
        const channel = acceptSub()
        channel.on('data', (data) => channel.write(data))
        channel.on('end', () => channel.end())
      })
    })
    client.on('tcpip', (acceptTcp, reject, info) => {
      const socket = net.connect(info.destPort, info.destIP)
      socket.once('error', () => reject())
      socket.once('connect', () => {
        const channel = acceptTcp()
        socket.pipe(channel).pipe(socket)
      })
    })
    client.on('request', (acceptRequest, reject, name, info) => {
      if (name === 'tcpip-forward') {
        const port = info.bindPort || 41234
        seen.forwards.add(port)
        askers.set(port, client)
        return acceptRequest?.(port)
      }
      if (name === 'cancel-tcpip-forward') {
        seen.forwards.delete(info.bindPort)
        return acceptRequest?.()
      }
      return reject?.()
    })
  })
  const port = await listen(ssh)
  cleanups.push(() => ssh.close())
  const open = () => new Promise((resolve, reject) => {
    const client = new Client()
    client.on('ready', () => resolve(client))
    client.on('error', reject)
    client.connect({ host: '127.0.0.1', port, username: 'ops', password: 'x' })
    cleanups.push(() => client.end())
  })
  /** Someone connects to a port the target forwards */
  const incoming = (port) => new Promise((resolve, reject) => {
    askers.get(port).forwardOut('127.0.0.1', port, '10.0.0.9', 5555, (err, channel) => (err ? reject(err) : resolve(channel)))
  })
  return { seen, open, incoming }
}

async function startLinkedPc() {
  const target = await startTarget()
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-pc-link-'))
  cleanups.push(() => fs.rmSync(folder, { recursive: true, force: true }))
  const store = createPcLinkStore({ filePath: path.join(folder, 'pc-link.json'), sealer })
  store.setEnabled(true)
  const locked = { value: false }
  const targetClient = await target.open()
  const tabClient = await target.open()
  const owners = new Set()
  const tab = { client: tabClient }
  const shells = {
    async open(sessionId, { owner, onData }) {
      owners.add(owner)
      setTimeout(() => onData('셸> '), 0)
      return { shellId: 'r1' }
    },
    clientOf: (owner) => (owners.has(owner) ? targetClient : null),
    write: () => {},
    resize: () => {},
    setPaused: () => {},
    close: (shellId, owner) => owners.delete(owner),
    closeAll: (owner) => { if (owner === undefined) owners.clear(); else owners.delete(owner) }
  }
  const backend = {
    shells,
    list: () => ({ folders: [], sessions: [], tabs: [] }),
    tabs: {
      attach: (id) => (id === 't1' ? { snapshot: '', resize: () => {}, detach: () => {} } : null),
      write: () => {},
      connection: (id) => (id === 't1' ? tab.client : null)
    }
  }
  const server = createPcLinkServer({
    store,
    backend,
    isLocked: () => locked.value,
    onPair: (request) => {
      store.addPeer({ name: request.name, publicKey: request.userKey, hostPublicKey: request.hostKey, route: { kind: 'loopback', port: 30000 } })
      return { name: store.name }
    }
  })
  const [port] = await server.start([{ host: '127.0.0.1', port: 0, allow: () => true }])
  cleanups.push(() => server.stop())

  const userKey = generateKey()
  const connect = async (options) => {
    const sock = net.connect(port, '127.0.0.1')
    cleanups.push(() => sock.destroy())
    const conn = await connectPeer({ sock, fingerprint: store.fingerprint, ...options })
    conn.on('error', () => {})
    cleanups.push(() => conn.end())
    return conn
  }
  const { code } = store.startPairing()
  const pairing = await connect({ pairing: { code, otp: totp.codeFor(store.secrets().totpSecret, totp.counterAt(Date.now())) } })
  await pairPeer(pairing, { name: 'home', userKey: userKey.public, hostKey: generateKey().public })
  pairing.end()
  return { target, store, server, locked, owners, tab, targetClient, tabClient, connect: () => connect({ privateKey: userKey.private }) }
}

/** A linked PC connection on which a saved session's shell is open */
async function opened(kind = 'open', id = 's1') {
  const pc = await startLinkedPc()
  const conn = await pc.connect()
  const shell = await openChannel(conn, kind, id)
  shell.on('data', () => {})
  return { pc, conn, shell }
}

const run = (conn, command) => new Promise((resolve, reject) => {
  conn.exec(command, (err, channel) => {
    if (err) return reject(err)
    const got = { out: '', err: '', code: null }
    channel.on('data', (data) => { got.out += data })
    channel.stderr.on('data', (data) => { got.err += data })
    channel.on('exit', (code) => { got.code = code })
    return channel.on('close', () => resolve(got))
  })
})
const subsystem = (conn, name = 'sftp') => new Promise((resolve, reject) => conn.subsys(name, (err, channel) => (err ? reject(err) : resolve(channel))))
const forwardOut = (conn, port) => new Promise((resolve, reject) => conn.forwardOut('127.0.0.1', 0, '127.0.0.1', port, (err, channel) => (err ? reject(err) : resolve(channel))))
const forwardIn = (conn, port) => new Promise((resolve, reject) => conn.forwardIn('127.0.0.1', port, (err, actual) => (err ? reject(err) : resolve(actual || port))))
const firstData = (channel) => new Promise((resolve) => channel.once('data', (data) => resolve(data.toString())))

async function echoServer() {
  const sockets = new Set()
  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.on('data', (data) => socket.write(`echo:${data}`))
  })
  const port = await listen(server)
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })
  return port
}

describe('PC link: the linked PC\'s saved server', () => {
  it('gives nothing of the sort to a connection that opened no server', async () => {
    const pc = await startLinkedPc()
    const conn = await pc.connect()
    const port = await echoServer()
    await expect(run(conn, 'whoami')).rejects.toThrow()
    await expect(subsystem(conn)).rejects.toThrow()
    await expect(forwardOut(conn, port)).rejects.toThrow()
    await expect(forwardIn(conn, 42000)).rejects.toThrow()
    expect(pc.target.seen.exec).toEqual([])
  })

  it('runs commands and carries sftp and forwarding on the server the session was opened on', async () => {
    const { pc, conn } = await opened()
    expect(await run(conn, 'docker ps')).toEqual({ out: 'out:docker ps', err: 'err', code: 3 })
    const sftp = await subsystem(conn)
    sftp.write('바이트 그대로')
    expect(await firstData(sftp)).toBe('바이트 그대로')
    const tunnel = await forwardOut(conn, await echoServer())
    tunnel.write('ping')
    expect(await firstData(tunnel)).toBe('echo:ping')
    expect(pc.target.seen.exec).toEqual(['docker ps'])
  })

  it('keeps its own commands to itself and takes no other subsystem', async () => {
    const { pc, conn } = await opened()
    await expect(run(conn, 'ezshell-nonsense')).rejects.toThrow()
    await expect(subsystem(conn, 'netconf')).rejects.toThrow()
    expect(pc.target.seen.exec).toEqual([])
  })

  it('brings a connection made to a forwarded port of the server back to this PC, until it is cancelled', async () => {
    const { pc, conn } = await opened()
    const port = await forwardIn(conn, 42001)
    expect(pc.target.seen.forwards.has(port)).toBe(true)
    // The linked PC's own -R handler on that connection must leave this port alone
    expect(isClaimed(pc.targetClient, '127.0.0.1', port)).toBe(true)
    conn.on('tcp connection', (info, accept) => {
      const channel = accept()
      channel.on('data', (data) => channel.write(`home:${data}`))
    })
    const channel = await pc.target.incoming(port)
    channel.write('hi')
    expect(await firstData(channel)).toBe('home:hi')
    await new Promise((resolve) => conn.unforwardIn('127.0.0.1', port, resolve))
    expect(await eventually(() => !pc.target.seen.forwards.has(port))).toBe(true)
    expect(isClaimed(pc.targetClient, '127.0.0.1', port)).toBe(false)
  })

  it('leaves the same port on another address to the PC that forwarded it', async () => {
    const { pc, conn } = await opened()
    const mine = []
    await new Promise((resolve, reject) => pc.targetClient.forwardIn('127.0.0.1', 42006, (err) => (err ? reject(err) : resolve())))
    pc.targetClient.on('tcp connection', (info, accept) => {
      mine.push(info.destIP)
      if (!isClaimed(pc.targetClient, info.destIP, info.destPort)) accept().end('this PC')
    })
    const theirs = []
    conn.on('tcp connection', (info, accept) => (theirs.push(info.destIP), accept().end()))
    await new Promise((resolve, reject) => conn.forwardIn('localhost', 42006, (err) => (err ? reject(err) : resolve())))
    expect(isClaimed(pc.targetClient, '127.0.0.1', 42006)).toBe(false)
    expect(await firstData(await pc.target.incoming(42006))).toBe('this PC')
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(mine).toEqual(['127.0.0.1'])
    expect(theirs).toEqual([])
  })

  it('uses the followed tab\'s own connection, and opens more shells of it for split panes', async () => {
    const { pc, conn } = await opened('tab', 't1')
    expect((await run(conn, 'uptime')).out).toBe('out:uptime')
    const split = await new Promise((resolve, reject) => conn.shell({ term: 'xterm-256color', cols: 100, rows: 30 }, (err, channel) => (err ? reject(err) : resolve(channel))))
    expect(await firstData(split)).toBe('대상 셸> ')
    split.setWindow(40, 120, 0, 0)
    expect(await eventually(() => pc.target.seen.sizes.some(([cols, rows]) => cols === 120 && rows === 40))).toBe(true)
    split.write('ls')
    expect(await firstData(split)).toBe('받음:ls')
    // The tab was closed on that PC
    pc.tab.client = null
    await expect(run(conn, 'uptime')).rejects.toThrow()
  })

  it('refuses once the shell it came with is closed', async () => {
    const { pc, conn, shell } = await opened()
    shell.close()
    expect(await eventually(() => pc.owners.size === 0)).toBe(true)
    await expect(run(conn, 'whoami')).rejects.toThrow()
  })

  it('refuses a removed or locked-out PC, and cancels what it forwarded', async () => {
    const { pc, conn } = await opened()
    const port = await forwardIn(conn, 42002)
    pc.locked.value = true
    await expect(run(conn, 'whoami')).rejects.toThrow()
    await expect(subsystem(conn)).rejects.toThrow()
    await expect(forwardOut(conn, 80)).rejects.toThrow()
    await expect(forwardIn(conn, 42003)).rejects.toThrow()
    pc.locked.value = false
    const [peer] = pc.store.peers()
    pc.store.removePeer(peer.id)
    pc.server.disconnectPeer(peer.id)
    expect(await eventually(() => !pc.target.seen.forwards.has(port))).toBe(true)
    expect(isClaimed(pc.targetClient, '127.0.0.1', port)).toBe(false)
    expect(pc.target.seen.exec).toEqual([])
  })

  it('cancels forwarded ports and open channels when this PC goes away', async () => {
    const { pc, conn } = await opened('tab', 't1')
    const port = await forwardIn(conn, 42004)
    const sftp = await subsystem(conn)
    sftp.on('data', () => {})
    conn.end()
    expect(await eventually(() => !pc.target.seen.forwards.has(port))).toBe(true)
    expect(isClaimed(pc.tabClient, '127.0.0.1', port)).toBe(false)
  })

  it('holds only so many channels for one connection', async () => {
    const { conn } = await opened()
    const channels = []
    for (let i = 0; i < 128; i += 1) channels.push(await subsystem(conn))
    await expect(subsystem(conn)).rejects.toThrow()
    await new Promise((resolve) => { channels[0].on('close', resolve); channels[0].resume(); channels[0].end() })
    await expect(subsystem(conn)).resolves.toBeTruthy()
  }, 30000)
})
