// Links main to PC linking: starts and stops this PC's server, registers linked PCs in both
// directions, opens their shells for this PC's tabs, and answers the settings page.
// Design: docs/plan/2026-12-24-pc-link.md
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createPcLinkStore, fingerprintOf, publicKeyBytes, cleanName, isPort } = require('./store.js')
const { createPcLinkServer } = require('./server.js')
const { createRoutes } = require('./routes.js')
const { encodeLink, decodeLink } = require('./link.js')
const { connectPeer, openChat, listPeer, pairPeer, unpairPeer, openChannel, listPlaces, startPeerAgent, runPeerPreset } = require('./client.js')
const { createAgentPlaces } = require('./agentPlaces.js')
const { cleanWorkSnapshot, shareWorks } = require('./workTree.js')
const { createPeerRuns } = require('./peerRuns.js')
const { createProjectId } = require('../remoteAccess/projectId.js')
const { isLocalFilePath } = require('../localKeyPath.js')
const { cleanChatFrame } = require('./chatFrames.js')
const { cleanPeerList, cleanPlaces, PLACE_KEY, PRESET_ID, AGENT_KINDS } = require('./peerList.js')
const { createRemoteShells } = require('../remoteAccess/shells.js')
const { createTabMirror } = require('../remoteAccess/tabMirror.js')
const { createAgentBridge } = require('../remoteAccess/agentBridge.js')
const { sessionTree, tabList } = require('../remoteAccess/controller.js')
const { findTailnetAddress, isTailnetAddress } = require('../remoteAccess/tailnet.js')
const totp = require('../remoteAccess/totp.js')

/** Shells the linked PCs may have open here at once (panes count one each) */
const MAX_PEER_SHELLS = 12
// Connections one tailnet address may hold before signing in (loopback is shared by every SSH route)
const MAX_UNSIGNED_PER_ADDRESS = 5
const MAX_LOG_BYTES = 1024 * 1024
const UNPAIR_WAIT_MS = 5000
const ROUTE_KINDS = new Set(['direct', 'ssh', 'relay'])
/** Agent chats of linked PCs open in this window at once */
const MAX_PEER_CHATS = 8
const CHAT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const LOCAL_SHELL = /^local:\d+$/
const CHAT_ACTIONS = new Set(['send', 'image', 'answer', 'questions', 'interrupt', 'older'])
/** A picture takes as long as the link needs */
const IMAGE_ACTION_MS = 120000
const MAX_IMAGE_CHARS = 14 * 1024 * 1024
const IMAGE_ID = /^[0-9a-f-]{36}$/
// Why the other PC's question screen could not be answered: the window then leaves it to that PC
const CHAT_REASONS = new Set(['answered', 'busy', 'changed', 'stuck', 'mismatch'])
const CHAT_ACTION_MS = 30000
const CHAT_GONE = '연결이 끊어졌습니다.'
const STARTING_MS = 60_000
/** The bridge's words about "the terminal" mean the other PC's */
const onThatPc = (error) => error.replace(/(?<!그 PC 의 )터미널(?: 보기)?에서/g, '그 PC 의 터미널에서')
const NO_PLACE = '그 폴더를 찾지 못했습니다. 목록을 다시 열어 주세요.'
const NO_START = '상대 PC 에서 에이전트를 시작하지 못했습니다.'
const isLocalFolder = (folder) => {
  try {
    return isLocalFilePath(folder) && path.isAbsolute(folder) && fs.statSync(folder).isDirectory()
  } catch {
    return false
  }
}
/** What a linked PC reads when this one refuses (the bridge's own words are for a phone) */
const CHAT_REFUSALS = {
  off: '상대 PC 의 PC 연동이 꺼져 있습니다.',
  locked: '상대 PC 의 ezShell 이 잠겨 있습니다.',
  command: '연동한 PC 에서는 슬래시 명령(/…)과 ! 로 시작하는 글을 보낼 수 없습니다. 그 PC 에서 보내 주세요.',
  standing: '"항상 허용"처럼 이번 한 번보다 넓게 허용하는 선택은 그 PC 에서 골라 주세요.',
  antigravityTerminal: 'Antigravity의 확인 요청은 그 PC 의 터미널에서 처리해 주세요.',
  questionChanged: '화면의 질문이 카드와 달라 답하지 않았습니다. 그 PC 의 터미널에서 답해 주세요.',
  questionStuck: '질문 화면이 예상대로 움직이지 않아 멈췄습니다. 그 PC 의 터미널에서 이어서 답해 주세요.',
  questionMismatch: '확인 화면의 답이 고른 답과 달라 제출하지 않았습니다. 그 PC 의 터미널에서 확인해 주세요.',
  tooMany: '채팅을 너무 많이 열었습니다.'
}

