// IPC of the container panel. Asked by the user only (a panel or log window they opened); the app
// never starts these on its own. The window sends a tab's session id and options, never command text.

const { listCommand, readList } = require('./parse.js')
const { runCommand } = require('./exec.js')

/**
 * @param {object} deps
 * @param {import('electron').IpcMain} deps.ipcMain
 * @param {(sessionId: string) => object | null} deps.connectionOf  the tab's ssh2 client, if connected
 * @param {(event: object) => boolean} deps.fromMainWindow
 * @param {() => boolean} deps.isLocked
 */
function registerContainerIpc({ ipcMain, connectionOf, fromMainWindow, isLocked }) {
  // sessionId -> names in the last list shown for that tab (a log may be asked for these only)
  const sessions = new Map()
  const forget = id => {
    const state = sessions.get(id)
    if (!state) return
    state.sudo = undefined
    state.conn.removeListener('close', state.onClose)
    sessions.delete(id)
  }
  const current = id => {
    const state = sessions.get(id)
    return state && state.conn === connectionOf(id) && !isLocked() ? state : null
  }
  // One list request per tab at a time
  const listing = new Set()

  ipcMain.handle('container-list', async (event, payload) => {
    if (!fromMainWindow(event)) return { kind: 'error', message: '본창에서만 볼 수 있습니다.' }
    if (isLocked()) return { kind: 'error', message: '앱 잠금을 해제하세요.' }
    const sessionId = payload && typeof payload.sessionId === 'string' ? payload.sessionId : ''
    const conn = sessionId ? connectionOf(sessionId) : null
    if (!conn) return { kind: 'error', message: '연결된 탭에서만 볼 수 있습니다.' }
    if (listing.has(sessionId)) return { kind: 'busy' }
    let state = current(sessionId)
    if (!state) {
      forget(sessionId)
      state = { conn, onClose: () => forget(sessionId) }
      sessions.set(sessionId, state)
      conn.once('close', state.onClose)
    }
    let sudo = state.sudo
    if (payload.sudo === false) {
      state.sudo = sudo = undefined
      state.names = undefined
    } else if (payload.sudo === true) {
      const password = payload.password ?? ''
      if (typeof password !== 'string' || /[\r\n\0]/.test(password) || password.length > 1024) {
        return { kind: 'no-permission', message: 'sudo 비밀번호를 확인하세요.' }
      }
      sudo = { password }
    }
    listing.add(sessionId)
    try {
      const ran = await runCommand(conn, listCommand({ all: payload.all === true, sudo }), { password: sudo?.password, maxBytes: 512 * 1024, timeoutMs: 8000 })
      if (current(sessionId) !== state) return { kind: 'error', message: '연결 상태가 변경되었습니다.' }
      const result = ran.ok ? readList(ran) : { kind: 'error', message: ran.error }
      if (result.kind === 'list') {
        state.names = new Set(result.containers.map(container => container.name))
        state.sudo = sudo
        if (sudo) result.sudo = true
      } else if (sudo) {
        state.sudo = undefined
        state.names = undefined
        const error = ran.stderr || ''
        const message = !ran.ok || ran.exitCode === 124 ? result.message
          : /requiretty|must have a tty/i.test(error) ? '서버에서 sudo 실행에 터미널을 요구합니다.'
          : /sudo: (not found|command not found)|failed to run command .*sudo/i.test(error) ? '서버에서 sudo를 찾을 수 없습니다.'
          : /password is required/i.test(error) ? 'sudo 비밀번호를 입력하세요.'
          : 'sudo 조회에 실패했습니다. 비밀번호와 docker ps 실행 권한을 확인하세요.'
        return { kind: 'no-permission', message }
      }
      return result
    } finally {
      listing.delete(sessionId)
    }
  })

  return {
    /** Whether the name was in the last list shown for the tab */
    isKnown: (sessionId, name) => current(sessionId)?.names?.has(name) === true,
    sudoFor: (id, name) => {
      const state = current(id)
      return state?.names?.has(name) ? state.sudo : undefined
    },
    clear: () => { for (const id of sessions.keys()) forget(id) },
    /** The tab closed */
    forget
  }
}

module.exports = { registerContainerIpc }
