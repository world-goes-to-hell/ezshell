// Main-process side of the AI assistant API: its settings IPC, and the server that runs only while
// the API is switched on and the app is unlocked: on this PC's Tailscale address, or (mode `ngrok`)
// on 127.0.0.1 behind the user's own ngrok tunnel. Design: docs/architecture/assistant-api.md
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createAssistantApiConfig } = require('./config.js')
const { createAssistantApiServer } = require('./server.js')
const { createNgrokTunnel, AUTHTOKEN_PATTERN, SIGNUP_URL, AUTHTOKEN_URL, VC_REDIST_URL } = require('./ngrokTunnel.js')
const { findTailnetAddress } = require('../remoteAccess/tailnet.js')

const NOT_ALLOWED = { success: false, error: '본창에서만 바꿀 수 있습니다.' }
const APP_LOCKED = { success: false, error: '앱 잠금을 해제하세요.' }
const CANNOT_SEAL = { success: false, error: '이 PC 에서 운영체제 암호화(safeStorage)를 쓸 수 없어 ngrok authtoken 을 저장하지 않습니다.' }
/** Pages the settings may open, by name: the renderer never hands main a URL */
const PAGES = { 'ngrok-signup': SIGNUP_URL, 'ngrok-authtoken': AUTHTOKEN_URL, 'vc-redist': VC_REDIST_URL }
/** After the tunnel could not reach ngrok (no network yet, after sleep), tried again this much later */
const TUNNEL_RETRY_MS = 30_000
const MAX_LOG_BYTES = 1024 * 1024
const LOG_TRIM_EVERY = 200

/**
 * @param {object} deps
 * @param {{ isAvailable(): boolean, seal(text: string): string | null, unseal(sealed: string): string | null } | null} [deps.sealer] Electron safeStorage, for the ngrok authtoken
 * @param {(url: string) => unknown} [deps.openExternal]
 * @param {object} [deps.tunnel] ngrokTunnel.js (replaced in tests)
 */
