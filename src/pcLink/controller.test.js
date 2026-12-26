// @vitest-environment node
// Two PCs in one process, each with its own profile and port, and a real SSH server between them
// (port forwarding in both directions, and a shell that echoes).
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import ssh2 from 'ssh2'
import { registerPcLink } from './controller.js'
import { generateKey } from './store.js'
import totp from '../remoteAccess/totp.js'

const cleanups = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const freePort = () => new Promise((resolve) => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address()
    probe.close(() => resolve(port))
  })
})

async function startSshServer() {
  const { private: hostKey } = generateKey()
  const sockets = new Set()
  const server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
    const listeners = new Map()
    client.on('authentication', (context) => context.accept())
    client.on('error', () => {})
    client.on('session', (accept) => {
      const session = accept()
      session.on('pty', (ok) => ok?.())
      session.on('window-change', (ok) => ok?.())
      session.on('shell', (ok) => {
        const channel = ok()
        channel.write('서버$ ')
        channel.on('data', (data) => channel.write(`echo ${data}`))
      })
    })
    client.on('tcpip', (accept, reject, info) => {
      const target = net.connect(info.destPort, info.destIP, () => {
        const stream = accept()
        stream.pipe(target).pipe(stream)
        stream.on('close', () => target.destroy())
      })
      target.on('error', () => reject())
      sockets.add(target)
    })
    client.on('request', (accept, reject, name, info) => {
      if (name !== 'tcpip-forward') return reject?.()
      const listener = net.createServer((socket) => {
        sockets.add(socket)
        socket.on('error', () => socket.destroy())
        client.forwardOut(info.bindAddr, info.bindPort, '127.0.0.1', socket.remotePort, (err, stream) => {
          if (err) return socket.destroy()
          return socket.pipe(stream).pipe(socket)
        })
      })
      listener.once('error', () => reject?.())
      listener.listen(info.bindPort, '127.0.0.1', () => accept?.())
      listeners.set(info.bindPort, listener)
      return undefined
    })
    client.on('close', () => {
      for (const listener of listeners.values()) listener.close()
    })
  })
  server.on('connection', () => {})
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })
  return server.address().port
}

async function startPc(name, sshPort, tabs = [], agentDeps = undefined) {
  const resized = []
  const events = []
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), `ezshell-pc-${name}-`))
  const port = await freePort()
  fs.writeFileSync(path.join(folder, 'pc-link.json'), JSON.stringify({ port, name }))
  const handlers = new Map()
  const frame = {}
  const event = { sender: { mainFrame: frame }, senderFrame: frame }
  const saved = (id, label) => ({ id, name: label, host: '127.0.0.1', port: sshPort, username: 'u', password: 'p' })
  const state = { locked: false }
  const pc = registerPcLink({
    ipcMain: { handle: (channel, run) => handlers.set(channel, run) },
    userDataPath: folder,
    sealer: { seal: (text) => Buffer.from(text).toString('base64'), unseal: (sealed) => Buffer.from(sealed, 'base64').toString() },
    hostKeys: { check: () => ({ status: 'trusted' }) },
    isLocked: () => state.locked,
    readSessions: () => [saved('via', '거쳐 갈 서버'), saved(`only-${name}`, `${name} 의 서버`)],
    readFolders: () => [],
    pcTabs: { list: () => tabs, write: () => true, resize: (id, cols, rows) => resized.push([id, cols, rows]) },
    fromMainWindow: () => true,
    notify: (channel, payload) => events.push([channel, payload]),
    agentDeps,
    networkInterfaces: () => ({})
  })
  cleanups.push(() => {
    pc.stop()
    fs.rmSync(folder, { recursive: true, force: true })
  })
  const call = (channel, payload) => handlers.get(channel)(event, payload)
  const started = await call('pc-link-set-enabled', { enabled: true })
  expect(started.error, `port ${port}`).toBeFalsy()
  expect(started.isRunning).toBe(true)
  return { pc, call, state, resized, events }
}

