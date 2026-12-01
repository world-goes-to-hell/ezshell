// IPC for "이 PC 전체" file name search (docs/plan/2026-12-01-disk-index-service.md). Main window only, and
// only while unlocked: MCP, remote access and detached windows have no way here. The service returns names
// only; from a result the screen can reveal it in Explorer (only a local path the last search returned)
// or copy the path. Loaded by main.js at runtime (copied to out/main/src): CommonJS, no Electron.

const { isLocalFilePath } = require('../localKeyPath.js')

const PAUSED = '잠금 해제 후 본창에서 이용할 수 있습니다.'
const MAX_QUERY = 256
const MAX_LIMIT = 500
const DEFAULT_LIMIT = 200
const DRIVE_PATH = /^[A-Za-z]:\\/

function searchRequest(input) {
  if (!input || typeof input !== 'object') return null
  const { query, limit = DEFAULT_LIMIT, folders = false } = input
  if (typeof query !== 'string' || !query.trim() || [...query].length > MAX_QUERY) return null
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return null
  if (typeof folders !== 'boolean') return null
  return { query, limit, folders }
}

function registerDiskIndexIpc({ ipcMain, fromMainWindow, isLocked, platform = process.platform, client, setup, reveal }) {
  // Paths the last search returned: the only ones reveal opens
  let revealable = new Set()
  const windows = platform === 'win32'
  // One UAC prompt at a time: a second turn on or off while one is open is refused
  let elevating = false
  const elevate = async run => {
    if (elevating) return { success: false, error: '관리자 권한 확인 창이 이미 열려 있습니다.' }
    elevating = true
    try {
      client.close()
      return await run()
    } finally {
      elevating = false
    }
  }

  const handle = (channel, run) => ipcMain.handle(channel, async (event, input) => {
    const frame = event?.senderFrame
    const allowed = !!frame && fromMainWindow(event) && !isLocked() && !event.sender.isDestroyed() && event.sender.mainFrame === frame
    if (!allowed) return { success: false, error: PAUSED }
    try {
      return await run(input)
    } catch (error) {
      return { success: false, error: error?.message || '색인기에 연결하지 못했습니다.', ...(error?.state ? { state: error.state } : {}) }
    }
  })

  handle('disk-index-status', async () => {
    if (!windows) return { success: true, state: 'unsupported' }
    if (setup.exists && !setup.exists()) return { success: true, state: 'missing' }
    let status
    try {
      status = await client.request('status')
    } catch (error) {
      if (error?.state && error.state !== 'timeout' && error.state !== 'error') return { success: true, state: error.state }
      throw error
    }
    const volumes = Array.isArray(status.volumes) ? status.volumes : []
    const bundled = await setup.bundledVersion().catch(() => null)
    return { success: true, state: status.ready ? 'ready' : 'indexing', update: !!bundled && status.version !== bundled, volumes }
  })

  handle('disk-index-search', async input => {
    if (!windows) return { success: false, error: 'Windows 에서만 쓸 수 있습니다.' }
    const request = searchRequest(input)
    if (!request) return { success: false, error: '검색어는 1~256자, 결과 수는 1~500 이어야 합니다.' }
    const answer = await client.request('search', request)
    if (answer.error) return { success: false, error: answer.error }
    const results = Array.isArray(answer.results)
      ? answer.results.filter(hit => hit && typeof hit.path === 'string').map(hit => ({ path: hit.path, folder: hit.folder === true }))
      : []
    revealable = new Set(results.map(hit => hit.path))
    return { success: true, results, total: Number(answer.total) || 0, truncated: answer.truncated === true, ms: Number(answer.ms) || 0 }
  })

  handle('disk-index-enable', async () => {
    if (!windows) return { success: false, error: 'Windows 에서만 쓸 수 있습니다.' }
    return elevate(() => setup.enable())
  })

  handle('disk-index-disable', async () => {
    if (!windows) return { success: false, error: 'Windows 에서만 쓸 수 있습니다.' }
    return elevate(() => setup.disable())
  })

  handle('disk-index-reveal', async target => {
    if (!isLocalFilePath(target) || !DRIVE_PATH.test(target) || !revealable.has(target)) {
      return { success: false, error: '검색 결과에 있는 이 PC 의 경로만 열 수 있습니다.' }
    }
    await reveal(target)
    return { success: true }
  })
}

module.exports = { registerDiskIndexIpc, searchRequest, PAUSED }
