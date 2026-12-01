// Turning the disk index service on and off (docs/plan/2026-12-01-disk-index-service.md). The installer
// stays unelevated, so the "turn on" button runs `ezshell-indexer.exe install --user <SID>` once through a
// UAC prompt; the indexer copies itself to Program Files and registers that copy. Loaded by main.js at
// runtime (copied to out/main/src): CommonJS, no Electron.

const fs = require('fs')
const path = require('path')
const childProcess = require('child_process')
const { bridgeExitState } = require('./client.js')

const ERROR_CANCELLED = 1223
// The SIDs the indexer accepts (privacy.rs valid_user_sid): a local, domain or Entra account
const USER_SID = /^S-1-(?:5-21|12-1)(?:-\d{1,10}){2,14}$/
const SAFE_ARGUMENTS = /^(?:install --user S-1-(?:5-21|12-1)(?:-\d{1,10}){2,14}|uninstall)$/

/** The SID in `whoami /user /fo csv /nh` output, or null when it is not a person's account */
function parseWhoamiSid(output) {
  const match = /"([^"]*)"\s*$/m.exec(String(output).trim())
  return match && USER_SID.test(match[1]) ? match[1] : null
}

// PowerShell takes the typographic single quotes as quotes too: each is doubled like the plain one
const powershellQuote = value => `'${String(value).replace(/['‘’‚‛]/g, quote => quote + quote)}'`

/**
 * A tool in System32 by its full path: a bare name is looked up in the current folder and PATH first, where a
 * program of the same user could put its own whoami.exe and choose the SID the elevated install gets
 */
function systemTool(relative, env = process.env) {
  const root = /^[A-Za-z]:\\(?:Windows|WIN|WINNT)$/i.test(env.SystemRoot ?? '') ? env.SystemRoot : 'C:\\Windows'
  return path.win32.join(root, 'System32', relative)
}

/**
 * A PowerShell script that runs the indexer elevated and exits with its exit code (1223 when the UAC
 * prompt is declined). The arguments go as one quoted string: Start-Process joins an array without
 * quoting, which splits a path with spaces.
 */
function elevatedScript(exe, args) {
  if (!SAFE_ARGUMENTS.test(args)) throw new Error('unexpected indexer arguments')
  return [
    '$ErrorActionPreference = "Stop"',
    'try {',
    `  $p = Start-Process -FilePath ${powershellQuote(exe)} -ArgumentList ${powershellQuote(args)} -Verb RunAs -Wait -PassThru -WindowStyle Hidden`,
    '  exit $p.ExitCode',
    // Declining the prompt throws a Win32Exception with ERROR_CANCELLED; anything else (a missing file) is not a cancel
    `} catch { if ($_.Exception.NativeErrorCode -eq ${ERROR_CANCELLED}) { exit ${ERROR_CANCELLED} } else { exit 2 } }`
  ].join('\n')
}

/** The bundled indexer: next to app.asar when packaged, the cargo build output in development */
function indexerPath({ packaged, resourcesPath, appPath }) {
  return packaged
    ? path.win32.join(resourcesPath, 'ezshell-indexer.exe')
    : path.join(appPath, 'native', 'indexer', 'target', 'release', 'ezshell-indexer.exe')
}

function run(file, args, options = {}) {
  return new Promise(resolve => {
    childProcess.execFile(file, args, { windowsHide: true, timeout: 15000, ...options }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, stdout: String(stdout), stderr: String(stderr) })
    })
  })
}

function createDiskIndexSetup({ exePath, execFile = run }) {
  let version = null

  async function userSid() {
    const result = await execFile(systemTool('whoami.exe'), ['/user', '/fo', 'csv', '/nh'])
    const sid = result.code === 0 ? parseWhoamiSid(result.stdout) : null
    if (!sid) throw new Error('이 계정의 SID 를 읽지 못했습니다.')
    return sid
  }

  async function elevated(args) {
    const script = elevatedScript(exePath, args)
    // No timeout: the UAC prompt waits for the user
    const result = await execFile(systemTool(String.raw`WindowsPowerShell\v1.0\powershell.exe`), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { timeout: 0 })
    if (result.code === 0) return { success: true }
    if (result.code === ERROR_CANCELLED) return { success: false, cancelled: true, error: '관리자 권한 요청이 취소되었습니다.' }
    return { success: false, error: `색인기 설정에 실패했습니다 (코드 ${result.code}).` }
  }

  return {
    exists: () => fs.existsSync(exePath),
    async enable() {
      try {
        return await elevated(`install --user ${await userSid()}`)
      } catch (error) {
        return { success: false, error: error.message }
      }
    },
    disable: () => elevated('uninstall'),
    /** The bundled indexer's version, read once */
    async bundledVersion() {
      if (version) return version
      const result = await execFile(exePath, ['version'])
      if (result.code === 0 && /^\d+\.\d+\.\d+$/.test(result.stdout.trim())) version = result.stdout.trim()
      return version
    }
  }
}

module.exports = { createDiskIndexSetup, parseWhoamiSid, elevatedScript, indexerPath, systemTool, bridgeExitState, USER_SID }