const until = async (check) => {
  for (let i = 0; i < 100; i += 1) {
    if (await check()) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return false
}

const otpOf = async (pc) => totp.codeFor((await pc.call('pc-link-authenticator')).secret, totp.counterAt(Date.now()))
const firstPeer = async (pc) => (await pc.call('pc-link-status')).peers[0]
const namesSeenFrom = async (pc) => {
  const peer = await firstPeer(pc)
  const list = await pc.call('pc-link-peer-list', { peerId: peer.id })
  return list.success ? list.sessions.map((session) => session.name) : []
}

/** Reads a tab's stream until `text` shows up */
const readUntil = (stream, text) => new Promise((resolve) => {
  let seen = ''
  stream.on('data', (data) => {
    seen += data
    if (seen.includes(text)) resolve(seen)
  })
})

async function linkThrough(kind, officeTabs, officeAgents) {
  const sshPort = await startSshServer()
  const home = await startPc('home', sshPort)
  const office = await startPc('office', sshPort, officeTabs, officeAgents)
  if (kind === 'relay') {
    await office.call('pc-link-set-relay', { sessionId: 'via' })
    expect(await until(async () => (await office.call('pc-link-status')).publishing.some((item) => item.isUp))).toBe(true)
  }
  const { link } = await office.call('pc-link-create-link')
  const added = await home.call('pc-link-add', { link, via: { kind, sessionId: 'via' }, otp: await otpOf(office) })
  expect(added.error).toBeFalsy()
  expect(added).toMatchObject({ success: true, added: 'office' })
  const up = await until(async () => (await home.call("pc-link-status")).publishing.some((item) => item.isUp))
  expect(up).toBe(true)
  return { home, office }
}

describe.each(['ssh', 'relay'])('PC link through a saved session (%s)', (kind) => {
  it('lets both PCs see and use each other after linking from one side', async () => {
    const { home, office } = await linkThrough(kind)
    expect(await namesSeenFrom(home)).toContain('office 의 서버')
    expect(await namesSeenFrom(office)).toContain('home 의 서버')

    const peer = await firstPeer(home)
    const { conn, stream } = await home.pc.openShell({ peerId: peer.id, kind: 'session', id: 'only-office' }, { cols: 100, rows: 30 })
    await readUntil(stream, '서버$')
    stream.write('pwd')
    expect(await readUntil(stream, 'echo pwd')).toContain('echo pwd')
    conn.end()
  }, 30000)

  it('gives a followed tab the viewer\'s size, and its own size back afterwards', async () => {
    const { home, office } = await linkThrough(kind, [{ id: 't1', savedSessionId: null, linked: false, connected: true }])
    office.pc.tabOutput.resize('t1', 200, 50)
    const peer = await firstPeer(home)
    const { conn, stream } = await home.pc.openShell({ peerId: peer.id, kind: 'tab', id: 't1' }, { cols: 80, rows: 24 })
    stream.setWindow(30, 100, 0, 0)
    expect(await until(() => office.resized.length === 1)).toBe(true)
    conn.end()
    expect(await until(() => office.resized.length === 2)).toBe(true)
    expect(office.resized).toEqual([['t1', 100, 30], ['t1', 200, 50]])
  }, 30000)

  it('cuts both directions when either side removes the link', async () => {
    const { home, office } = await linkThrough(kind)
    const atOffice = await firstPeer(office)
    await office.call('pc-link-remove', { peerId: atOffice.id })
    expect((await office.call('pc-link-status')).peers).toEqual([])
    expect(await until(async () => (await home.call('pc-link-status')).peers.length === 0)).toBe(true)
  }, 30000)
})

/** A PC with one Claude running in a local shell, and a transcript of one answer */
function officeAgents() {
  const sent = []
  const shells = {
    list: () => [{ id: 'local:1', cwd: 'D:/work/app', exited: false }],
    agentOf: () => ({ kind: 'claude', status: 'idle', sessionId: 's', cwd: 'D:/work/app' }),
    chatAgentId: () => 'claude-1',
    approvalOf: () => null,
    chatSend: async (shellId, text) => (sent.push([shellId, text]), { ok: true }),
    interruptAgent: () => true
  }
  const open = new Set()
  const pushers = []
  const chats = {
    open: (shellId, { viewer, onFrame }) => {
      open.add(viewer)
      pushers.push(() => onFrame({ shellId, items: [{ id: 'b', kind: 'assistant', time: 2, text: '더 있습니다' }] }))
      setTimeout(() => onFrame({ shellId, reset: true, kind: 'claude', state: 'live', items: [{ id: 'a', kind: 'assistant', time: 1, text: '어디까지 할까요?' }] }), 0)
      return { ok: true }
    },
    isOpen: (shellId, viewer) => open.has(viewer),
    close: (shellId, viewer) => open.delete(viewer),
    closeViewer: (viewer) => open.delete(viewer),
    older: async () => {}
  }
  return { sent, open, pushers, deps: { shells: () => shells, chats, agents: () => [] } }
}

describe('PC link agent chats', () => {
  it('shows the other PC\'s work tree with its agents placed in it, without a path', async () => {
    const office = officeAgents()
    const pcs = await linkThrough('ssh', [], office.deps)
    const peer = await firstPeer(pcs.home)
    const work = { name: 'app', hue: 120, color: '#22c55e', isRepo: true, worktrees: [{ path: 'D:/work/app', branch: 'main' }] }
    expect(await pcs.office.call('pc-link-set-works', { projects: [work] })).toEqual({ success: true })

    const list = await pcs.home.call('pc-link-peer-list', { peerId: peer.id })

    expect(list.works).toHaveLength(1)
    expect(list.works[0]).toMatchObject({ name: 'app', color: '#22c55e', isRepo: true, worktrees: [{ name: 'app', branch: 'main' }] })
    expect(list.agents[0].work).toBe(list.works[0].worktrees[0].id)
    expect(JSON.stringify(list)).not.toContain('D:/work')
  })

  it('shows the other PC\'s run configurations and starts one there, without its command or path', async () => {
    const office = officeAgents()
    const started = []
    let stillAllowed = null
    office.deps.runs = {
      projectOf: async (folder) => ({ folder }),
      summary: () => [{ id: 'p-1', name: '백엔드', status: 'idle' }],
      startOne: async (project, id, choice, allowed) => { started.push([project.folder, id]); stillAllowed = allowed; return { ok: true } },
      act: async () => ({ ok: true })
    }
    const pcs = await linkThrough('ssh', [], office.deps)
    const peer = await firstPeer(pcs.home)
    await pcs.office.call('pc-link-set-works', { projects: [{ name: 'app', hue: 1, color: '#22c55e', isRepo: true, worktrees: [{ path: 'D:/work/app', branch: 'main' }] }] })

    const tree = (await pcs.home.call('pc-link-peer-list', { peerId: peer.id })).works[0].worktrees[0]
    expect(tree.runs).toEqual([{ id: 'p-1', name: '백엔드', status: 'idle' }])

    const request = { peerId: peer.id, treeId: tree.id, presetId: 'p-1', action: 'start' }
    expect(await pcs.home.call('pc-link-run', request)).toEqual({ success: true })
    expect(started).toEqual([['D:/work/app', 'p-1']])
    for (const wrong of [{ action: 'delete' }, { presetId: 'p 1; x' }, { treeId: 'short' }, { presetId: 'p-2' }]) {
      expect(await pcs.home.call('pc-link-run', { ...request, ...wrong })).toMatchObject({ success: false })
    }
    expect(started).toHaveLength(1)

    // A start still being prepared stops once linking is turned off there
    expect(stillAllowed()).toBe(true)
    await pcs.office.call('pc-link-set-enabled', { enabled: false })
    expect(stillAllowed()).toBe(false)
  })

  it('lists the other PC\'s agents and continues one, without its path or a way into the shell', async () => {
    const office = officeAgents()
    const pcs = await linkThrough('ssh', [], office.deps)
    const peer = await firstPeer(pcs.home)
    const list = await pcs.home.call('pc-link-peer-list', { peerId: peer.id })
    expect(list.agents).toEqual([{ shellId: 'local:1', kind: 'claude', name: 'Claude Code 1', role: null, status: 'idle', folder: 'app', waitingApproval: false, work: null }])
    expect(JSON.stringify(list)).not.toContain('D:/work')

    const chatId = '11111111-2222-4333-8444-555555555555'
    expect(await pcs.home.call('pc-link-chat-open', { peerId: peer.id, shellId: 'local:1', chatId })).toMatchObject({ success: true })
    const frames = () => pcs.home.events.filter(([channel, payload]) => channel === 'pc-link-chat-event' && payload.type === 'frame')
    expect(await until(() => frames().length > 0)).toBe(true)
    expect(frames()[0][1]).toMatchObject({ chatId, frame: { reset: true, items: [{ text: '어디까지 할까요?' }] } })

    expect(await pcs.home.call('pc-link-chat-act', { chatId, action: 'send', text: '끝까지 해줘' })).toMatchObject({ success: true, ok: true })
    for (const text of ['/clear', '!del *']) {
      expect(await pcs.home.call('pc-link-chat-act', { chatId, action: 'send', text })).toMatchObject({ success: true, ok: false })
    }
    expect(office.sent).toEqual([['local:1', '끝까지 해줘']])

    await pcs.home.call('pc-link-chat-close', { chatId })
    expect(await until(() => office.open.size === 0)).toBe(true)
    expect((await pcs.home.call('pc-link-chat-act', { chatId, action: 'send', text: '더' })).success).toBe(false)
  }, 30000)
})

describe('Claude\'s questions from a linked PC', () => {
  it('reaches the other PC\'s shell with that PC\'s own questions', async () => {
    const office = officeAgents()
    const questions = [{ question: '어떤 색?', header: '색', multiSelect: false, options: [{ label: 'Red' }, { label: 'Green' }] }]
    const answered = []
    const shells = office.deps.shells()
    shells.answerQuestions = async (shellId, asked, answers) => (answered.push([shellId, asked, answers]), { ok: true })
    office.deps.chats.pendingQuestion = (shellId, itemId) => (itemId === 'tool:toolu_1' ? { questions } : null)
    let push = null
    const openChat = office.deps.chats.open
    office.deps.chats.open = (shellId, options) => (push = options.onFrame, openChat(shellId, options))
    const pcs = await linkThrough('ssh', [], office.deps)
    const peer = await firstPeer(pcs.home)
    const chatId = '55555555-2222-4333-8444-555555555555'
    await pcs.home.call('pc-link-chat-open', { peerId: peer.id, shellId: 'local:1', chatId })
    expect(await until(() => push)).toBeTruthy()
    push({ shellId: 'local:1', approval: { signature: 'q', question: '어떤 색?', detail: [], options: [], usesTerminalInput: true } })
    const approval = () => pcs.home.events.map(([, payload]) => payload?.frame?.approval).find(Boolean)
    expect(await until(() => approval())).toBeTruthy()
    expect(approval().usesTerminalInput).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 900))
    const act = (itemId) => pcs.home.call('pc-link-chat-act', { chatId, action: 'questions', itemId, answers: [{ picks: [1] }] })
    expect(await act('tool:toolu_1')).toMatchObject({ success: true, ok: true })
    expect(answered).toEqual([['local:1', questions, [{ picks: [1], other: null }]]])
    expect(await act('tool:other')).toMatchObject({ success: true, ok: false, reason: 'answered' })
  }, 30000)
})

