// @vitest-environment node
// Over real loopback sockets and ssh2 on both sides: who gets in, and what they can ask for.
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createPcLinkStore, fingerprintOf, generateKey, publicKeyBytes } from './store.js'
import { createPcLinkServer } from './server.js'
import { connectPeer, openChat, listPeer, openChannel, pairPeer, MESSAGES } from './client.js'
import totp from '../remoteAccess/totp.js'

const sealer = { seal: (text) => Buffer.from(text).toString('base64'), unseal: (sealed) => Buffer.from(sealed, 'base64').toString() }
const cleanups = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

function makeStore() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-pc-link-'))
  cleanups.push(() => fs.rmSync(folder, { recursive: true, force: true }))
  const store = createPcLinkStore({ filePath: path.join(folder, 'pc-link.json'), sealer })
  store.setEnabled(true)
  return store
}

function fakeShells() {
  const open = new Map()
  const written = []
  return {
    written,
    openShells: open,
    async open(sessionId, { owner, onData, onClose }) {
      if (sessionId === 'broken') throw new Error('접속할 수 없습니다.')
      const shellId = `r${open.size + 1}`
      open.set(shellId, { owner, onClose })
      setTimeout(() => onData(`셸 ${sessionId}> `), 0)
      return { shellId }
    },
    write: (shellId, owner, data) => written.push([shellId, data]),
    resize: () => {},
    setPaused: () => {},
    close: (shellId) => open.delete(shellId),
    closeAll: (owner) => {
      for (const [id, shell] of open) if (owner === undefined || shell.owner === owner) open.delete(id)
    }
  }
}

async function startServer({ locked = { value: false }, authTimeoutMs, perAddress, runs } = {}) {
  const store = makeStore()
  const shells = fakeShells()
  const tabInput = []
  const tabSizes = []
  const chat = { calls: [], push: null, end: null, status: 'idle' }
  const act = (name) => async (viewer, shellId, ...args) => {
    chat.calls.push([name, shellId, ...args])
    return { ok: true }
  }
  const agents = {
    list: () => [{ shellId: 'local:1', status: chat.status }],
    open: (viewer, shellId, onFrame, onClosed) => {
      if (shellId !== 'local:1') return { ok: false, error: '에이전트를 찾지 못했습니다.' }
      Object.assign(chat, { push: onFrame, end: onClosed })
      setTimeout(() => onFrame({ shellId, reset: true, items: [] }), 0)
      return { ok: true }
    },
    send: act('send'),
    answer: act('answer'),
    answerQuestions: act('answerQuestions'),
    attachImage: async (viewer, shellId, data) => (chat.calls.push(['image', shellId, data.length]), { ok: true, imageId: '12345678-1234-1234-1234-123456789012' }),
    interrupt: act('interrupt'),
    older: act('older'),
    close: (viewer, shellId) => chat.calls.push(['close', shellId])
  }
  const backend = {
    agents,
    runs,
    list: () => ({ folders: [], sessions: [{ id: 's1', name: '운영' }], tabs: [] }),
    shells,
    tabs: {
      attach: (id) => (id === 't1' ? { snapshot: '지난 출력', resize: (cols, rows) => tabSizes.push([cols, rows]), detach: () => {} } : null),
      write: (id, data) => tabInput.push([id, data])
    }
  }
  const registered = []
  const logs = []
  const server = createPcLinkServer({
    log: (what, more) => logs.push(`${what} ${JSON.stringify(more)}`),
    store,
    backend,
    authTimeoutMs,
    isLocked: () => locked.value,
    onPair: (request) => {
      registered.push(store.addPeer({ name: request.name, publicKey: request.userKey, hostPublicKey: request.hostKey, route: { kind: 'loopback', port: 30000 } }))
      return { name: store.name }
    }
  })
  const [port] = await server.start([{ host: '127.0.0.1', port: 0, allow: () => true, perAddress }])
  cleanups.push(() => server.stop())
  return { store, server, port, shells, tabInput, tabSizes, registered, locked, chat, logs }
}

async function connect(target, options) {
  const sock = net.connect(target.port, '127.0.0.1')
  cleanups.push(() => sock.destroy())
  const conn = await connectPeer({ sock, fingerprint: target.store.fingerprint, ...options })
  cleanups.push(() => conn.end())
  return conn
}

