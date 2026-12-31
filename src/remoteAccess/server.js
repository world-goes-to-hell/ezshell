// The web server of remote access: a small page for a phone's browser and a WebSocket that carries
// terminal input and output. It listens only on this PC's Tailscale address and answers only
// connections from Tailscale addresses; a device must be registered and give the authenticator's
// code before anything else is answered.
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.
const http = require('http')
const https = require('https')
const fs = require('fs')
const path = require('path')
const { randomUUID } = require('crypto')
const { WebSocketServer } = require('ws')
const { isTailnetAddress } = require('./tailnet.js')
const { readSubscription } = require('./webPush.js')
const { createBrowserViewer } = require('./browserViewer.js')

/** Signed-in connections at once */
const MAX_CLIENTS = 4
const PARKED_SHELL_MS = 10 * 60 * 1000
/** Connections that have not signed in: they do not take the places above */
const MAX_WAITING = 12
const MAX_WAITING_PER_ADDRESS = 3
/** A connection that has not signed in is dropped after this */
const SIGN_IN_MS = 60 * 1000
/** A signed-in connection without any input is dropped after this */
const IDLE_MS = 15 * 60 * 1000
const SOCKET_PING_MS = 30 * 1000
const MAX_MESSAGE_BYTES = 64 * 1024
/** Failed registrations and sign-ins: a connection is dropped at the first limit, its address refused at the second */
const MAX_FAILURES_PER_CONNECTION = 5
const MAX_FAILURES_PER_ADDRESS = 10
const FAILURE_WINDOW_MS = 5 * 60 * 1000
const MAX_TRACKED_ADDRESSES = 256
/** Shell output is sent in batches, and the shell is paused while the device is this far behind */
const OUTPUT_BATCH_MS = 20
const OUTPUT_FLUSH_CHARS = 64 * 1024
const OUTPUT_PAUSE_BYTES = 1024 * 1024
const OUTPUT_RESUME_BYTES = 128 * 1024
const OUTPUT_POLL_MS = 100
/** Output kept while the shell is still opening (the device has no id for it yet) */
const MAX_EARLY_OUTPUT_CHARS = 256 * 1024
/** An answer to an MCP question is not taken sooner than this after the device was sent it (as in the PC dialog) */
const APPROVAL_ARM_MS = 800
/** MCP activity sent to a device: what one request printed (its end), and all requests together */
const ACTIVITY_OUTPUT_CHARS = 16 * 1024
const ACTIVITY_TOTAL_CHARS = 400 * 1024
const MAX_ACTIVITY_ITEMS = 100

/** What a device gets of a request. Anything else the PC keeps about it (a file change's content) is not sent. */
const ACTIVITY_FIELDS = ['id', 'time', 'sessionId', 'sessionName', 'command', 'level', 'reasons', 'state', 'startedAt', 'finishedAt', 'cwd', 'exitCode', 'timedOut', 'truncated', 'error', 'background', 'jobId', 'transfer', 'outputTrimmed']
/** A device that has this much unread data gets no more activity until it has caught up (questions are always sent) */
const ACTIVITY_BACKLOG_BYTES = 1024 * 1024
/** A PC tab's output cannot be paused for one phone (the PC would stall): a phone this far behind stops following it */
const TAB_BACKLOG_BYTES = 2 * 1024 * 1024
const MAX_TABS_PER_DEVICE = 6
/** Typing into a PC tab is logged once per attach, then at most this often (the log names the tab, never the keys) */
const TAB_INPUT_LOG_MS = 60 * 1000
const TAB_ERRORS = {
  limit: `PC 탭은 기기당 ${MAX_TABS_PER_DEVICE}개까지 이어 볼 수 있습니다.`,
  missing: '그 탭은 PC 에 없습니다. 목록을 새로 고쳐 주세요.',
  notAttached: '탭을 먼저 열어 주세요.',
  slow: '휴대폰이 출력을 따라가지 못해 이어 보기를 멈췄습니다. 다시 열어 주세요.',
  viewOnly: '빠른 연결 탭은 휴대폰에서 보기만 할 수 있습니다.'
}
const TABS_OFF = '휴대폰에서 PC 탭 이어 보기가 꺼져 있습니다. PC 의 설정 > 원격 접속에서 켜 주세요.'
/** Any device this far behind is cut off (chat frames, lists and activity included): it stops reading */
const MAX_BACKLOG_BYTES = 4 * 1024 * 1024
const AGENTS_OFF = '휴대폰에서 에이전트 쓰기가 꺼져 있습니다. PC 의 설정 > 원격 접속에서 켜 주세요.'

/**
 * A request as a device gets it: the named fields, and the end of what it printed and of its
 * result text, within `budget` characters; `outputTrimmed` when the start of the output was dropped.
 */
function trimOutput(item, budget = ACTIVITY_OUTPUT_CHARS) {
  if (!item || typeof item !== 'object') return item
  const picked = {}
  for (const field of ACTIVITY_FIELDS) if (item[field] !== undefined) picked[field] = item[field]
  if (typeof item.output === 'string') picked.output = item.output.slice(-Math.max(1, Math.min(ACTIVITY_OUTPUT_CHARS, budget || 1)))
  if (!Array.isArray(item.outputParts)) return picked
  item = { ...picked, outputParts: item.outputParts }
  const parts = item.outputParts.map((part) => ({ stream: part?.stream === 'stderr' ? 'stderr' : 'stdout', text: String(part?.text ?? '') }))
  const total = parts.reduce((sum, part) => sum + part.text.length, 0)
  const limit = Math.max(0, budget)
  const kept = []
  let left = limit
  for (let i = parts.length - 1; i >= 0 && left > 0; i--) {
    const text = parts[i].text.slice(-left)
    kept.unshift({ stream: parts[i].stream, text })
    left -= text.length
  }
  return { ...item, outputParts: kept, ...(total > limit ? { outputTrimmed: true } : {}) }
}