describe('a new agent on a linked PC', () => {
  it('starts only in a folder that PC listed, without learning its path, and not endlessly', async () => {
    const office = officeAgents()
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-place-'))
    cleanups.push(() => fs.rmSync(folder, { recursive: true, force: true }))
    const started = []
    office.deps.history = async () => ({ sessions: [{ agent: 'claude', cwd: folder }] })
    office.deps.startAgent = async (request) => (started.push(request), { shellId: `local:${6 + started.length}` })
    const pcs = await linkThrough('ssh', [], office.deps)
    const peer = await firstPeer(pcs.home)
    const listed = await pcs.home.call('pc-link-places', { peerId: peer.id })
    expect(listed).toMatchObject({ success: true, places: [{ name: path.basename(folder), kinds: ['claude'] }] })
    expect(JSON.stringify(listed)).not.toContain(path.basename(path.dirname(folder)))
    const [{ key }] = listed.places
    const start = (kind, place = key) => pcs.home.call('pc-link-start', { peerId: peer.id, kind, key: place })
    expect(await start('claude')).toEqual({ success: true, shellId: 'local:7' })
    expect(started).toEqual([{ kind: 'claude', cwd: folder, isStillAllowed: expect.any(Function) }])
    // The starter asks again right before it opens the shell: a PC removed meanwhile is refused
    expect(started[0].isStillAllowed()).toBe(true)
    const [linked] = (await pcs.office.call('pc-link-status')).peers
    await pcs.office.call('pc-link-remove', { peerId: linked.id })
    expect(started[0].isStillAllowed()).toBe(false)
  }, 30000)

  it('takes no more than a few starts, and none of a folder or kind it did not list', async () => {
    const office = officeAgents()
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-place-'))
    cleanups.push(() => fs.rmSync(folder, { recursive: true, force: true }))
    const started = []
    office.deps.history = async () => ({ sessions: [{ agent: 'claude', cwd: folder }] })
    office.deps.startAgent = async (request) => (started.push(request), { shellId: `local:${6 + started.length}` })
    const pcs = await linkThrough('ssh', [], office.deps)
    const peer = await firstPeer(pcs.home)
    const [{ key }] = (await pcs.home.call('pc-link-places', { peerId: peer.id })).places
    const start = (kind, place = key) => pcs.home.call('pc-link-start', { peerId: peer.id, kind, key: place })
    expect((await start('codex')).success).toBe(false)
    expect((await start('claude', 'A'.repeat(43))).success).toBe(false)
    expect((await start('cmd')).success).toBe(false)
    expect((await start('claude', `${key}; del`)).success).toBe(false)
    for (let i = 0; i < 4; i += 1) await start('claude')
    expect(await start('claude')).toMatchObject({ success: false, error: expect.stringContaining('10분') })
    // Five attempts reached the other PC's starter at the very most
    expect(started.length).toBeLessThanOrEqual(5)
  }, 30000)

  it('is not offered by a PC that has no agents to start', async () => {
    const pcs = await linkThrough('ssh')
    const peer = await firstPeer(pcs.home)
    expect((await pcs.home.call('pc-link-places', { peerId: peer.id })).success).toBe(false)
  }, 30000)
})

