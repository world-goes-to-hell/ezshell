// Tailscale Funnel for the AI assistant API's public tunnel: `tailscale funnel` run in the foreground
// as a child of the app, publishing https://<pc>.<tailnet>.ts.net[:port] to 127.0.0.1:<port> where
// server.js listens. Foreground only (never --bg): the setting lives as long as the child, so it
// goes when the app quits, is locked or crashes (on Windows the child is in the app's job and dies
// with it; elsewhere the child's pid is kept and a leftover is ended on the next start).
// The user's own serve/funnel settings are never touched: a port already served by anyone is
// refused before starting (tailscaled refuses it too), and only this child is ever stopped (never
// `tailscale serve reset` or `off`, which would remove the user's). Measured on Tailscale 1.104.6.
// Design: docs/architecture/assistant-api.md
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.
const fs = require('fs')
const path = require('path')
const { execFile, spawn: spawnProcess } = require('child_process')
const tailscale = require('../remoteAccess/tailscaleCert.js')

/** The ports Funnel publishes on */
const FUNNEL_PORTS = [443, 8443, 10000]
const STATUS_TIMEOUT_MS = 10 * 1000
/** Until tailscaled shows the funnel as set */
const OPEN_TIMEOUT_MS = 20 * 1000
const CHECK_EVERY_MS = 500
const MAX_OUTPUT = 4096
const PERMISSION_URL = /https:\/\/login\.tailscale\.com\/f\/funnel[^\s"'<>]*/i
const TARGET = /^http:\/\/127\.0\.0\.1:\d{4,5}$/

class FunnelError extends Error {
  constructor(code, message, extra = {}) {
    super(message)
    this.code = code
    Object.assign(this, extra)
  }
}

/** The ports in Tailscale's serve settings, whoever set them: its own (background) and every foreground session's */
function servePorts(serveStatus) {
  const ports = new Set()
  const add = (tcp) => {
    for (const key of Object.keys(tcp ?? {})) {
      const port = Number(key)
      if (Number.isInteger(port)) ports.add(port)
    }
  }
  add(serveStatus?.TCP)
  for (const session of Object.values(serveStatus?.Foreground ?? {})) add(session?.TCP)
  return ports
}

/** Whether a foreground session publishes `hostPort` to the internet, handing it to `target` */
function isPublishing(serveStatus, hostPort, target) {
  return Object.values(serveStatus?.Foreground ?? {}).some((session) => {
    const proxy = session?.Web?.[hostPort]?.Handlers?.['/']?.Proxy
    const isPublic = session?.AllowFunnel?.[hostPort] === true || serveStatus?.AllowFunnel?.[hostPort] === true
    return proxy === target && isPublic
  })
}

/** What `tailscale status --json` tells about this PC */
function readStatus(status) {
  const self = status?.Self ?? {}
  const rawName = String(self.DNSName ?? '').replace(/\.$/, '').toLowerCase()
  const name = tailscale.TAILNET_NAME.test(rawName) ? rawName : null
  const caps = [...Object.keys(self.CapMap ?? {}), ...(Array.isArray(self.Capabilities) ? self.Capabilities : [])].map(String)
  const certDomains = Array.isArray(status?.CertDomains) ? status.CertDomains.map(domain => String(domain).toLowerCase()) : []
  return {
    running: status?.BackendState === 'Running',
    name,
    https: Boolean(name) && certDomains.includes(name),
    // Only a hint for the settings: whether it is allowed is what `tailscale funnel` answers
    funnel: caps.some(cap => cap === 'funnel' || cap.startsWith('https://tailscale.com/cap/funnel'))
  }
}

/** Why `tailscale funnel` stopped or waits, from what it printed */
function explain(output) {
  if (/Funnel is not enabled/i.test(output)) {
    return new FunnelError('NO_PERMISSION', '이 tailnet 에서 이 PC 의 Funnel 이 켜져 있지 않습니다. Tailscale 관리 화면에서 한 번 켜 주세요.', { url: PERMISSION_URL.exec(output)?.[0] ?? null })
  }
  if (/listener already exists/i.test(output)) return new FunnelError('PORT_IN_USE', '이 포트는 Tailscale 에서 이미 다른 설정이 쓰고 있습니다. 다른 공개 포트를 고르세요.')
  if (/HTTPS/i.test(output) && /(not enabled|disabled|enable)/i.test(output)) return new FunnelError('NO_HTTPS', 'tailnet 의 HTTPS 인증서가 꺼져 있습니다. Tailscale 관리 화면의 DNS 에서 켜 주세요.')
  if (/logged out|NeedsLogin|not running|is stopped/i.test(output)) return new FunnelError('NOT_RUNNING', 'Tailscale 이 꺼져 있거나 로그인되어 있지 않습니다.')
  return null
}

/** The image name of a running process, or null */
function processName(pid) {
  return new Promise((resolve) => {
    const done = (err, stdout) => resolve(err ? null : String(stdout).trim() || null)
    if (process.platform === 'win32') execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 5000 }, done)
    else execFile('ps', ['-p', String(pid), '-o', 'comm='], { timeout: 5000 }, done)
  })
}

