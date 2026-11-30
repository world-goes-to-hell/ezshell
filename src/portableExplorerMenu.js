// The Explorer right-click item for the portable build (2026-11-30 user request). The installer writes
// "ezShell로 열기" (`ezShell.Open`) for the installed app (scripts/windows-explorer.nsh); a portable copy has no
// installer, so on request it writes the same verb for this user under its own name, with the same
// `--open-explorer-file` argument main.js already opens. No administrator rights: HKCU only.
const fs = require('node:fs')
const path = require('node:path')
const { execFile } = require('node:child_process')

const VERB = 'ezShell.Portable.Open'
const LABEL = 'ezShell로 열기 (포터블)'
// The files-only class, like the installer's: logs with custom or missing extensions open too
const DEFAULT_KEY = `HKCU\\Software\\Classes\\*\\shell\\${VERB}`
const TEST_KEY = /^HKCU\\Software\\[^\\*]+(\\[^\\*]+)*$/

/**
 * The portable .exe the user started: electron-builder's launcher unpacks the app to a temporary folder (that is
 * process.execPath) and names its own file in PORTABLE_EXECUTABLE_FILE. Only a local absolute .exe that exists.
 */
function portableExecutable(env = process.env, exists = file => fs.existsSync(file)) {
  const file = env.PORTABLE_EXECUTABLE_FILE
  if (typeof file !== 'string' || !path.win32.isAbsolute(file) || file.startsWith('\\\\') || !/\.exe$/i.test(file)) return null
  return exists(file) ? file : null
}

const commandOf = exe => `"${exe}" --open-explorer-file="%1"`

function defaultRun(args) {
  return new Promise(resolve => {
    execFile('reg.exe', args, { windowsHide: true, timeout: 5000 }, error => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0 }))
  })
}

function createPortableExplorerMenu({ platform = process.platform, env = process.env, exists, run = defaultRun, stateFile } = {}) {
  const testKey = env.EZSHELL_TEST_EXPLORER_KEY
  if (testKey !== undefined && !TEST_KEY.test(testKey)) throw new Error('The test key must be under HKCU\\Software')
  const key = testKey ?? DEFAULT_KEY
  const executable = () => (platform === 'win32' ? portableExecutable(env, exists) : null)

  // The file the verb was written for: reg.exe prints in the console's code page, so its value is not read back
  const saved = () => {
    try { return JSON.parse(fs.readFileSync(stateFile, 'utf8'))?.executable ?? null } catch { return null }
  }
  const save = value => {
    if (!stateFile) return
    try {
      if (value) fs.writeFileSync(stateFile, JSON.stringify({ executable: value }))
      else fs.rmSync(stateFile, { force: true })
    } catch { /* the menu itself is what matters */ }
  }

  async function status() {
    const exe = executable()
    if (!exe) return { portable: false, registered: false, current: false }
    const registered = (await run(['query', `${key}\\command`, '/ve'])).code === 0
    return { portable: true, registered, current: registered && saved() === exe }
  }

  async function register() {
    const exe = executable()
    if (!exe) throw new Error('포터블로 실행할 때만 등록할 수 있습니다.')
    for (const args of [
      ['add', key, '/v', 'MUIVerb', '/t', 'REG_SZ', '/d', LABEL, '/f'],
      ['add', key, '/v', 'Icon', '/t', 'REG_SZ', '/d', `${exe},0`, '/f'],
      ['add', `${key}\\command`, '/ve', '/t', 'REG_SZ', '/d', commandOf(exe), '/f']
    ]) {
      if ((await run(args)).code !== 0) throw new Error('탐색기 메뉴를 등록하지 못했습니다.')
    }
    save(exe)
    return status()
  }

  async function unregister() {
    if (!executable()) throw new Error('포터블로 실행할 때만 해제할 수 있습니다.')
    // Exit code 1 when it was already gone: the result is the same
    await run(['delete', key, '/f'])
    save(null)
    return status()
  }

  /** At start: a registered verb follows the portable file when it was moved; nothing is added by itself */
  async function refresh() {
    const current = await status()
    if (!current.portable || !current.registered || current.current) return false
    await register()
    return true
  }

  return { status, register, unregister, refresh }
}

module.exports = { createPortableExplorerMenu, portableExecutable, VERB }