describe('a linked PC that answers with nonsense', () => {
  it('does not break this one with a reason that is not a text', async () => {
    const office = officeAgents()
    const pcs = await linkThrough('ssh', [], office.deps)
    const peer = await firstPeer(pcs.home)
    office.deps.chats.open = () => ({ ok: false, error: { toString: 1 } })
    await pcs.home.call('pc-link-chat-open', { peerId: peer.id, shellId: 'local:1', chatId: '44444444-2222-4333-8444-555555555555' })
    const closed = () => pcs.home.events.find(([channel, payload]) => channel === 'pc-link-chat-event' && payload.type === 'closed')
    expect(await until(() => closed())).toBe(true)
    expect(closed()[1].error ?? '').toBe('')
  }, 30000)
})

describe('a chat of a linked PC while this one is locked', () => {
  it('passes nothing on to the window, and closes when the window asks', async () => {
    const office = officeAgents()
    const pcs = await linkThrough('ssh', [], office.deps)
    const peer = await firstPeer(pcs.home)
    const chatId = '22222222-2222-4333-8444-555555555555'
    await pcs.home.call('pc-link-chat-open', { peerId: peer.id, shellId: 'local:1', chatId })
    const events = () => pcs.home.events.filter(([channel]) => channel === 'pc-link-chat-event')
    expect(await until(() => events().length > 0)).toBe(true)
    pcs.home.state.locked = true
    const before = events().length
    office.pushers[0]()
    expect(await until(() => office.open.size === 0)).toBe(true)
    expect(events()).toHaveLength(before)

    pcs.home.state.locked = false
    const other = '33333333-2222-4333-8444-555555555555'
    await pcs.home.call('pc-link-chat-open', { peerId: peer.id, shellId: 'local:1', chatId: other })
    expect(await until(() => office.open.size === 1)).toBe(true)
    pcs.home.state.locked = true
    expect((await pcs.home.call('pc-link-chat-close', { chatId: other })).success).toBe(true)
    expect(await until(() => office.open.size === 0)).toBe(true)
  }, 30000)
})

describe('PC link IPC', () => {
  it('answers nothing while the app is locked', async () => {
    const sshPort = await startSshServer()
    const home = await startPc('home', sshPort)
    home.state.locked = true
    expect((await home.call('pc-link-create-link')).success).toBe(false)
    expect((await home.call('pc-link-status')).success).toBe(false)
  })

  it('forgets the link it made once the app was locked or linking stopped', async () => {
    const sshPort = await startSshServer()
    const home = await startPc('home', sshPort)
    const office = await startPc('office', sshPort)
    const { link } = await office.call('pc-link-create-link')
    office.pc.stop()
    await office.pc.start()
    const result = await home.call('pc-link-add', { link, via: { kind: 'ssh', sessionId: 'via' }, otp: await otpOf(office) })
    expect(result.success).toBe(false)
    expect((await office.call('pc-link-status')).peers).toEqual([])
  }, 30000)

  it('does not link a PC to its own link', async () => {
    const sshPort = await startSshServer()
    const home = await startPc('home', sshPort)
    const { link } = await home.call('pc-link-create-link')
    const result = await home.call('pc-link-add', { link, via: { kind: 'ssh', sessionId: 'via' }, otp: '000000' })
    expect(result.error).toContain('이 PC 에서 만든 링크')
  })
})