const otpOf = (store) => totp.codeFor(store.secrets().totpSecret, totp.counterAt(Date.now()))
const meOf = (store) => ({ name: 'home', userKey: store.userPublicKey, hostKey: store.hostPublicKey })

/** Links `home` to `target` and returns home's store */
async function link(target) {
  const home = makeStore()
  const { code } = target.store.startPairing()
  const conn = await connect(target, { pairing: { code, otp: otpOf(target.store) } })
  expect((await pairPeer(conn, meOf(home))).ok).toBe(true)
  conn.end()
  return home
}

const read = (channel, until) => new Promise((resolve) => {
  let text = ''
  channel.on('data', (data) => {
    text += data
    if (text.includes(until)) resolve(text)
  })
  channel.on('close', () => resolve(text))
})

describe('PC link server', () => {
  it('passes only a complete run request on, and answers one without arguments', async () => {
    const calls = []
    const target = await startServer({ runs: { act: async (treeId, presetId, action) => (calls.push([action, treeId, presetId]), { ok: Boolean(presetId) }) } })
    const home = await link(target)
    const conn = await connect(target, { privateKey: home.secrets().userKey })
    const run = (command) => new Promise((resolve, reject) => conn.exec(command, (err, channel) => (err ? reject(err) : resolve(read(channel, '}')))))

    expect(await run('ezshell-run start tree-1 p-1')).toBe('{"ok":true}')
    expect(calls).toEqual([['start', 'tree-1', 'p-1']])
    await expect(run('ezshell-run')).rejects.toThrow()

    target.locked.value = true
    await expect(run('ezshell-run start tree-1 p-1')).rejects.toThrow()
    expect(calls).toHaveLength(1)
  })

  it('makes the key again when the generator gives one that cannot be read', () => {
    const good = generateKey()
    const made = [{ public: 'ssh-ed25519 AAAA', private: 'broken' }, good]
    expect(generateKey(() => made.shift())).toBe(good)
  })

  it('refuses a key that was never linked', async () => {
    const target = await startServer()
    const stranger = generateKey()
    await expect(connect(target, { privateKey: stranger.private })).rejects.toThrow(MESSAGES.refused)
  })

  it('registers a PC with the code and the authenticator code, once', async () => {
    const target = await startServer()
    const { code } = target.store.startPairing()
    await expect(connect(target, { pairing: { code, otp: '000000' } })).rejects.toThrow(MESSAGES.pairRefused)
    const conn = await connect(target, { pairing: { code, otp: otpOf(target.store) } })
    expect((await pairPeer(conn, meOf(makeStore()))).ok).toBe(true)
    expect(target.registered).toHaveLength(1)
    await expect(connect(target, { pairing: { code, otp: otpOf(target.store) } })).rejects.toThrow(MESSAGES.pairRefused)
  })

  it('lets a linking connection do nothing but register', async () => {
    const target = await startServer()
    const { code } = target.store.startPairing()
    const conn = await connect(target, { pairing: { code, otp: otpOf(target.store) } })
    await expect(listPeer(conn)).rejects.toThrow(MESSAGES.refused)
    await expect(openChannel(conn, 'open', 's1')).rejects.toThrow(MESSAGES.refused)
  })

  it('cancels the code after five wrong tries', async () => {
    const target = await startServer()
    const { code } = target.store.startPairing()
    for (let i = 0; i < 5; i += 1) expect(target.store.redeemPairing(code, 'abc')).toBe(false)
    expect(target.store.redeemPairing(code, otpOf(target.store))).toBe(false)
  })

  it('keeps the link when someone guesses at the one-time code, which cannot be guessed', async () => {
    const target = await startServer()
    const { code } = target.store.startPairing()
    for (let i = 0; i < 8; i += 1) expect(target.store.redeemPairing('wrong', otpOf(target.store))).toBe(false)
    expect(target.store.redeemPairing(code, otpOf(target.store))).toBe(true)
  })

  it('does not take a linked PC written into the file by hand', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-pc-link-'))
    cleanups.push(() => fs.rmSync(folder, { recursive: true, force: true }))
    const filePath = path.join(folder, 'pc-link.json')
    const store = createPcLinkStore({ filePath, sealer })
    store.setEnabled(true)
    const other = makeStore()
    store.addPeer({ name: 'home', publicKey: other.userPublicKey, hostPublicKey: other.hostPublicKey, route: { kind: 'loopback', port: 30000 } })
    expect(fs.readFileSync(filePath, 'utf-8')).not.toContain(other.userPublicKey.split(' ')[1])
    expect(createPcLinkStore({ filePath, sealer }).peers()).toHaveLength(1)
    const saved = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
    fs.writeFileSync(filePath, JSON.stringify({ ...saved, sealedPeers: null, peers: [{ id: 'x', fingerprint: 'f', publicKey: other.userPublicKey }] }))
    expect(createPcLinkStore({ filePath, sealer }).peers()).toEqual([])
  })

  /** A connection that never signs in: says nothing, or only its greeting, and ignores being ended */
  async function stranger(target, greeting = '') {
    const socket = net.connect({ port: target.port, host: '127.0.0.1', allowHalfOpen: true })
    const state = { socket, isClosed: false }
    cleanups.push(() => socket.destroy())
    socket.on('error', () => {})
    socket.on('end', () => { state.isClosed = true })
    socket.on('close', () => { state.isClosed = true })
    socket.resume()
    await new Promise((resolve) => socket.once('connect', resolve))
    if (greeting) socket.write(greeting)
    return state
  }
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  it('drops connections that never sign in, so they cannot keep linked PCs out', async () => {
    const target = await startServer({ authTimeoutMs: 1500 })
    const home = await link(target)
    const strangers = []
    for (let i = 0; i < 12; i += 1) strangers.push(await stranger(target, i % 2 ? 'SSH-2.0-stranger\r\n' : ''))
    await wait(200)
    // Over the limit: closed at once, without waiting for the time out
    expect(strangers.filter((entry) => entry.isClosed)).toHaveLength(2)
    await wait(1800)
    expect(strangers.every((entry) => entry.isClosed)).toBe(true)
    const conn = await connect(target, { privateKey: home.secrets().userKey })
    expect((await listPeer(conn)).sessions).toHaveLength(1)
  }, 20000)

  it('limits how many one address may hold without signing in', async () => {
    const target = await startServer({ perAddress: 2 })
    const strangers = [await stranger(target), await stranger(target), await stranger(target)]
    await wait(200)
    expect(strangers.map((entry) => entry.isClosed)).toEqual([false, false, true])
  })

  it('lets a removed PC change nothing, and cuts it off even when it ignores being ended', async () => {
    const target = await startServer()
    const home = await link(target)
    const sock = net.connect({ port: target.port, host: '127.0.0.1', allowHalfOpen: true })
    cleanups.push(() => sock.destroy())
    sock.on('error', () => {})
    const conn = await connectPeer({ sock, fingerprint: target.store.fingerprint, privateKey: home.secrets().userKey })
    conn.on('error', () => {})
    cleanups.push(() => conn.end())
    const tab = await openChannel(conn, 'tab', 't1')
    await read(tab, '출력')
    const [peer] = target.store.peers()
    target.store.removePeer(peer.id)
    tab.setWindow(7, 9, 0, 0)
    await wait(200)
    expect(target.tabSizes).toEqual([])
    sock.end = () => sock
    sock.destroy = () => sock
    target.server.disconnectPeer(peer.id)
    await wait(1800)
    expect(target.server.connected()).toEqual([])
    delete sock.destroy
  }, 20000)

  const eventually = async (check) => {
    for (let i = 0; i < 100; i += 1) {
      if (check()) return true
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    return false
  }
  async function chatWith(target, shellId = 'local:1') {
    const home = await link(target)
    const conn = await connect(target, { privateKey: home.secrets().userKey })
    const got = []
    const ended = { value: false }
    const chat = await openChat(conn, shellId, { onMessage: (message) => got.push(message), onClose: () => { ended.value = true } })
    return { conn, chat, got, ended, privateKey: home.secrets().userKey }
  }

  it('carries an agent chat both ways, and only the actions the chat has', async () => {
    const target = await startServer()
    const { chat, got } = await chatWith(target)
    expect(await eventually(() => got.some((message) => message.type === 'frame'))).toBe(true)
    chat.send({ id: 1, action: 'send', text: '이어서 해줘' })
    chat.send({ id: 2, action: 'shell', text: 'dir' })
    chat.send({ id: 3, action: 'answer', key: '1', signature: 'sig' })
    chat.send({ id: 4, action: 'questions', itemId: 'tool:toolu_1', answers: [{ picks: [0] }] })
    expect(await eventually(() => got.filter((message) => message.type === 'result').length === 4)).toBe(true)
    expect(got.filter((message) => message.type === 'result').map((message) => [message.id, message.ok]).sort()).toEqual([[1, true], [2, false], [3, true], [4, true]])
    expect(target.chat.calls).toEqual([['send', 'local:1', '이어서 해줘'], ['answer', 'local:1', '1', 'sig'], ['answerQuestions', 'local:1', 'tool:toolu_1', [{ picks: [0] }]]])
    chat.close()
    expect(await eventually(() => target.chat.calls.some((call) => call[0] === 'close'))).toBe(true)
  })

  it('carries a picture as large as a person sends and gives back its name', async () => {
    const target = await startServer()
    const { chat, got } = await chatWith(target)
    await eventually(() => got.length > 0)
    chat.send({ id: 1, action: 'image', data: Buffer.alloc(9 * 1024 * 1024, 7).toString('base64') })
    expect(await eventually(() => got.some((message) => message.type === 'result'))).toBe(true)
    expect(got.find((message) => message.type === 'result')).toMatchObject({ id: 1, ok: true, imageId: '12345678-1234-1234-1234-123456789012' })
    expect(target.chat.calls.at(-1)).toEqual(['image', 'local:1', 9 * 1024 * 1024])
    chat.send({ id: 2, action: 'send', text: '이거', imageIds: ['12345678-1234-1234-1234-123456789012'] })
    expect(await eventually(() => got.filter((message) => message.type === 'result').length === 2)).toBe(true)
    expect(target.chat.calls.at(-1)).toEqual(['send', 'local:1', '이거', ['12345678-1234-1234-1234-123456789012']])
  }, 20000)

  it('tells the agent\'s status with the chat and when it changes, which the frames alone do not', async () => {
    const target = await startServer()
    const { got } = await chatWith(target)
    const statuses = () => got.filter((message) => message.type === 'frame' && 'status' in message.frame).map((message) => message.frame.status)
    expect(await eventually(() => statuses().includes('idle'))).toBe(true)
    target.chat.status = 'working'
    expect(await eventually(() => statuses().at(-1) === 'working')).toBe(true)
    // A frame of the transcript says nothing about it: it must not clear what was told
    target.chat.push({ shellId: 'local:1', status: null, items: [] })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(statuses().at(-1)).toBe('working')
  })

  it('counts a PC\'s chats over all its connections, and does not let it fill the log', async () => {
    const target = await startServer()
    const first = await chatWith(target)
    const key = target.store.peers()[0]
    expect(key).toBeTruthy()
    const more = []
    for (let i = 0; i < 4; i += 1) {
      const conn = await connect(target, { privateKey: first.privateKey })
      more.push(await openChat(conn, 'local:1', { onMessage: () => {}, onClose: () => {} }).then(() => true, () => false))
    }
    expect(more).toEqual([true, true, true, false])
    for (let id = 1; id <= 300; id += 1) first.chat.send({ id, action: 'interrupt' })
    expect(await eventually(() => first.got.filter((message) => message.type === 'result').length === 300)).toBe(true)
    expect(target.logs.filter((entry) => entry.startsWith('chat-interrupt')).length).toBeLessThanOrEqual(60)
  })

  it('takes nothing more from a chat once its PC is removed', async () => {
    const target = await startServer()
    const { chat, got } = await chatWith(target)
    await eventually(() => got.length > 0)
    target.store.removePeer(target.store.peers()[0].id)
    chat.send({ id: 1, action: 'send', text: '이어서' })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(target.chat.calls.filter((call) => call[0] === 'send')).toEqual([])
  })

  it('says why a chat ended or did not open', async () => {
    const target = await startServer()
    const open = await chatWith(target)
    await eventually(() => open.got.length > 0)
    target.chat.end('이 셸의 에이전트가 바뀌었습니다.')
    expect(await eventually(() => open.ended.value)).toBe(true)
    expect(open.got.at(-1)).toEqual({ type: 'closed', error: '이 셸의 에이전트가 바뀌었습니다.' })
    const missing = await chatWith(target, 'local:9')
    expect(await eventually(() => missing.ended.value)).toBe(true)
    expect(missing.got).toEqual([{ type: 'closed', error: '에이전트를 찾지 못했습니다.' }])
  })

  it('gives a linked PC the list, a shell and an open tab, without any further code', async () => {
    const target = await startServer()
    const home = await link(target)
    const conn = await connect(target, { privateKey: home.secrets().userKey })
    expect((await listPeer(conn)).sessions).toEqual([{ id: 's1', name: '운영' }])

    const shell = await openChannel(conn, 'open', 's1')
    expect(await read(shell, '> ')).toContain('셸 s1> ')
    shell.write('ls\r')
    const tab = await openChannel(conn, 'tab', 't1')
    expect(await read(tab, '출력')).toContain('지난 출력')
    tab.write('pwd\r')
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(target.shells.written).toEqual([['r1', 'ls\r']])
    expect(target.tabInput).toEqual([['t1', 'pwd\r']])
  })

  it('passes on the size a followed tab is viewed at, not the size the channel was opened with', async () => {
    const target = await startServer()
    const home = await link(target)
    const conn = await connect(target, { privateKey: home.secrets().userKey })
    const tab = await openChannel(conn, 'tab', 't1')
    await read(tab, '출력')
    expect(target.tabSizes).toEqual([])
    tab.setWindow(40, 120, 0, 0)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(target.tabSizes).toEqual([[120, 40]])
  })

  it('says why a shell did not open', async () => {
    const target = await startServer()
    const home = await link(target)
    const conn = await connect(target, { privateKey: home.secrets().userKey })
    expect(await read(await openChannel(conn, 'open', 'broken'), '수 없습니다.')).toContain('접속할 수 없습니다.')
  })

  it('gives a connection that opened no server no command, shell, sftp or forwarding', async () => {
    const target = await startServer()
    const home = await link(target)
    const conn = await connect(target, { privateKey: home.secrets().userKey })
    const failure = (run) => new Promise((resolve) => run((err) => resolve(Boolean(err))))
    expect(await failure((done) => conn.exec('cat /etc/passwd', done))).toBe(true)
    expect(await failure((done) => conn.shell(done))).toBe(true)
    expect(await failure((done) => conn.sftp(done))).toBe(true)
    expect(await failure((done) => conn.forwardOut('127.0.0.1', 0, '127.0.0.1', 80, done))).toBe(true)
    expect(await failure((done) => conn.forwardIn('127.0.0.1', 0, done))).toBe(true)
  })

  it('ends a removed PC at once and does not let it back', async () => {
    const target = await startServer()
    const home = await link(target)
    const conn = await connect(target, { privateKey: home.secrets().userKey })
    await read(await openChannel(conn, 'open', 's1'), '> ')
    const closed = new Promise((resolve) => conn.on('close', resolve))
    const [{ id }] = target.store.peers()
    target.store.removePeer(id)
    target.server.disconnectPeer(id)
    await closed
    expect(target.shells.openShells.size).toBe(0)
    await expect(connect(target, { privateKey: home.secrets().userKey })).rejects.toThrow()
  })

  it('answers nothing while the app is locked', async () => {
    const target = await startServer()
    const home = await link(target)
    target.locked.value = true
    await expect(connect(target, { privateKey: home.secrets().userKey })).rejects.toThrow()
  })

  it('is not accepted by a client that expects another host key', async () => {
    const target = await startServer()
    const home = await link(target)
    const sock = net.connect(target.port, '127.0.0.1')
    cleanups.push(() => sock.destroy())
    const other = fingerprintOf(publicKeyBytes(home.hostPublicKey))
    await expect(connectPeer({ sock, fingerprint: other, privateKey: home.secrets().userKey })).rejects.toThrow(MESSAGES.fingerprint)
  })
})