function registerAssistantApi({ ipcMain, userDataPath, isLocked, messages, fromMainWindow, networkInterfaces = os.networkInterfaces, sealer = null, openExternal = () => {}, appVersion = '0.0.0', tunnel = null, retryMs = TUNNEL_RETRY_MS }) {
  const config = createAssistantApiConfig({ filePath: path.join(userDataPath, 'assistant-api.json') })
  const logPath = path.join(userDataPath, 'assistant-api.log')

  function trimLog() {
    try {
      if (fs.statSync(logPath).size <= MAX_LOG_BYTES) return
      const lines = fs.readFileSync(logPath, 'utf8').split('\n')
      fs.writeFileSync(logPath, lines.slice(Math.floor(lines.length / 2)).join('\n'), { mode: 0o600 })
    } catch {
      // No log yet
    }
  }
  trimLog()
  let linesSinceTrim = 0
  /** Time, what was done, from which address and to which agent: never the message text */
  function log(event, detail = {}) {
    fs.appendFile(logPath, `${new Date().toISOString()}\t${event}\t${JSON.stringify(detail)}\n`, { mode: 0o600 }, () => {})
    linesSinceTrim += 1
    if (linesSinceTrim >= LOG_TRIM_EVERY) {
      linesSinceTrim = 0
      trimLog()
    }
  }

  const server = createAssistantApiServer({ config, messages, isLocked, isEnabled: () => config.get().enabled, log })
  let lastTunnelState = 'off'
  const ngrok = tunnel ?? createNgrokTunnel({
    appVersion,
    onChange: () => {
      const { state } = ngrok.status()
      // Connected again after sleep or a network change, or lost: when, never what passed
      if (state !== lastTunnelState && state !== 'connecting') log(`tunnel-${state}`)
      lastTunnelState = state
      // The tunnel ended on its own (not a reconnect, which it does itself): the local end closes too
      const { error } = ngrok.status()
      if (state === 'off' && error && publicUrl) {
        server.stop()
        publicUrl = null
        lastError = error
      }
    }
  })
  // The main window's own page only (not a frame inside it), as for the app's other main-window settings
  const fromMainFrame = event => fromMainWindow(event) && event.senderFrame === event.sender.mainFrame
  let host = null
  /** The tunnel's public address while it is open (mode `ngrok`) */
  let publicUrl = null
  let lastError = null
  let starting = null
  /** A start that stop() overtook: it will end without opening anything, so the next start does not wait on it alone */
  let staleStart = null
  let retryTimer = null

  const wantsTunnel = () => config.get().enabled && config.get().mode === 'ngrok' && !isLocked()

  function clearRetry() {
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = null
  }

  async function startTunnel() {
    const { ngrokConsentAt, ngrokAuthtokenSealed } = config.get()
    if (!ngrokConsentAt) {
      lastError = 'ngrok 사용에 동의해야 켤 수 있습니다.'
      return
    }
    if (!ngrokAuthtokenSealed) {
      lastError = 'ngrok authtoken 을 넣어 주세요.'
      return
    }
    let authtoken = null
    try {
      authtoken = sealer?.unseal(ngrokAuthtokenSealed) ?? null
    } catch {
      authtoken = null
    }
    if (!authtoken) {
      lastError = '저장한 ngrok authtoken 을 열지 못했습니다. 다시 넣어 주세요.'
      return
    }
    try {
      const opened = await ngrok.open({ authtoken })
      if (!wantsTunnel()) return void await ngrok.close()
      // A free port on 127.0.0.1 that only the tunnel is sent to: nothing listens anywhere else
      const localPort = await server.start({ host: '127.0.0.1', port: 0, publicHost: opened.host })
      if (!localPort || !wantsTunnel()) {
        server.stop()
        return void await ngrok.close()
      }
      await ngrok.forward(`127.0.0.1:${localPort}`)
      if (!wantsTunnel()) {
        server.stop()
        return void await ngrok.close()
      }
      publicUrl = opened.url
      log('started', { mode: 'ngrok' })
    } catch (error) {
      server.stop()
      await ngrok.close()
      publicUrl = null
      // Closed on purpose while it was opening: not a failure
      if (error?.code === 'CLOSED') return
      lastError = error?.code ? error.message : `시작하지 못했습니다: ${error?.message}`
      log('tunnel-failed', { code: error?.code ?? 'FAILED' })
      // No network yet (just woke, just started): tried again on its own
      if (error?.code === 'NETWORK' && retryMs > 0) {
        clearRetry()
        retryTimer = setTimeout(() => {
          retryTimer = null
          if (wantsTunnel() && !server.isRunning()) void start()
        }, retryMs)
        retryTimer.unref?.()
      }
    }
  }

  async function startNow() {
    lastError = null
    const { enabled, port, tokenHash, mode } = config.get()
    if (!enabled || !tokenHash || isLocked() || server.isRunning()) return
    if (mode === 'ngrok') return startTunnel()
    host = findTailnetAddress(networkInterfaces())
    if (!host) {
      lastError = 'Tailscale 주소를 찾지 못했습니다. Tailscale 을 켠 뒤 다시 시도하세요.'
      return
    }
    try {
      await server.start({ host, port })
      // Switched off or locked while it was starting: it does not stay open
      if (!config.get().enabled || isLocked()) {
        server.stop()
        host = null
        return
      }
      log('started', { port })
    } catch (error) {
      host = null
      lastError = error?.code === 'EADDRINUSE' ? `${port}번 포트를 다른 프로그램이 쓰고 있습니다.` : `시작하지 못했습니다: ${error?.message}`
    }
  }

  function start() {
    if (starting && starting === staleStart) return starting.then(() => start())
    if (!starting) starting = startNow().finally(() => { starting = null })
    return starting
  }

  /** Resolves once the tunnel has let go of its address (callers that only close need not wait) */
  function stop({ revoked = false } = {}) {
    const wasRunning = server.isRunning()
    clearRetry()
    // Also a start still in progress (server.js closes it when it gets there, the tunnel throws it away)
    if (starting) staleStart = starting
    server.stop({ revoked })
    const closing = ngrok.close().catch(() => {})
    host = null
    publicUrl = null
    if (wasRunning) log('stopped')
    return closing
  }

  /** Stopped and started again on the current settings, after any start already under way */
  async function restart(options) {
    if (starting) await starting
    // The same ngrok address is asked for again: the old endpoint must be gone first
    await stop(options)
    await start()
  }

  function ngrokStatus() {
    const { mode, ngrokConsentAt, ngrokAuthtokenSealed } = config.get()
    const tunnelState = ngrok.status()
    // Loading the SDK (a native module) only once it is the chosen way
    const available = mode === 'ngrok' ? ngrok.availability() : { ok: true }
    return {
      consentAt: ngrokConsentAt,
      hasAuthtoken: Boolean(ngrokAuthtokenSealed),
      canSeal: Boolean(sealer?.isAvailable()),
      state: tunnelState.state,
      tunnelError: tunnelState.error,
      available: available.ok,
      availabilityError: available.ok ? null : available.error,
      needsRuntime: available.code === 'NO_RUNTIME'
    }
  }

  function status() {
    const { enabled, port, tokenHash, tokenCreatedAt, mode } = config.get()
    const running = server.isRunning()
    const url = !running ? null : mode === 'ngrok' ? publicUrl : host ? `http://${host}:${port}` : null
    return {
      success: true,
      enabled,
      mode,
      port,
      isRunning: running,
      hasTailscale: Boolean(findTailnetAddress(networkInterfaces())),
      url,
      openApiUrl: url ? `${url}/openapi.json` : null,
      hasToken: Boolean(tokenHash),
      tokenCreatedAt,
      ngrok: ngrokStatus(),
      error: lastError
    }
  }

  ipcMain.handle('assistant-api-status', async (event) => {
    if (!fromMainFrame(event)) return NOT_ALLOWED
    if (isLocked()) return APP_LOCKED
    // Tailscale may have come up after the app did. The tunnel is not retried here: a wrong authtoken
    // would be sent to ngrok again on every look at the settings (it retries a lost network itself).
    if (config.get().enabled && config.get().mode === 'tailnet' && !server.isRunning()) await start()
    return status()
  })

  ipcMain.handle('assistant-api-set-mode', async (event, mode, agreed) => {
    if (!fromMainFrame(event)) return NOT_ALLOWED
    if (isLocked()) return APP_LOCKED
    if (mode !== 'tailnet' && mode !== 'ngrok') return { success: false, error: '연결 방식이 올바르지 않습니다.' }
    if (mode === 'ngrok' && !config.get().ngrokConsentAt) {
      if (agreed !== true) return { success: false, error: 'ngrok 사용에 동의해야 고를 수 있습니다.' }
      config.agreeToNgrok()
      log('ngrok-agreed')
    }
    if (config.get().mode !== mode) {
      config.setMode(mode)
      log('mode', { mode })
      await restart()
    }
    return status()
  })

  ipcMain.handle('assistant-api-set-ngrok-authtoken', async (event, authtoken) => {
    if (!fromMainFrame(event)) return NOT_ALLOWED
    if (isLocked()) return APP_LOCKED
    if (authtoken === null) {
      config.setNgrokAuthtokenSealed(null)
      log('ngrok-authtoken-removed')
      if (config.get().mode === 'ngrok') stop()
      return status()
    }
    const value = typeof authtoken === 'string' ? authtoken.trim() : ''
    if (!AUTHTOKEN_PATTERN.test(value)) return { success: false, error: 'ngrok authtoken 형식이 아닙니다. ngrok 사이트의 Your Authtoken 에서 복사해 넣으세요.' }
    if (!sealer?.isAvailable()) return CANNOT_SEAL
    let sealed = null
    try {
      sealed = sealer.seal(value)
    } catch {
      sealed = null
    }
    if (!sealed) return CANNOT_SEAL
    config.setNgrokAuthtokenSealed(sealed)
    log('ngrok-authtoken-saved')
    if (config.get().mode === 'ngrok') await restart()
    return status()
  })

  ipcMain.handle('assistant-api-open-page', async (event, page) => {
    if (!fromMainFrame(event)) return NOT_ALLOWED
    if (isLocked()) return APP_LOCKED
    const url = Object.prototype.hasOwnProperty.call(PAGES, page) ? PAGES[page] : null
    if (!url) return { success: false, error: '열 수 없는 페이지입니다.' }
    await Promise.resolve(openExternal(url)).catch(() => {})
    return { success: true }
  })

  ipcMain.handle('assistant-api-set-enabled', async (event, isEnabled) => {
    if (!fromMainFrame(event)) return NOT_ALLOWED
    if (isLocked()) return APP_LOCKED
    config.setEnabled(isEnabled === true)
    log(isEnabled === true ? 'enabled' : 'disabled')
    // The first time on: a token to give the assistant, shown this once
    const token = config.get().enabled && !config.get().tokenHash ? config.newToken() : null
    if (config.get().enabled) await start()
    else stop()
    return token ? { ...status(), token } : status()
  })

  ipcMain.handle('assistant-api-set-port', async (event, port) => {
    if (!fromMainFrame(event)) return NOT_ALLOWED
    if (isLocked()) return APP_LOCKED
    try {
      config.setPort(port)
    } catch (error) {
      return { success: false, error: error.message }
    }
    await restart()
    return status()
  })

  ipcMain.handle('assistant-api-new-token', async (event) => {
    if (!fromMainFrame(event)) return NOT_ALLOWED
    if (isLocked()) return APP_LOCKED
    const token = config.newToken()
    log('token-renewed')
    // The API token is independent of ngrok. Reopening the same endpoint can race its release.
    server.revokeToken()
    if (!server.isRunning()) await start()
    return { ...status(), token }
  })

  return { start, stop }
}

module.exports = { registerAssistantApi }
