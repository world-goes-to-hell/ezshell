// IPC for "이 PC 전체" file name search (docs/plan/2026-12-01-disk-index-service.md). The main window and
// the disk search window (src/ipc/diskSearchWindow.js) only, and only while unlocked: MCP, remote access and
// other detached windows have no way here. The service returns names
// only; a result the last search returned can be opened in ezShell's file window (a file it shows), shown in
// Explorer, or its path copied (openTarget.js decides which on a double-click). Loaded by main.js at runtime (copied to out/main/src): CommonJS, no Electron.

const { isLocalFilePath } = require('../localKeyPath.js')

const PAUSED = '잠금 해제 후 본창에서 이용할 수 있습니다.'
const MAX_QUERY = 256
const MAX_LIMIT = 500
const DEFAULT_LIMIT = 200
const OPEN_WAYS = ['auto', 'ezshell', 'explorer']
const DRIVE_PATH = /^[A-Za-z]:\\/
const isDrivePath = value => isLocalFilePath(value) && DRIVE_PATH.test(value)
const AGENT_FOLDERS = new Set(['.claude', '.codex', '.gemini', '.antigravity', '.agents'])

function isAgentArtifact(file) {
  const parts = file.toLowerCase().split('\\')
  const name = parts.pop()
  return name === '.claude.json' || parts.some(part => AGENT_FOLDERS.has(part))
}

function searchRequest(input) {
  if (!input || typeof input !== 'object') return null
  const { query, limit = DEFAULT_LIMIT, folders = false } = input
  if (typeof query !== 'string' || !query.trim() || [...query].length > MAX_QUERY) return null
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return null
  if (typeof folders !== 'boolean') return null
  return { query, limit, folders }
}

function recentRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const { query = '', limit = DEFAULT_LIMIT, hideAgentFiles = false } = input
  if (typeof query !== 'string' || [...query].length > MAX_QUERY || query.includes('\0')) return null
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return null
  if (typeof hideAgentFiles !== 'boolean') return null
  return { query: query.trim(), limit, hideAgentFiles }
}