/** The newest requests, oldest first, with their output cut to fit a phone */
function activityForDevice(items) {
  const recent = (Array.isArray(items) ? items : []).slice(-MAX_ACTIVITY_ITEMS)
  let left = ACTIVITY_TOTAL_CHARS
  const out = []
  // The newest requests get their output first; older ones lose it when the total is used up
  for (let i = recent.length - 1; i >= 0; i--) {
    const trimmed = trimOutput(recent[i], Math.min(ACTIVITY_OUTPUT_CHARS, left))
    left -= (trimmed.outputParts ?? []).reduce((sum, part) => sum + part.text.length, 0) + (trimmed.output?.length ?? 0)
    left = Math.max(0, left)
    out.unshift(trimmed)
  }
  return out
}

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/theme.js': ['theme.js', 'text/javascript; charset=utf-8'],
  '/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
  // The parts of the page (plain scripts, no build step) and its service worker (notifications)
  '/sessions.js': ['sessions.js', 'text/javascript; charset=utf-8'],
  '/approvals.js': ['approvals.js', 'text/javascript; charset=utf-8'],
  '/activity.js': ['activity.js', 'text/javascript; charset=utf-8'],
  '/push.js': ['push.js', 'text/javascript; charset=utf-8'],
  // Step 3: the PC's tabs and agents (docs/plan/2026-11-24-remote-access-tabs-and-agents.md)
  '/tabs.js': ['tabs.js', 'text/javascript; charset=utf-8'],
  '/browser.js': ['browser.js', 'text/javascript; charset=utf-8'],
  '/agents.js': ['agents.js', 'text/javascript; charset=utf-8'],
  '/agentQuestions.js': ['agentQuestions.js', 'text/javascript; charset=utf-8'],
  '/agents.css': ['agents.css', 'text/css; charset=utf-8'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8']
}
// Shared assets: [file copied to web/vendor by the build, source fallback, type]
const VENDOR = {
  '/app-icon.svg': ['app-icon.svg', '../renderer/assets/app-icon.svg', 'image/svg+xml'],
  '/vendor/PretendardVariable.woff2': ['PretendardVariable.woff2', '../renderer/assets/fonts/PretendardVariable.woff2', 'font/woff2'],
  '/vendor/JetBrainsMono-Regular.woff2': ['JetBrainsMono-Regular.woff2', '../renderer/assets/fonts/JetBrainsMono-Regular.woff2', 'font/woff2'],
  '/vendor/D2Coding-Regular.woff2': ['D2Coding-Regular.woff2', '../renderer/assets/fonts/D2Coding-Regular.woff2', 'font/woff2'],
  '/vendor/title-bar.css': ['title-bar.css', '../renderer/styles/app/title-bar.css', 'text/css; charset=utf-8'],
  '/vendor/terminal-tabs.css': ['terminal-tabs.css', '../renderer/styles/app/terminal-tabs.css', 'text/css; charset=utf-8'],
  '/vendor/agent-work-trace.css': ['agent-work-trace.css', '../renderer/styles/app/agent-work-trace.css', 'text/css; charset=utf-8'],
  '/vendor/xterm.js': ['xterm.js', 'xterm/lib/xterm.js', 'text/javascript; charset=utf-8'],
  '/vendor/xterm.css': ['xterm.css', 'xterm/css/xterm.css', 'text/css; charset=utf-8'],
  '/vendor/xterm-addon-fit.js': ['xterm-addon-fit.js', 'xterm-addon-fit/lib/xterm-addon-fit.js', 'text/javascript; charset=utf-8'],
  '/vendor/terminalWidth.js': ['terminalWidth.js', '../terminalWidth.js', 'text/javascript; charset=utf-8']
}

/**
 * The built app serves copies beside the page. Tests from the source tree use the original files.
 */
function vendorPath(webDir, [name, source]) {
  const copied = path.join(webDir, 'vendor', name)
  if (fs.existsSync(copied)) return copied
  try {
    return require.resolve(source)
  } catch {
    return copied
  }
}

