// Main-process side of the AI assistant API: its settings IPC, and the server that runs only while
// the API is switched on and the app is unlocked. Design: docs/architecture/assistant-api.md
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createAssistantApiConfig } = require('./config.js')
const { createAssistantApiServer } = require('./server.js')
const { findTailnetAddress } = require('../remoteAccess/tailnet.js')

const NOT_ALLOWED = { success: false, error: '본창에서만 바꿀 수 있습니다.' }
const APP_LOCKED = { success: false, error: '앱 잠금을 해제하세요.' }
const MAX_LOG_BYTES = 1024 * 1024
const LOG_TRIM_EVERY = 200

function registerAssistantApi({ ipcMain, userDataPath, isLocked, messages, fromMainWindow, networkInterfaces = os.networkInterfaces }) {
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
  // The main window's own page only (not a frame inside it), as for the app's other main-window settings
  const fromMainFrame = event => fromMainWindow(event) && event.senderFrame === event.sender.mainFrame
  let host = null
  let lastError = null
  let starting = null

  async function startNow() {
    lastError = null
    const { enabled, port, tokenHash } = config.get()
    if (!enabled || !tokenHash || isLocked() || server.isRunning()) return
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
    if (!starting) starting = startNow().finally(() => { starting = null })
    return starting
  }

  function stop({ revoked = false } = {}) {
    const wasRunning = server.isRunning()
    // Also a start still in progress (server.js closes it when it gets there)
    server.stop({ revoked })
    host = null
    if (wasRunning) log('stopped')
  }

  /** Stopped and started again on the current settings, after any start already under way */
  async function restart(options) {
    if (starting) await starting
    stop(options)
    await start()
  }

  function status() {
    const { enabled, port, tokenHash, tokenCreatedAt } = config.get()
    const running = server.isRunning()
    return {
      success: true,
      enabled,
      port,
      isRunning: running,
      hasTailscale: Boolean(findTailnetAddress(networkInterfaces())),
      url: running && host ? `http://${host}:${port}` : null,
      hasToken: Boolean(tokenHash),
      tokenCreatedAt,
      error: lastError
    }
  }

  ipcMain.handle('assistant-api-status', async (event) => {
    if (!fromMainFrame(event)) return NOT_ALLOWED
    if (isLocked()) return APP_LOCKED
    // Tailscale may have come up after the app did
    if (config.get().enabled && !server.isRunning()) await start()
    return status()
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
    // A waiting assistant holding the old token is refused and cut off with the rest
    await restart({ revoked: true })
    return { ...status(), token }
  })

  return { start, stop }
}

module.exports = { registerAssistantApi }