function registerDiskIndexIpc({ ipcMain, fromMainWindow, isLocked, platform = process.platform, client, setup, reveal, classify, openFile, openFolder,
  isRecentAgentEdit = () => false, onElevating = () => {} }) {
  // Each tab of each window gets the paths from its own latest answer. A background reply cannot replace another list.
  const windowLists = new WeakMap()
  const listsOf = sender => {
    if (!windowLists.has(sender)) windowLists.set(sender, { search: new Set(), recent: new Set(), recentRequestId: 0 })
    return windowLists.get(sender)
  }
  const permitted = (lists, target, mode) => isDrivePath(target) && (mode === 'search' || mode === 'recent') && lists[mode].has(target)
  const windows = platform === 'win32'
  // One UAC prompt at a time: a second turn on or off while one is open is refused
  let elevating = false
  const elevate = async run => {
    if (elevating) return { success: false, error: '관리자 권한 확인 창이 이미 열려 있습니다.' }
    elevating = true
    onElevating(true)
    try {
      client.close()
      return await run()
    } finally {
      elevating = false
      onElevating(false)
    }
  }

  const handle = (channel, run) => ipcMain.handle(channel, async (event, input) => {
    const frame = event?.senderFrame
    const allowed = () => !!frame && fromMainWindow(event) && !isLocked() && !event.sender.isDestroyed() && event.sender.mainFrame === frame
    if (!allowed()) return { success: false, error: PAUSED }
    try {
      return await run(input, allowed, listsOf(event.sender))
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

  handle('disk-index-search', async (input, allowed, lists) => {
    if (!windows) return { success: false, error: 'Windows 에서만 쓸 수 있습니다.' }
    const request = searchRequest(input)
    if (!request) return { success: false, error: '검색어는 1~256자, 결과 수는 1~500 이어야 합니다.' }
    const answer = await client.request('search', request)
    if (!allowed()) return { success: false, error: PAUSED }
    if (answer.error) return { success: false, error: answer.error }
    const results = Array.isArray(answer.results)
      ? answer.results.filter(hit => typeof hit?.path === 'string').map(hit => ({ path: hit.path, folder: hit.folder === true }))
      : []
    lists.search = new Set(results.map(hit => hit.path))
    return { success: true, results, total: Number(answer.total) || 0, truncated: answer.truncated === true, ms: Number(answer.ms) || 0 }
  })

  handle('disk-index-recent', async (input, allowed, lists) => {
    if (!windows) return { success: false, error: 'Windows 에서만 쓸 수 있습니다.' }
    const request = recentRequest(input)
    if (!request) return { success: false, error: '검색어는 256자 이하, 결과 수는 1~500 이어야 합니다.' }
    const { query, limit, hideAgentFiles } = request
    const id = ++lists.recentRequestId
    // Use the service's full limit to fill the visible list after filtering.
    const answer = await client.request('recent', { query, limit: hideAgentFiles ? MAX_LIMIT : limit })
    if (!allowed()) return { success: false, error: PAUSED }
    if (answer.error) {
      if (id === lists.recentRequestId) lists.recent = new Set()
      if (answer.error === 'unknown op') return { success: false, state: 'update', error: '최근 파일을 보려면 색인기를 업데이트해 주세요.' }
      return { success: false, error: answer.error }
    }
    const results = Array.isArray(answer.results)
      ? answer.results.filter(hit => isDrivePath(hit?.path) && Number.isSafeInteger(hit.time) && hit.time > 0
        && hit.time <= 8.64e15 && ['added', 'changed'].includes(hit.kind)
        && (!hideAgentFiles || (!isAgentArtifact(hit.path) && !isRecentAgentEdit(hit.path, hit.time))))
        .slice(0, limit).map(({ path, time, kind }) => ({ path, time, kind }))
      : []
    if (id === lists.recentRequestId) lists.recent = new Set(results.map(hit => hit.path))
    return { success: true, results }
  })

  handle('disk-index-paths', (input, _allowed, lists) => {
    const { paths, mode } = input ?? {}
    if (!Array.isArray(paths) || !paths.length || paths.length > MAX_LIMIT || !paths.every(target => permitted(lists, target, mode))) {
      return { success: false, error: '현재 목록의 경로만 복사하거나 전달할 수 있습니다.' }
    }
    return { success: true, paths: [...new Set(paths)] }
  })

  handle('disk-index-enable', async () => {
    if (!windows) return { success: false, error: 'Windows 에서만 쓸 수 있습니다.' }
    return elevate(() => setup.enable())
  })

  handle('disk-index-disable', async () => {
    if (!windows) return { success: false, error: 'Windows 에서만 쓸 수 있습니다.' }
    return elevate(() => setup.disable())
  })

  // Double-click / Enter ('auto'), the menu's "ezShell로 열기" ('ezshell') and "파일 탐색기에서 위치 열기" ('explorer')
  handle('disk-index-open', async (input, allowed, lists) => {
    const target = input?.path
    const how = input?.how ?? 'auto'
    if (!OPEN_WAYS.includes(how) || !permitted(lists, target, input?.mode ?? 'search')) {
      return { success: false, error: '검색 결과에 있는 이 PC 의 경로만 열 수 있습니다.' }
    }
    if (how === 'explorer') {
      await reveal(target)
      return { success: true, opened: 'explorer' }
    }
    const found = await classify(target)
    if (!allowed()) return { success: false, error: PAUSED }
    if (found.kind === 'folder') {
      await openFolder(found.path)
      return { success: true, opened: 'folder' }
    }
    if (found.kind === 'viewable') {
      const opened = await openFile(found.path)
      return opened?.ok ? { success: true, opened: 'ezshell' } : { success: false, error: opened?.error || 'ezShell 에서 열지 못했습니다.' }
    }
    if (found.kind === 'binary') {
      await reveal(target)
      return { success: true, opened: 'explorer', unsupported: true }
    }
    if (found.kind === 'missing') return { success: false, error: '파일이 없습니다. 옮겨졌거나 지워졌을 수 있습니다.' }
    return { success: false, error: '이 경로는 열 수 없습니다.' }
  })

  handle('disk-index-reveal', async (target, _allowed, lists) => {
    if (!permitted(lists, target, 'search') && !permitted(lists, target, 'recent')) {
      return { success: false, error: '검색 결과에 있는 이 PC 의 경로만 열 수 있습니다.' }
    }
    await reveal(target)
    return { success: true }
  })
}

module.exports = { registerDiskIndexIpc, searchRequest, PAUSED }