const NOT_ALLOWED = { success: false, error: '본창에서만 할 수 있습니다.' }
const APP_LOCKED = { success: false, error: '앱 잠금을 해제하세요.' }

function registerPcLink({ ipcMain, userDataPath, sealer, hostKeys, isLocked, readSessions, readFolders, readExpandedFolders = () => [], readOpenTabs = () => new Map(), pcTabs, fromMainWindow, notify, networkInterfaces = os.networkInterfaces, agentDeps }) {
  const store = createPcLinkStore({ filePath: path.join(userDataPath, 'pc-link.json'), sealer, defaultName: os.hostname() })
  const logPath = path.join(userDataPath, 'pc-link.log')
  let lastError = null
  /** The Tailscale address being listened on, or null */
  let listeningTailnet = null
  let starting = null
  /** Connections this PC holds to linked PCs: Map<peerId, Set<Client>> */
  const outgoing = new Map()

  const isActive = () => store.enabled && !isLocked()

  /** Who connected and what was opened; never what was typed or shown */
  function log(event, detail = {}) {
    try {
      if (fs.existsSync(logPath) && fs.statSync(logPath).size > MAX_LOG_BYTES) fs.renameSync(logPath, `${logPath}.old`)
    } catch {
      // The log stays as it is
    }
    fs.appendFile(logPath, `${new Date().toISOString()}\t${event}\t${JSON.stringify(detail)}\n`, { mode: 0o600 }, () => {})
  }

  const changed = () => notify('pc-link-changed')
  const findSession = (id) => (isLocked() ? null : readSessions().find((session) => session && session.id === id && !session.decryptionFailed) ?? null)
  const routes = createRoutes({ findSession, hostKeys })
  const publisher = routes.createPublisher({ localPort: () => store.port, onChange: changed })
  const shells = createRemoteShells({ findSession, hostKeys, maxShells: MAX_PEER_SHELLS })
  // The tabs' latest output, kept only while some PC is linked
  const mirror = createTabMirror({ isEnabled: () => isActive() && store.peers().length > 0 })

  // Linked PCs continue this PC's local agents the way a phone does: through their chats only
  /** Shells whose CLI a linked PC started a moment ago → until when a send waits for it */
  const startingShells = new Map()
  const agents = agentDeps
    ? createAgentBridge({ shells: agentDeps.shells, chats: agentDeps.chats, agents: agentDeps.agents, images: agentDeps.images, isLocked, isEnabled: () => store.enabled, isStarting: (shellId) => Date.now() < (startingShells.get(shellId) ?? 0), messages: CHAT_REFUSALS })
    : null
  const openTabs = () => (pcTabs.list() || []).filter((tab) => !tab.linked)
  // A tab being followed is drawn at the follower's size (the last resize wins, as in tmux); when the
  // last follower leaves it goes back to what this PC's window draws it at
  const pcSizes = new Map()
  const followers = new Map()
  const isSize = (value) => Number.isInteger(value) && value >= 1 && value <= 1000
  function follow(id, handlers) {
    const followed = openTabs().some((tab) => tab.id === id) ? mirror.attach(id, handlers) : null
    if (!followed) return null
    followers.set(id, (followers.get(id) ?? 0) + 1)
    let isFollowing = true
    return {
      snapshot: followed.snapshot,
      resize: (cols, rows) => { if (isFollowing && isSize(cols) && isSize(rows)) pcTabs.resize(id, cols, rows) },
      detach: () => {
        if (!isFollowing) return
        isFollowing = false
        followed.detach()
        const left = followers.get(id) - 1
        if (left > 0) return followers.set(id, left)
        followers.delete(id)
        const own = pcSizes.get(id)
        if (own) pcTabs.resize(id, own.cols, own.rows)
      }
    }
  }
  // The window's local work tree (folders stay here), and one opaque id per folder for the tree and the places
  let workSnapshot = []
  const folderKey = createProjectId()
  const workList = () => {
    const local = agentDeps?.shells()
    const cwds = new Map((local?.list() ?? []).filter((entry) => !entry.exited).map((entry) => [entry.id, local.agentOf?.(entry.id)?.cwd ?? entry.cwd]))
    return shareWorks({ projects: workSnapshot, agents: agents ? agents.list() : [], cwdOf: (id) => cwds.get(id), keyOf: folderKey })
  }
  // This PC's run configurations, by the worktrees of that tree
  const peerRuns = agentDeps?.runs
    ? createPeerRuns({
        runs: agentDeps.runs,
        folderOf: (treeId) => workSnapshot.flatMap((project) => project.worktrees).find((tree) => folderKey(tree.path) === treeId)?.path ?? null
      })
    : null
  /** The list's work tree with each worktree's run configurations */
  async function workListWithRuns() {
    const shared = workList()
    if (!peerRuns) return shared
    const works = await Promise.all(shared.works.map(async (work) => ({
      ...work,
      worktrees: await Promise.all(work.worktrees.map(async (tree) => ({ ...tree, runs: await peerRuns.list(tree.id) })))
    })))
    return { ...shared, works }
  }
  // New agents a linked PC may start here: in the folders this PC lists, with the CLI itself
  const places = agentDeps?.history && agentDeps.startAgent
    ? createAgentPlaces({ shells: agentDeps.shells, history: agentDeps.history, isFolder: isLocalFolder, keyOf: folderKey })
    : null
  const starter = places && {
    places: places.list,
    async start(kind, key, isStillAllowed) {
      const folder = await places.resolve(kind, key)
      if (!folder || !isStillAllowed()) throw new Error(NO_PLACE)
      try {
        // Preparing the CLI takes a moment: it asks again before it opens the shell
        const { shellId } = await agentDeps.startAgent({ kind, cwd: folder, isStillAllowed })
        startingShells.set(shellId, Date.now() + STARTING_MS)
        return { shellId }
      } catch {
        // The reason may name a path of this PC
        throw new Error(NO_START)
      }
    }
  }
  const backend = {
    agents,
    starter,
    shells,
    runs: peerRuns && {
      act: (treeId, presetId, action, isAllowed) => peerRuns.act(treeId, presetId, action, () => isAllowed() && isActive())
    },
    list: async () => ({
      ...sessionTree({ folders: readFolders(), sessions: readSessions(), expandedIds: readExpandedFolders(), openTabs: readOpenTabs() }),
      tabs: tabList({ tabs: openTabs(), sessions: readSessions(), folders: readFolders() }),
      ...await workListWithRuns()
    }),
    tabs: {
      attach: follow,
      write: (id, data) => {
        const tab = openTabs().find((entry) => entry.id === id)
        if (tab?.connected) pcTabs.write(id, data)
      },
      /** The SSH connection of an open tab, for what a linked PC does on that server (proxy.js) */
      connection: (id) => (openTabs().some((tab) => tab.id === id && tab.connected) ? pcTabs.connection?.(id) ?? null : null)
    }
  }

  const server = createPcLinkServer({ store, backend, onPair: register, onUnpair: forget, isLocked, log, onChange: changed })

  /** What this PC must keep open so that linked PCs can reach it */
  function publish() {
    if (!isActive() || !server.isRunning) return publisher.stop()
    return publisher.sync([store.relay, ...store.peers().map((peer) => peer.publish)].filter(Boolean))
  }

  /** Listens on this PC's loopback (for tunnels) and, with Tailscale, on that address */
  async function start() {
    if (starting) return starting
    if (!isActive()) return undefined
    starting = (async () => {
      lastError = null
      const tailnet = findTailnetAddress(networkInterfaces())
      const loopback = { host: '127.0.0.1', port: store.port, allow: () => true }
      const addresses = tailnet ? [loopback, { host: tailnet, port: store.port, allow: isTailnetAddress, perAddress: MAX_UNSIGNED_PER_ADDRESS }] : [loopback]
      try {
        await server.start(addresses)
        listeningTailnet = tailnet
        // Locked or switched off while the port was opening
        if (!isActive()) stop()
        else publish()
      } catch (err) {
        server.stop()
        lastError = err && err.code === 'EADDRINUSE' ? `${store.port}번 포트를 다른 프로그램이 쓰고 있습니다.` : `PC 연동을 시작하지 못했습니다: ${err.message}`
      }
    })().finally(() => { starting = null })
    return starting
  }

  function stop() {
    // A link made before locking or switching off must not work afterwards
    store.cancelPairing()
    publisher.stop()
    server.stop()
    listeningTailnet = null
    mirror.clear()
    for (const connections of outgoing.values()) for (const conn of connections) conn.end()
    outgoing.clear()
    for (const chatId of [...peerChats.keys()]) dropChat(chatId)
  }

  /** A connection to a linked PC, tracked so that unlinking or locking ends it */
  async function connectTo(peer) {
    const keys = store.secrets()
    if (!keys) throw new Error('PC 연동의 비밀 키를 열 수 없습니다.')
    const route = await routes.openSocket(peer.route)
    let conn
    try {
      conn = await connectPeer({ sock: route.sock, fingerprint: peer.fingerprint, privateKey: keys.userKey })
    } catch (err) {
      route.close()
      throw err
    }
    const connections = outgoing.get(peer.id) ?? new Set()
    outgoing.set(peer.id, connections.add(conn))
    conn.on('close', () => {
      connections.delete(conn)
      route.close()
    })
    conn.on('error', () => conn.end())
    return conn
  }

  function linkedPeer(peerId) {
    if (!isActive()) throw new Error('PC 연동이 꺼져 있습니다.')
    const peer = store.peer(String(peerId))
    if (!peer) throw new Error('연동이 해제된 PC 입니다.')
    return peer
  }

  /** A tab's shell on a linked PC: `{ conn, stream }`, the shape of an SSH tab */
  async function openShell(target, size) {
    const peer = linkedPeer(target?.peerId)
    const id = String(target?.id ?? '')
    if (!id || id.length > 200 || /[\u0000-\u001f]/.test(id)) throw new Error('열 세션을 알 수 없습니다.')
    const conn = await connectTo(peer)
    try {
      const stream = await openChannel(conn, target.kind === 'tab' ? 'tab' : 'open', id, size)
      return { conn, stream }
    } catch (err) {
      conn.end()
      throw err
    }
  }

  /** A linked PC proved the code and registers; the answer is this PC's half of the link */
  function register({ name, userKey, hostKey, back } = {}) {
    let route
    if (back?.kind === 'direct' && isTailnetAddress(back.host) && isPort(back.port)) route = { kind: 'direct', host: back.host, port: back.port }
    else if (back?.kind === 'loopback' && isPort(back.port)) route = { kind: 'loopback', port: back.port }
    else if (back?.kind === 'relay' && isPort(back.port) && store.relay) route = { kind: 'tunnel', sessionId: store.relay.sessionId, port: back.port }
    else throw new Error('되돌아오는 연결 방법을 알 수 없습니다.')
    const peer = store.addPeer({ name, publicKey: userKey, hostPublicKey: hostKey, route })
    log('paired', { pc: peer.name })
    setImmediate(publish)
    return { name: store.name, userKey: store.userPublicKey, hostKey: store.hostPublicKey }
  }

  function forget(peerId) {
    const peer = store.peer(peerId)
    if (!peer) return
    store.removePeer(peerId)
    server.disconnectPeer(peerId)
    for (const conn of outgoing.get(peerId) ?? []) conn.end()
    outgoing.delete(peerId)
    log('removed', { pc: peer.name })
    publish()
    changed()
  }

  /** The routes a pasted link needs: ours to it, what we publish, and how it comes back */
  async function planRoutes(link, via) {
    const kind = via?.kind
    if (!ROUTE_KINDS.has(kind)) throw new Error('연결 방식을 고르세요.')
    if (kind === 'direct') {
      if (!link.host) throw new Error('상대 PC 에 Tailscale 주소가 없습니다. 다른 연결 방식을 고르세요.')
      if (!listeningTailnet) throw new Error('이 PC 의 Tailscale 주소를 찾지 못했습니다. Tailscale 을 켠 뒤 다시 시도하세요.')
      return { route: { kind: 'direct', host: link.host, port: link.port }, publish: null, back: { kind: 'direct', host: listeningTailnet, port: store.port } }
    }
    const sessionId = String(via.sessionId ?? '')
    if (!findSession(sessionId)) throw new Error('거쳐 갈 저장 세션을 고르세요.')
    if (kind === 'relay' && !link.relayPort) throw new Error('이 링크에는 중계 정보가 없습니다. 상대 PC 에서 중계 서버를 고른 뒤 링크를 다시 만드세요.')
    const port = await routes.findPublishPort(sessionId, store.publishPort)
    return {
      route: { kind: 'tunnel', sessionId, port: kind === 'relay' ? link.relayPort : link.port },
      publish: { sessionId, port },
      back: { kind: kind === 'relay' ? 'relay' : 'loopback', port }
    }
  }

  /** Links this PC with the PC that made the link; both can reach each other afterwards */
  async function add(text, via, otp) {
    const link = decodeLink(text)
    if (link.fingerprint === store.fingerprint) throw new Error('이 PC 에서 만든 링크입니다. 상대 PC 에 붙여넣으세요.')
    const plan = await planRoutes(link, via)
    const route = await routes.openSocket(plan.route)
    try {
      const conn = await connectPeer({ sock: route.sock, fingerprint: link.fingerprint, pairing: { code: link.code, otp: String(otp ?? '').trim() } })
      try {
        const reply = await pairPeer(conn, { name: store.name, userKey: store.userPublicKey, hostKey: store.hostPublicKey, back: plan.back })
        if (!reply?.ok) throw new Error(cleanName(reply?.error, '상대 PC 가 등록하지 않았습니다.'))
        const hostBytes = publicKeyBytes(reply.hostKey)
        if (!hostBytes || fingerprintOf(hostBytes) !== link.fingerprint) throw new Error('상대 PC 의 답이 링크와 맞지 않습니다.')
        const peer = store.addPeer({ name: reply.name, publicKey: reply.userKey, hostPublicKey: reply.hostKey, route: plan.route, publish: plan.publish })
        log('paired', { pc: peer.name })
        publish()
        changed()
        return peer
      } finally {
        conn.end()
      }
    } finally {
      route.close()
    }
  }

  async function remove(peerId) {
    const peer = store.peer(String(peerId))
    if (!peer) return
    // Told when it can be reached; either way it cannot come in any more
    const told = connectTo(peer).then(unpairPeer).catch(() => {})
    await Promise.race([told, new Promise((resolve) => setTimeout(resolve, UNPAIR_WAIT_MS).unref?.())])
    forget(peer.id)
  }

  function status() {
    const locked = isLocked()
    const connected = new Set(server.connected())
    return {
      success: true,
      enabled: store.enabled,
      name: store.name,
      port: store.port,
      isRunning: server.isRunning,
      tailscale: listeningTailnet,
      relaySessionId: store.relay?.sessionId ?? null,
      peers: locked ? [] : store.peers().map((peer) => ({
        id: peer.id,
        name: peer.name,
        kind: peer.route.kind,
        viaSessionId: peer.route.sessionId ?? peer.publish?.sessionId ?? null,
        isConnectedHere: connected.has(peer.id)
      })),
      publishing: publisher.status().map(({ sessionId, isUp, error }) => ({ sessionId, isUp, error })),
      error: lastError
    }
  }

  function createLink() {
    if (!server.isRunning) return { success: false, error: 'PC 연동이 켜져 있지 않습니다.' }
    const { code, expiresAt } = store.startPairing()
    const link = encodeLink({ name: store.name, fingerprint: store.fingerprint, code, port: store.port, host: listeningTailnet, relayPort: store.relay?.port ?? null })
    return { success: true, link, expiresAt }
  }

  /** Every handler: the main window's main frame, and the app unlocked */
  /** `whileLocked`: for what only lets go of something (a window locking closes its chats) */
  function handle(channel, run, { whileLocked = false } = {}) {
    ipcMain.handle(channel, async (event, payload) => {
      if (!fromMainWindow(event) || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return NOT_ALLOWED
      if (isLocked() && !whileLocked) return APP_LOCKED
      try {
        return await run(payload ?? {})
      } catch (err) {
        return { success: false, error: err.message }
      }
    })
  }

  handle('pc-link-status', async () => {
    // Tailscale may have come up after the app did; nobody is cut off for it
    const isLate = server.isRunning && !listeningTailnet && findTailnetAddress(networkInterfaces()) && server.connected().length === 0
    if (store.enabled && (!server.isRunning || isLate)) {
      if (isLate) server.stop()
      await start()
    }
    return status()
  })
  handle('pc-link-set-enabled', async ({ enabled }) => {
    store.setEnabled(enabled === true)
    log(enabled === true ? 'enabled' : 'disabled')
    if (store.enabled) await start()
    else stop()
    return status()
  })
  handle('pc-link-set-name', ({ name }) => {
    store.setName(name)
    return status()
  })
  handle('pc-link-set-relay', ({ sessionId }) => {
    if (sessionId && !findSession(String(sessionId))) return { success: false, error: '저장 세션을 찾을 수 없습니다.' }
    store.setRelay(sessionId ? String(sessionId) : null)
    publish()
    return status()
  })
  handle('pc-link-create-link', createLink)
  handle('pc-link-authenticator', () => {
    const secret = store.enabled ? store.secrets()?.totpSecret : null
    if (!secret) return { success: false, error: 'PC 연동을 먼저 켜세요.' }
    const qr = require('qrcode').create(totp.otpauthUrl(secret, { account: `${store.name} (PC 연동)` }), { errorCorrectionLevel: 'M' })
    return { success: true, secret, qr: { size: qr.modules.size, cells: Array.from(qr.modules.data) } }
  })
  handle('pc-link-add', async ({ link, via, otp }) => {
    if (!server.isRunning) return { success: false, error: '이 PC 의 PC 연동을 먼저 켜세요.' }
    const peer = await add(link, via, otp)
    return { ...status(), added: peer.name }
  })
  handle('pc-link-remove', async ({ peerId }) => {
    await remove(peerId)
    return status()
  })
  // Chats of the linked PCs' agents open in this window: chat id (the window's) → connection
  const peerChats = new Map()

  function dropChat(chatId) {
    const entry = peerChats.get(chatId)
    if (!entry) return
    peerChats.delete(chatId)
    for (const settle of entry.waiting.values()) settle({ ok: false, error: CHAT_GONE })
    entry.waiting.clear()
    entry.chat?.close()
    entry.conn?.end()
  }

  handle('pc-link-chat-open', async ({ peerId, shellId, chatId }) => {
    if (!CHAT_ID.test(chatId) || !LOCAL_SHELL.test(shellId)) throw new Error('채팅을 열 수 없습니다.')
    if (peerChats.has(chatId) || peerChats.size >= MAX_PEER_CHATS) throw new Error(`상대 PC 의 채팅은 ${MAX_PEER_CHATS}개까지 열 수 있습니다.`)
    const entry = { conn: null, chat: null, waiting: new Map(), seq: 0 }
    peerChats.set(chatId, entry)
    // Nothing of a conversation reaches a locked window: the chat is let go instead
    const emit = (event) => {
      if (peerChats.get(chatId) !== entry) return undefined
      return isLocked() ? dropChat(chatId) : notify('pc-link-chat-event', { chatId, ...event })
    }
    const onMessage = (message) => {
      if (message.type === 'frame') return emit({ type: 'frame', frame: cleanChatFrame(message.frame) })
      if (message.type === 'closed') return emit({ type: 'closed', error: typeof message.error === 'string' ? message.error.slice(0, 300) : undefined })
      if (message.type !== 'result') return undefined
      entry.waiting.get(message.id)?.({ ok: message.ok === true, error: typeof message.error === 'string' ? onThatPc(message.error.slice(0, 300)) : undefined,
        reason: CHAT_REASONS.has(message.reason) ? message.reason : undefined,
        imageId: typeof message.imageId === 'string' && IMAGE_ID.test(message.imageId) ? message.imageId : undefined })
      return undefined
    }
    const onClose = () => {
      emit({ type: 'closed' })
      if (peerChats.get(chatId) === entry) dropChat(chatId)
    }
    try {
      entry.conn = await connectTo(linkedPeer(peerId))
      entry.chat = await openChat(entry.conn, shellId, { onMessage, onClose })
    } catch (error) {
      if (peerChats.get(chatId) === entry) dropChat(chatId)
      entry.conn?.end()
      throw error
    }
    // Closed by the window while it was connecting
    if (peerChats.get(chatId) !== entry) {
      entry.chat.close()
      entry.conn.end()
    }
    return { success: true }
  })

  handle('pc-link-chat-act', async ({ chatId, action, text, key, signature, itemId, answers, data, imageIds }) => {
    const entry = peerChats.get(chatId)
    if (!entry?.chat || !CHAT_ACTIONS.has(action)) throw new Error(CHAT_GONE)
    if (data !== undefined && (typeof data !== 'string' || data.length > MAX_IMAGE_CHARS)) throw new Error('이미지가 너무 큽니다.')
    const id = ++entry.seq
    const result = await new Promise((resolve) => {
      const timer = setTimeout(() => settle({ ok: false, error: '상대 PC 가 응답하지 않습니다.' }), action === 'image' ? IMAGE_ACTION_MS : CHAT_ACTION_MS)
      timer.unref?.()
      function settle(value) {
        clearTimeout(timer)
        entry.waiting.delete(id)
        resolve(value)
      }
      entry.waiting.set(id, settle)
      entry.chat.send({ id, action, text, key, signature, itemId, answers, data, imageIds })
    })
    return { success: true, ...result }
  })

  handle('pc-link-chat-close', async ({ chatId }) => {
    dropChat(chatId)
    return { success: true }
  }, { whileLocked: true })

  /** One question to a linked PC over a connection of its own */
  async function askPeer(peerId, ask) {
    const conn = await connectTo(linkedPeer(peerId))
    try {
      return await ask(conn)
    } finally {
      conn.end()
    }
  }

  handle('pc-link-set-works', ({ projects }) => {
    workSnapshot = cleanWorkSnapshot(projects)
    return { success: true }
  })

  handle('pc-link-run', async ({ peerId, treeId, presetId, action }) => {
    if (!['start', 'restart', 'stop'].includes(action) || !PLACE_KEY.test(treeId) || !PRESET_ID.test(presetId)) return { success: false, error: '요청이 올바르지 않습니다.' }
    const reply = await askPeer(peerId, (conn) => runPeerPreset(conn, action, treeId, presetId))
    return reply?.ok ? { success: true } : { success: false, error: typeof reply?.error === 'string' ? reply.error.slice(0, 200) : '실행 구성을 바꾸지 못했습니다.' }
  })

  handle('pc-link-places', async ({ peerId }) => {
    const reply = await askPeer(peerId, listPlaces)
    if (!reply?.ok) return { success: false, error: cleanName(reply?.error, '상대 PC 에서 새 작업을 시작할 수 없습니다.') }
    return { success: true, places: cleanPlaces(reply.places) }
  })

  handle('pc-link-start', async ({ peerId, kind, key }) => {
    if (!AGENT_KINDS.has(kind) || typeof key !== 'string' || !PLACE_KEY.test(key)) return { success: false, error: NO_PLACE }
    const reply = await askPeer(peerId, (conn) => startPeerAgent(conn, kind, key))
    if (!reply?.ok || !LOCAL_SHELL.test(reply.shellId)) return { success: false, error: typeof reply?.error === 'string' ? reply.error.slice(0, 200) : NO_START }
    return { success: true, shellId: reply.shellId }
  })

  handle('pc-link-peer-list', async ({ peerId }) => {
    const conn = await connectTo(linkedPeer(peerId))
    try {
      return { success: true, ...cleanPeerList(await listPeer(conn)) }
    } finally {
      conn.end()
    }
  })

  return {
    start,
    stop,
    openShell,
    /** Output and size of this PC's SSH tabs, for a linked PC that follows one */
    tabOutput: {
      record: (id, data) => mirror.record(id, data),
      resize: (id, cols, rows) => {
        if (isSize(Number(cols)) && isSize(Number(rows))) pcSizes.set(id, { cols: Number(cols), rows: Number(rows) })
        mirror.resize(id, cols, rows)
      },
      ended: (id, reason) => {
        if (reason === 'closed') pcSizes.delete(id)
        mirror.ended(id, reason)
      }
    }
  }
}

module.exports = { registerPcLink }