/**
 * @param {object} options
 * @param {string} options.pidFile where the child's pid is kept while it runs
 * @param {(detail: { output: string, error: FunnelError | null }) => void} [options.onExit] the funnel stopped by itself after it was up
 */
function createFunnel({
  pidFile,
  onExit = () => {},
  run = tailscale.runTailscale,
  spawn = spawnProcess,
  programs = tailscale.tailscalePrograms,
  exists = fs.existsSync,
  nameOf = processName,
  fileSystem = fs,
  openTimeoutMs = OPEN_TIMEOUT_MS,
  checkEveryMs = CHECK_EVERY_MS
}) {
  let child = null
  let opening = null
  let publicHost = null

  const json = async args => JSON.parse(await run(args, { timeout: STATUS_TIMEOUT_MS }))

  /** Tailscale's state for the settings: whether it runs, the PC's name, HTTPS, Funnel, the ports taken */
  async function check() {
    try {
      const status = readStatus(await json(['status', '--json']))
      const taken = status.running ? [...servePorts(await json(['serve', 'status', '--json']))] : []
      return { available: true, ...status, taken }
    } catch (error) {
      return { available: false, running: false, name: null, https: false, funnel: false, taken: [], error: String(error?.message ?? error).slice(0, 300) }
    }
  }

  /** A child left by an app that did not get to stop it (not on Windows, where it dies with the app) */
  async function endLeftover() {
    let pid
    try {
      pid = Number(JSON.parse(fileSystem.readFileSync(pidFile, 'utf8')).pid)
    } catch {
      return
    }
    try {
      if (Number.isInteger(pid) && pid > 0 && /tailscale/i.test((await nameOf(pid)) ?? '')) process.kill(pid)
    } catch {
      // Gone already
    }
    try {
      fileSystem.unlinkSync(pidFile)
    } catch {
      // Not there
    }
  }

  function program() {
    const candidates = programs()
    return candidates.find(candidate => path.isAbsolute(candidate) && exists(candidate))
      ?? candidates.find(candidate => !path.isAbsolute(candidate))
      ?? null
  }

  async function openNow({ port, target }) {
    if (!FUNNEL_PORTS.includes(port)) throw new FunnelError('BAD_PORT', `공개 포트는 ${FUNNEL_PORTS.join(', ')} 중 하나여야 합니다.`)
    if (!TARGET.test(target)) throw new FunnelError('BAD_TARGET', 'Funnel 은 127.0.0.1 로만 넘깁니다.')
    await endLeftover()
    const status = await check()
    if (!status.available) throw new FunnelError('NO_CLI', `Tailscale 프로그램을 실행하지 못했습니다. ${status.error ?? ''}`.trim())
    if (!status.running || !status.name) throw new FunnelError('NOT_RUNNING', 'Tailscale 이 꺼져 있거나 로그인되어 있지 않습니다.')
    if (!status.https) throw new FunnelError('NO_HTTPS', 'tailnet 의 HTTPS 인증서가 꺼져 있습니다. Tailscale 관리 화면의 DNS 에서 켜 주세요.')
    // Someone's (the user's own serve, another program's) is left alone
    if (status.taken.includes(port)) throw new FunnelError('PORT_IN_USE', `${port}번 공개 포트는 Tailscale 에서 이미 다른 설정이 쓰고 있습니다. 다른 공개 포트를 고르세요.`)
    const file = program()
    if (!file) throw new FunnelError('NO_CLI', 'Tailscale 프로그램을 찾지 못했습니다.')

    const hostPort = `${status.name}:${port}`
    const started = spawn(file, ['funnel', `--https=${port}`, target], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    child = started
    let output = ''
    let isUp = false
    let stopping = false
    const collect = (chunk) => {
      output = (output + String(chunk)).slice(-MAX_OUTPUT)
    }
    started.stdout?.on('data', collect)
    started.stderr?.on('data', collect)

    return new Promise((resolve, reject) => {
      let timer = null
      const fail = (error) => {
        if (stopping) return
        stopping = true
        clearInterval(timer)
        started.kill()
        if (child === started) child = null
        reject(error)
      }
      started.once('error', error => fail(new FunnelError('NO_CLI', `Tailscale 프로그램을 실행하지 못했습니다: ${error.message}`)))
      started.once('exit', () => {
        clearInterval(timer)
        if (child === started) child = null
        if (!isUp && started.closedOnPurpose) return fail(new FunnelError('CLOSED', '켜는 중에 껐습니다.'))
        if (!isUp) return fail(explain(output) ?? new FunnelError('FAILED', `Funnel 을 켜지 못했습니다. ${output.trim().slice(-300)}`.trim()))
        publicHost = null
        try {
          fileSystem.unlinkSync(pidFile)
        } catch {
          // Not there
        }
        // Stopped by close() is not news
        if (!started.closedOnPurpose) onExit({ output, error: explain(output) })
      })
      const deadline = Date.now() + openTimeoutMs
      timer = setInterval(async () => {
        if (isUp || stopping) return
        // It waits (rather than ends) when Funnel is not allowed: what it printed says so
        const reason = explain(output)
        if (reason) return fail(reason)
        let serveStatus = null
        try {
          serveStatus = await json(['serve', 'status', '--json'])
        } catch {
          // Asked again on the next round
        }
        if (isUp || stopping) return
        if (serveStatus && isPublishing(serveStatus, hostPort, target)) {
          isUp = true
          clearInterval(timer)
          publicHost = port === 443 ? status.name : hostPort
          try {
            fileSystem.writeFileSync(pidFile, JSON.stringify({ pid: started.pid }), { mode: 0o600 })
          } catch {
            // Only needed to end a leftover after a crash
          }
          resolve({ publicHost })
        } else if (Date.now() >= deadline) {
          fail(new FunnelError('TIMEOUT', `Funnel 이 켜지지 않았습니다. ${output.trim().slice(-300)}`.trim()))
        }
      }, checkEveryMs)
    })
  }

  /** Publishes 127.0.0.1:<target port> on the Funnel `port`; resolves with the public Host name */
  function open(options) {
    if (child && publicHost) return Promise.resolve({ publicHost })
    if (!opening) opening = openNow(options).finally(() => { opening = null })
    return opening
  }

  /** Ends this app's funnel (only its own child: the user's serve settings stay) */
  function close() {
    const running = child
    child = null
    publicHost = null
    if (running) {
      running.closedOnPurpose = true
      running.kill()
    }
    try {
      fileSystem.unlinkSync(pidFile)
    } catch {
      // Not there
    }
  }

  return { check, open, close, isOpen: () => Boolean(child && publicHost), publicHost: () => publicHost }
}

module.exports = { createFunnel, servePorts, isPublishing, readStatus, explain, FunnelError, FUNNEL_PORTS }