/** The page may talk only to this server: 'self' does not cover ws: in every browser, so the socket's address is named */
const headersFor = (scheme, name, port) => ({
  'Content-Security-Policy': `default-src 'self'; connect-src 'self' ${scheme === 'https' ? 'wss' : 'ws'}://${name}:${port}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store'
})

/** A closing socket waits for the other side's answer (up to 30 s in ws); after this it is cut */
const CLOSE_GRACE_MS = 2000
function closeSocket(socket) {
  socket.close()
  setTimeout(() => socket.terminate(), CLOSE_GRACE_MS).unref()
}

const ERRORS = {
  locked: '여러 번 틀려서 잠시 막혔습니다. 5분 뒤에 다시 시도하세요.',
  'bad-code': '코드가 맞지 않습니다.',
  'unknown-device': '등록되지 않은 기기입니다. PC 의 ezShell 설정에서 다시 등록하세요.',
  'too-many': '등록할 수 있는 기기 수를 넘었습니다. PC 에서 쓰지 않는 기기를 해제하세요.',
  'trust-expired': '하루가 지나 다시 인증이 필요합니다. 인증 앱의 코드를 입력하세요.',
  'bad-ticket': '저장된 인증이 맞지 않습니다. 인증 앱의 코드를 입력하세요.',
  full: '접속한 기기가 너무 많습니다.',
  appLocked: 'PC 의 ezShell 이 잠겨 있습니다.',
  tooManyFailures: '여러 번 실패해서 연결을 끊었습니다. 잠시 뒤에 다시 시도하세요.'
}

/**
 * @param {object} deps
 * @param {object} deps.store accessStore
 * @param {object} deps.shells remote shells
 * @param {() => { folders: object[], sessions: object[] }} deps.listSessions names, colours and order only
 * @param {() => object} [deps.readTheme] CSS variables validated by the remote access controller
 * @param {() => boolean} deps.isLocked the app is locked (nothing is answered)
 * @param {{ current: () => object | null, respond: (id: string, approved: boolean, device: string) => boolean }} [deps.approvals]
 *   MCP questions: the one being asked now, and answering it as a device. Without it devices get none.
 * @param {{ list: () => object[], cancel: (id: string) => boolean }} [deps.activity] MCP requests and stopping one
 * @param {{ list: () => object[], attach: (id: string, handlers: object) => object | null, write: (id: string, data: string) => string | null }} [deps.tabs]
 *   the PC's SSH tabs (controller.js): listing, following one's output, typing into it
 * @param {object} [deps.agents] the PC's agents (agentBridge.js); `enabled` is false while the setting is off
 * @param {(event: string, detail?: object) => void} [deps.log]
 * @param {() => void} [deps.onChange] connected devices changed
 */
function createAccessServer({ store, shells, listSessions, isLocked, approvals = null, activity = null, tabs = null, browser = null, agents = null, log = () => {}, onChange = () => {}, webDir = path.join(__dirname, 'web'), now = Date.now, isAllowedAddress = isTailnetAddress, readTheme = () => ({}) }) {
  let server = null
  let sockets = null
  let address = null
  let headers = {}
  /** A start that has not finished listening yet (two callers must not both listen) */
  let starting = null
  const clients = new Set()
  /** Failed attempts by address: Map<address, { count, until }> */
  const failures = new Map()
  /** The agent list last sent to watching devices (as JSON), so an unchanged list is not sent again */
  let lastAgents = null
  const agentsOn = () => Boolean(agents && agents.enabled)
  const tabsOn = () => tabs?.enabled === true
  const browserOn = () => browser?.enabled === true
  const anyTabs = () => tabsOn() || browserOn()
  const features = () => ({ tabs: anyTabs(), agents: agentsOn() })
  const tabMessage = () => ({ type: 'tabs',
    tabs: [...(tabsOn() ? tabs.list() : []), ...(browserOn() ? browser.list() : [])],
    ...(anyTabs() ? {} : { error: TABS_OFF }) })

  const isRefused = (remote) => {
    const entry = failures.get(remote)
    if (!entry) return false
    if (now() >= entry.until) {
      failures.delete(remote)
      return false
    }
    return entry.count >= MAX_FAILURES_PER_ADDRESS
  }
  function countFailure(remote) {
    const entry = failures.get(remote)
    if (entry && now() < entry.until) {
      entry.count += 1
      return
    }
    // A full table is emptied rather than grown: the limits start over, which only helps for a moment
    if (failures.size >= MAX_TRACKED_ADDRESSES) failures.clear()
    failures.set(remote, { count: 1, until: now() + FAILURE_WINDOW_MS })
  }

  /** A question as a device gets it: with the time left, since the phone's clock may differ from this PC's */
  const forDevice = (request) => ({ ...request, remainingMs: Math.max(0, Number(request.expiresAt) - now()) })
  const signedIn = () => [...clients].filter((c) => c.device)
  /** A device that stopped reading: what it follows stops and the connection is closed, before main's memory fills */
  function cutOff(client) {
    for (const tab of [...(client.tabs?.values() ?? [])]) tab.stop()
    agents?.closeViewer(client.viewer)
    client.browser?.close()
    client.watchesAgents = false
    client.watchesActivity = false
    closeSocket(client.socket)
  }
  const sendTo = (client, message) => {
    if (client.socket.readyState !== client.socket.OPEN) return
    const pending = client.socket.bufferedAmount
    if (pending > MAX_BACKLOG_BYTES) return cutOff(client)
    const payload = JSON.stringify(message)
    if (pending + Buffer.byteLength(payload) > MAX_BACKLOG_BYTES) return cutOff(client)
    client.socket.send(payload)
  }

  function canSendActivity(client) {
    const pending = client.socket.bufferedAmount
    if (pending > MAX_BACKLOG_BYTES) {
      cutOff(client)
      return false
    }
    return pending <= ACTIVITY_BACKLOG_BYTES
  }

  /** The only name this server answers to. A page reached by another name (DNS rebinding) gets nothing. */
  const ownHost = () => (address ? `${address.name}:${address.port}` : null)
  const ownOrigin = () => (address ? `${address.scheme}://${address.name}:${address.port}` : null)
  /** Notifications need a page served over HTTPS (a service worker); the key is the one devices subscribe with */
  const pushInfo = () => (address && address.scheme === 'https' ? { available: true, publicKey: store.vapidKeys().publicKey } : { available: false, publicKey: null })

  function serve(req, res) {
    // Anything not from Tailscale gets nothing, not even an error page
    if (!isAllowedAddress(req.socket.remoteAddress)) {
      req.socket.destroy()
      return
    }
    const url = (req.url || '/').split('?')[0]
    if (req.headers.host !== ownHost()) {
      // Opened by a name (MagicDNS): sent to the address, so the page's origin is the one the socket accepts
      if (req.method === 'GET' && url === '/') res.writeHead(302, { ...headers, Location: `${ownOrigin()}/` })
      else res.writeHead(421, headers)
      res.end()
      return
    }
    const file = STATIC[url] ? [path.join(webDir, STATIC[url][0]), STATIC[url][1]]
      : VENDOR[url] ? [vendorPath(webDir, VENDOR[url]), VENDOR[url][2]]
        : null
    if (req.method !== 'GET' || !file) {
      res.writeHead(404, headers)
      res.end()
      return
    }
    fs.readFile(file[0], (err, body) => {
      if (err) {
        // A listed file that is not there (a part of the page not written yet) is simply not found
        res.writeHead(err.code === 'ENOENT' ? 404 : 500, headers)
        res.end()
        return
      }
      res.writeHead(200, { ...headers, 'Content-Type': file[1] })
      res.end(body)
    })
  }

  function accept(socket, remote) {
    // viewer: this connection's key for the chats it follows (one phone may connect twice)
    const client = { socket, remote, device: null, timer: null, failures: 0, outputs: new Set(), askedAt: new Map(), watchesActivity: false, tabs: new Map(), watchesAgents: false, viewer: `remote:${randomUUID()}` }
    // First of all: a socket without an error listener throws into the main process
    socket.on('error', () => socket.terminate())
    const send = (message) => sendTo(client, message)
    if (browser) client.browser = createBrowserViewer({
      browser, send, now, canAsk: agentsOn,
      canUse: () => socket.readyState === socket.OPEN && client.device && store.hasDevice(client.device.id) && !isLocked() && browserOn(),
      attachError: viewId => !client.browser.has(viewId) && atTabLimit() ? TAB_ERRORS.limit : '',
      log: (event, detail) => log(event, { device: client.device.name, ...detail })
    })
    const parkedShells = new Map()
    const drop = (reason, code) => {
      if (reason) send({ type: 'bye', message: reason, ...(code && { code }) })
      closeSocket(socket)
    }
    client.drop = drop
    const arm = (ms) => {
      clearTimeout(client.timer)
      client.timer = setTimeout(() => drop(client.device ? '입력이 없어 연결을 끊었습니다.' : null, 'idle'), ms)
    }
    const waiting = [...clients].filter((c) => !c.device)
    if (waiting.length >= MAX_WAITING || waiting.filter((c) => c.remote === remote).length >= MAX_WAITING_PER_ADDRESS) {
      drop(ERRORS.full)
      return
    }
    clients.add(client)
    arm(SIGN_IN_MS)

    // WebSocket control frames check the transport without extending sign-in or idle time.
    let awaitingPong = false
    socket.on('pong', () => { awaitingPong = false })
    const heartbeat = setInterval(() => {
      if (socket.readyState !== socket.OPEN) return
      if (awaitingPong) return socket.terminate()
      awaitingPong = true
      socket.ping()
    }, SOCKET_PING_MS).unref()

    socket.on('close', () => {
      clearInterval(heartbeat)
      clearTimeout(client.timer)
      clients.delete(client)
      for (const timer of parkedShells.values()) clearTimeout(timer)
      parkedShells.clear()
      for (const stop of [...client.outputs]) stop()
      shells.closeAll(client)
      for (const tab of [...client.tabs.values()]) tab.stop()
      agents?.closeViewer(client.viewer)
      client.browser?.close()
      if (client.device) {
        log('disconnect', { device: client.device.name })
        onChange()
      }
    })

    /**
     * A device that has just proved itself (by a code, or by its remembered ticket) joins.
     * Every check that guards a sign-in guards both ways in here. Returns false when
     * the connection was dropped (too many devices), so the caller stops.
     */
    function enter(device) {
      if ([...clients].filter((c) => c.device).length >= MAX_CLIENTS) { drop(ERRORS.full); return false }
      client.device = device
      arm(IDLE_MS)
      onChange()
      return true
    }

    function sendReady() {
      // A question that was already being asked when the device came in
      const asked = approvals ? approvals.current() : null
      if (asked) client.askedAt.set(asked.id, now())
      send({ type: 'ready', device: client.device.name, ...listSessions(), approvals: asked ? [forDevice(asked)] : [], push: pushInfo(), features: features(), theme: readTheme() })
    }

    /** A failed registration or sign-in: answered, counted, and the connection dropped when there are too many */
    function refuse(kind, code) {
      log(kind, { reason: code, from: remote })
      client.failures += 1
      countFailure(remote)
      send({ type: 'error', code, message: ERRORS[code] })
      if (client.failures >= MAX_FAILURES_PER_CONNECTION || isRefused(remote)) drop(ERRORS.tooManyFailures)
    }

    /** Output of one shell: batched, and the shell paused while the device cannot keep up */
    function outputOf(getShellId) {
      let buffer = ''
      let timer = null
      let poll = null
      const flush = () => {
        clearTimeout(timer)
        timer = null
        if (!buffer) return
        send({ type: 'data', shellId: getShellId(), data: buffer })
        buffer = ''
        if (!poll && socket.bufferedAmount > OUTPUT_PAUSE_BYTES) {
          shells.setPaused(getShellId(), client, true)
          poll = setInterval(() => {
            if (socket.bufferedAmount > OUTPUT_RESUME_BYTES) return
            clearInterval(poll)
            poll = null
            shells.setPaused(getShellId(), client, false)
          }, OUTPUT_POLL_MS)
        }
      }
      const stop = () => {
        clearTimeout(timer)
        clearInterval(poll)
        client.outputs.delete(stop)
      }
      client.outputs.add(stop)
      return {
        push(data) {
          buffer += data
          if (buffer.length >= OUTPUT_FLUSH_CHARS) flush()
          else if (!timer) timer = setTimeout(flush, OUTPUT_BATCH_MS)
        },
        flush,
        stop
      }
    }

    function openShell(message) {
      const requestId = String(message.requestId ?? '').slice(0, 40)
      // Output of this shell that arrives before the device knows its id (only the newest part is kept)
      let early = ''
      let opened = null
      const output = outputOf(() => opened)
      shells.open(String(message.sessionId ?? ''), {
        cols: message.cols,
        rows: message.rows,
        owner: client,
        onData: (data) => {
          if (opened) output.push(data)
          else early = (early + data).slice(-MAX_EARLY_OUTPUT_CHARS)
        },
        onClose: () => {
          output.flush()
          output.stop()
          if (opened) {
            clearTimeout(parkedShells.get(opened))
            parkedShells.delete(opened)
            send({ type: 'closed', shellId: opened })
          }
        }
      }).then(({ shellId, name }) => {
        opened = shellId
        parkedShells.set(shellId, null)
        log('open', { device: client.device.name, session: name })
        send({ type: 'opened', requestId, shellId, name })
        if (early) output.push(early)
        early = ''
        output.flush()
      }, (err) => {
        output.stop()
        send({ type: 'open-failed', requestId, message: err.message })
      })
    }

    function setShellVisible(shellId, visible) {
      if (!parkedShells.has(shellId) || typeof visible !== 'boolean') return
      const timer = parkedShells.get(shellId)
      if (visible) {
        clearTimeout(timer)
        parkedShells.set(shellId, null)
      } else if (!timer) {
        const expiry = setTimeout(() => shells.close(shellId, client), PARKED_SHELL_MS)
        expiry.unref?.()
        parkedShells.set(shellId, expiry)
      }
    }

    // ---- The PC's SSH tabs: following one's output, typing into it (never resizing it) ----
    function atTabLimit() {
      let attached = 0
      for (const connection of clients) {
        if (connection.device?.id === client.device.id) {
          attached += connection.tabs.size + (connection.browser?.count ?? 0)
        }
      }
      return attached >= MAX_TABS_PER_DEVICE
    }

    function attachTab(tabId) {
      if (!tabsOn()) return send({ type: 'tab-error', tabId, message: tabs ? TABS_OFF : TAB_ERRORS.missing })
      if (!client.tabs.has(tabId) && atTabLimit()) return send({ type: 'tab-error', tabId, message: TAB_ERRORS.limit })
      // Attaching again starts over: the device gets the kept output once more
      client.tabs.get(tabId)?.stop()
      let buffer = ''
      let timer = null
      let attached = null
      const flush = () => {
        clearTimeout(timer)
        timer = null
        if (!buffer) return
        send({ type: 'tab-data', tabId, data: buffer })
        buffer = ''
      }
      const stop = () => {
        clearTimeout(timer)
        timer = null
        attached?.detach()
        if (client.tabs.get(tabId)?.stop === stop) client.tabs.delete(tabId)
      }
      const follow = {
        onData(data) {
          // The tab cannot wait for a slow phone: the phone lets go of it instead
          if (socket.bufferedAmount > TAB_BACKLOG_BYTES) {
            stop()
            send({ type: 'tab-error', tabId, message: TAB_ERRORS.slow })
            return
          }
          buffer += data
          if (buffer.length >= OUTPUT_FLUSH_CHARS) flush()
          else if (!timer) timer = setTimeout(flush, OUTPUT_BATCH_MS)
        },
        onEnd(reason) {
          flush()
          stop()
          send({ type: 'tab-ended', tabId, reason })
        }
      }
      attached = tabs.attach(tabId, follow)
      if (!attached) return send({ type: 'tab-error', tabId, message: TAB_ERRORS.missing })
      client.tabs.set(tabId, { stop, name: attached.name, inputAllowed: attached.inputAllowed === true, loggedAt: 0 })
      log('tab-attach', { device: client.device.name, tab: attached.name })
      send({ type: 'tab-attached', tabId, cols: attached.cols, rows: attached.rows, snapshot: attached.snapshot, inputAllowed: attached.inputAllowed === true })
    }

    function writeTab(tabId, data) {
      const tab = client.tabs.get(tabId)
      if (!tabsOn()) return send({ type: 'tab-error', tabId, message: TABS_OFF })
      if (!tab) return send({ type: 'tab-error', tabId, message: TAB_ERRORS.notAttached })
      if (!tab.inputAllowed) return send({ type: 'tab-error', tabId, message: TAB_ERRORS.viewOnly })
      if (typeof data !== 'string' || !data) return undefined
      const name = tabs.write(tabId, data)
      if (name === null) {
        tab.stop()
        return send({ type: 'tab-error', tabId, message: TAB_ERRORS.missing })
      }
      if (now() - tab.loggedAt >= TAB_INPUT_LOG_MS) {
        tab.loggedAt = now()
        log('tab-input', { device: client.device.name, tab: name })
      }
      return undefined
    }

    // ---- The PC's agents (only while `휴대폰에서 에이전트 쓰기` is on) ----
    const shellIdOf = (message) => String(message.shellId ?? '').slice(0, 40)
    function sendAgents() {
      const list = agentsOn() ? agents.list() : []
      send({ type: 'agents', agents: list, ...(agentsOn() ? {} : { error: AGENTS_OFF }) })
    }
    /**
     * An agent action: answered with its result message, and (when `logged`) logged once it is
     * known with the device, the agent, whether it went through and `logDetail` (never any text)
     */
    function agentAction(type, shellId, extra, run, logged, logDetail = {}) {
      const agent = logged ? agents?.describe?.(shellId) ?? 'unknown' : null
      const finish = (result) => {
        const ok = result?.ok === true
        if (logged) log(logged, { device: client.device.name, agent, ...logDetail, ok })
        send({ type, shellId, ...extra, ok, ...(ok ? {} : { ...(result?.reason ? { reason: result.reason } : {}), error: result?.error ?? '처리하지 못했습니다.' }) })
      }
      if (!agentsOn()) return finish({ ok: false, error: AGENTS_OFF })
      Promise.resolve().then(run).then(finish, () => finish(null))
      return undefined
    }
    function handleAgents(message) {
      const shellId = shellIdOf(message)
      switch (message.type) {
        case 'agents-list':
          return sendAgents()
        case 'agents-watch':
          client.watchesAgents = message.on === true && agentsOn()
          if (client.watchesAgents) sendAgents()
          return undefined
        case 'chat-open':
          // Closed by the bridge when the shell's agent changes: told the way a refused open is
          return agentAction('chat-opened', shellId, {}, () => agents.open(client.viewer, shellId,
            (frame) => send({ type: 'chat-frame', ...frame, shellId }),
            (error) => send({ type: 'chat-opened', shellId, ok: false, error })))
        case 'chat-older':
          return agentAction('chat-older-result', shellId, {}, () => agents.older(client.viewer, shellId))
        case 'chat-close':
          agents?.close(client.viewer, shellId)
          return undefined
        case 'chat-send': {
          const requestId = String(message.requestId ?? '').slice(0, 40)
          const chars = typeof message.text === 'string' ? message.text.length : 0
          return agentAction('chat-send-result', shellId, { requestId }, () => agents.send(client.viewer, shellId, message.text), 'chat-send', { chars })
        }
        case 'chat-answer':
          return agentAction('chat-answer-result', shellId, {}, () => agents.answer(client.viewer, shellId, message.key, message.signature), 'chat-answer')
        // Claude's question screen: the questions are the PC's own, only the choices come from the phone
        case 'chat-questions':
          return agentAction('chat-questions-result', shellId, {}, () => agents.answerQuestions(client.viewer, shellId, message.itemId, message.answers), 'chat-questions')
        case 'chat-interrupt':
          return agentAction('chat-interrupt-result', shellId, {}, () => agents.interrupt(client.viewer, shellId), 'chat-interrupt')
        default:
          return undefined
      }
    }

    function handle(raw, isBinary) {
      if (isBinary) return drop()
      let message
      try {
        message = JSON.parse(raw.toString('utf-8'))
      } catch {
        return drop()
      }
      if (!message || typeof message !== 'object' || typeof message.type !== 'string') return drop()
      if (isLocked()) return drop(ERRORS.appLocked)

      // ---- Before signing in: register, or sign in ----
      if (!client.device) {
        if (message.type === 'pair') {
          const result = store.redeemPairing(message.code, message.name)
          if (result.error) return refuse('pair-failed', result.error)
          log('pair', { device: result.name })
          onChange()
          return send({ type: 'paired', token: result.token })
        }
        if (message.type === 'signin') {
          const result = store.signIn(message.token, message.code)
          if (result.error) return refuse('signin-failed', result.error)
          log('signin', { device: result.device.name })
          // Not asked to be remembered: drop any earlier ticket so the choice is honoured
          if (message.remember !== true) store.forgetDevice(result.device.id)
          if (!enter(result.device)) return
          // Send the ticket after admission and before showing the signed-in page, so the browser
          // can store it before the user reloads or closes that page.
          if (message.remember === true) {
            const trust = store.rememberDevice(result.device.id)
            if (trust) send({ type: 'trust', ticket: trust.ticket, expiresAt: trust.expiresAt })
          }
          return sendReady()
        }
        if (message.type === 'resume') {
          const result = store.resume(message.token, message.ticket)
          // The day simply passed (or no ticket): ask for a code, and do not count it as a failure
          if (result.error) return result.benign ? send({ type: 'error', code: 'trust-expired', message: ERRORS['trust-expired'] }) : refuse('signin-failed', result.error)
          log('resume', { device: result.device.name })
          if (enter(result.device)) return sendReady()
          return
        }
        return drop()
      }

      // ---- Signed in ----
      // The device may have been removed on the PC meanwhile
      if (!store.hasDevice(client.device.id)) return drop('이 기기는 PC 에서 등록이 해제되었습니다.')
      if (message.type === 'probe') return send({ type: 'probe' })
      if (message.type !== 'browser-frame') arm(IDLE_MS)
      switch (message.type) {
        case 'sessions':
          return send({ type: 'sessions', ...listSessions() })
        case 'approval-respond': {
          const id = String(message.id ?? '')
          const askedAt = client.askedAt.get(id)
          // Only a question this device was sent, and not in the first moment after it appeared
          if (!approvals || askedAt === undefined || typeof message.approved !== 'boolean') return send({ type: 'approval-result', id, ok: false, message: '이미 끝난 요청입니다.' })
          if (now() - askedAt < APPROVAL_ARM_MS) return send({ type: 'approval-result', id, ok: false, message: '요청을 확인한 뒤 다시 눌러 주세요.' })
          const ok = approvals.respond(id, message.approved, client.device.name) === true
          if (ok) log('approval', { device: client.device.name, approved: message.approved })
          return send({ type: 'approval-result', id, ok, ...(ok ? {} : { message: '이미 끝난 요청입니다.' }) })
        }
        case 'push-subscribe': {
          // The browser's subscription: where to send, and the keys only that browser can read with
          const subscription = pushInfo().available ? readSubscription(message.subscription) : null
          if (!subscription) return send({ type: 'push-result', ok: false, message: '알림을 켤 수 없습니다.' })
          // The page sends its subscription again every time it signs in: saved and logged only when it changed
          const kept = store.pushTargets().find((target) => target.deviceId === client.device.id)?.subscription
          const isSame = Boolean(kept) && kept.endpoint === subscription.endpoint && kept.p256dh === subscription.p256dh && kept.auth === subscription.auth
          if (!isSame) {
            store.setPush(client.device.id, subscription)
            log('push-on', { device: client.device.name })
            onChange()
          }
          return send({ type: 'push-result', ok: true })
        }
        case 'push-unsubscribe':
          store.setPush(client.device.id, null)
          log('push-off', { device: client.device.name })
          onChange()
          return send({ type: 'push-result', ok: true })
        case 'activity-list':
          // Not while the device is far behind: the list is large and it would only pile up
          if (!canSendActivity(client)) return undefined
          return send({ type: 'activity', items: activity ? activityForDevice(activity.list()) : [] })
        case 'activity-watch':
          client.watchesActivity = message.on === true
          return undefined
        case 'activity-stop': {
          const id = String(message.id ?? '')
          const ok = Boolean(activity) && activity.cancel(id, client.device.name) === true
          if (ok) log('activity-stop', { device: client.device.name })
          return send({ type: 'activity-stop-result', id, ok, ...(ok ? {} : { message: '중지할 수 없는 요청입니다.' }) })
        }
        case 'open':
          return openShell(message)
        case 'input':
          return shells.write(String(message.shellId), client, message.data)
        case 'resize':
          return shells.resize(String(message.shellId), client, message.cols, message.rows)
        case 'shell-visible':
          return setShellVisible(String(message.shellId), message.visible)
        case 'close':
          return shells.close(String(message.shellId), client)
        case 'tabs-list':
          return send(tabMessage())
        case 'tab-attach':
          return attachTab(String(message.tabId ?? '').slice(0, 80))
        case 'tab-input':
          return writeTab(String(message.tabId ?? '').slice(0, 80), message.data)
        case 'tab-detach':
          client.tabs.get(String(message.tabId ?? ''))?.stop()
          return undefined
        case 'browser-open':
        case 'browser-close':
        case 'browser-frame':
        case 'browser-pick':
        case 'browser-scroll':
        case 'browser-recipients':
        case 'browser-request':
          return void client.browser?.handle(message).catch(() => drop())
        case 'agents-list':
        case 'agents-watch':
        case 'chat-open':
        case 'chat-older':
        case 'chat-close':
        case 'chat-send':
        case 'chat-answer':
        case 'chat-questions':
        case 'chat-interrupt':
          return handleAgents(message)
        default:
          return undefined
      }
    }

    socket.on('message', (raw, isBinary) => {
      // A connection being closed (dropped, unregistered, switched off) is not answered any more
      if (socket.readyState !== socket.OPEN) return
      // Whatever a device sends must not reach the main process as an exception
      try {
        handle(raw, isBinary)
      } catch (err) {
        log('error', { message: String(err && err.message).slice(0, 200) })
        drop()
      }
    })
  }

  /**
   * Starts listening on the Tailscale address. With `tls` ({ cert, key } for `name`, the PC's
   * tailnet name) the page is served over HTTPS under that name; without it over HTTP under the
   * address. Rejects when the port cannot be opened.
   */
  function start(host, port, { name = host, tls = null } = {}) {
    if (server) return Promise.resolve({ host: address.host, port: address.port })
    if (starting) return starting
    starting = listen(host, port, name, tls).finally(() => { starting = null })
    return starting
  }

  function listen(host, port, name, tls) {
    return new Promise((resolve, reject) => {
      const scheme = tls ? 'https' : 'http'
      const handler = (req, res) => {
        try {
          serve(req, res)
        } catch {
          req.socket.destroy()
        }
      }
      const next = tls ? https.createServer({ cert: tls.cert, key: tls.key }, handler) : http.createServer(handler)
      const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES })
      next.on('upgrade', (req, socket, head) => {
        const remote = String(socket.remoteAddress ?? '')
        // Only Tailscale addresses, and only the page this server served under its own address: the
        // Origin and Host are compared with the address it listens on, never with each other (a page
        // of another site, or one reached through a name that was pointed here, must not open the socket)
        const isOwnPage = req.headers.origin === `${scheme}://${name}:${port}` && req.headers.host === `${name}:${port}`
        if (!isAllowedAddress(remote) || !isOwnPage || (req.url || '').split('?')[0] !== '/ws' || isLocked() || isRefused(remote)) {
          socket.destroy()
          return
        }
        wss.handleUpgrade(req, socket, head, (ws) => accept(ws, remote))
      })
      // Before anything is read, and before a TLS handshake: an address that is not Tailscale's gets nothing
      next.on('connection', (socket) => {
        if (!isAllowedAddress(socket.remoteAddress)) socket.destroy()
      })
      next.on('clientError', (err, socket) => socket.destroy())
      next.on('tlsClientError', (err, socket) => socket.destroy())
      next.once('error', reject)
      next.listen(port, host, () => {
        server = next
        sockets = wss
        address = { host, port, name, scheme }
        headers = headersFor(scheme, name, port)
        log('start', { port, scheme })
        resolve({ host, port })
      })
    })
  }

  /** Drops every device (the app locked, or remote access was switched off) */
  function disconnectAll(reason) {
    for (const client of [...clients]) client.drop(reason)
    shells.closeAll()
  }

  /** `reason` is what the connected devices are told */
  function stop(reason = '원격 접속이 꺼졌습니다.') {
    if (!server) return
    disconnectAll(reason)
    sockets.close()
    server.close()
    server = null
    sockets = null
    address = null
    log('stop')
  }

  return {
    start,
    stop,
    disconnectAll,
    /** Removes one device's connections (it was unregistered) */
    disconnectDevice: (deviceId) => {
      for (const client of [...clients]) {
        if (client.device?.id !== deviceId) continue
        // Its shells end now, not when the device gets round to answering the close
        shells.closeAll(client)
        client.drop('이 기기는 PC 에서 등록이 해제되었습니다.')
      }
    },
    /** An MCP question started on the PC: every signed-in device gets it */
    showApproval: (request) => {
      if (!request || typeof request.id !== 'string') return
      for (const client of signedIn()) {
        client.askedAt.set(request.id, now())
        sendTo(client, { type: 'approval', request: forDevice(request) })
      }
    },
    /** It ended, whoever answered: `by` is 'pc', 'device' or null (time ran out, cancelled) */
    closeApproval: (id, outcome, by = null) => {
      for (const client of signedIn()) {
        if (!client.askedAt.delete(id)) continue
        sendTo(client, { type: 'approval-closed', id, outcome, by })
      }
    },
    /** An MCP request appeared or changed: to devices that are looking at the activity */
    activityItem: (item) => {
      const watchers = signedIn().filter((c) => c.watchesActivity && canSendActivity(c))
      if (watchers.length === 0) return
      const message = { type: 'activity-item', item: trimOutput(item) }
      watchers.forEach((client) => sendTo(client, message))
    },
    /** Live output of a running request ({ id, parts }), to the same devices */
    activityOutput: (payload) => {
      if (!payload || !Array.isArray(payload.parts)) return
      const watchers = signedIn().filter((c) => c.watchesActivity && canSendActivity(c))
      if (watchers.length === 0) return
      const parts = trimOutput({ outputParts: payload.parts }).outputParts
      watchers.forEach((client) => sendTo(client, { type: 'activity-output', id: payload.id, parts }))
    },
    /**
     * The agents may have changed (a status, a prompt, a role): devices watching the list get it
     * when it differs from what they were last sent.
     */
    refreshAgents: () => {
      const watchers = signedIn().filter((c) => c.watchesAgents)
      if (watchers.length === 0 || !agentsOn()) {
        lastAgents = null
        return
      }
      const list = agents.list()
      const json = JSON.stringify(list)
      if (json === lastAgents) return
      lastAgents = json
      watchers.forEach((client) => sendTo(client, { type: 'agents', agents: list }))
    },
    /** `휴대폰에서 에이전트 쓰기` was switched off: every device's chats stop and it is told */
    stopAgents: () => {
      lastAgents = null
      for (const client of signedIn()) {
        agents?.closeViewer(client.viewer)
        client.watchesAgents = false
        sendTo(client, { type: 'agents', agents: [], error: AGENTS_OFF })
      }
    },
    /** `휴대폰에서 PC 탭 이어 보기` was switched off: every device lets go of its tabs and is told */
    stopTabs: () => {
      for (const client of signedIn()) {
        for (const tab of [...client.tabs.values()]) tab.stop()
        sendTo(client, tabMessage())
      }
    },
    tabsChanged: () => {
      for (const client of signedIn()) {
        if (!browserOn()) client.browser?.close('PC에서 브라우저 검토 공유를 껐습니다.')
        sendTo(client, tabMessage())
      }
    },
    sessionsChanged: () => {
      const devices = signedIn()
      if (!devices.length || isLocked()) return
      const message = { type: 'sessions', ...listSessions() }
      devices.forEach(client => sendTo(client, message))
    },
    /** Whether the settings changed what devices may use: they are sent `features` again */
    featuresChanged: () => {
      for (const client of signedIn()) sendTo(client, { type: 'features', features: features() })
    },
    themeChanged: () => {
      const theme = readTheme()
      for (const client of signedIn()) sendTo(client, { type: 'theme', theme })
    },
    get isRunning() { return server !== null },
    get address() { return address },
    connected: () => [...clients].filter((c) => c.device).map((c) => ({ id: c.device.id, name: c.device.name }))
  }
}

module.exports = { createAccessServer, trimOutput, activityForDevice, APPROVAL_ARM_MS, MAX_CLIENTS, MAX_WAITING_PER_ADDRESS, MAX_FAILURES_PER_CONNECTION, MAX_FAILURES_PER_ADDRESS, IDLE_MS, ERRORS }
