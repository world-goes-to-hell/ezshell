const REQUEST_MS = 3000
const MAX_PREVIEW_CHARS = 32_000

const mainFrameOf = (event, win) => Boolean(win && !win.isDestroyed() && event.sender === win.webContents
  && event.senderFrame && event.senderFrame === win.webContents.mainFrame)

/** The global shortcut shows an overlay on the active display while the main renderer supplies its live state. */
function registerWorkOverviewIpc({ ipcMain, BrowserWindow, getWindow, getDisplay, isLocked, loadPage, preload, focusWindow }) {
  let window = null
  let request = null
  let sequence = 0

  function hide() {
    const current = request
    if (!current) return
    request = null
    clearTimeout(current.timer)
    if (window?.loaded && !window.win.isDestroyed()) {
      window.win.hide()
      window.win.webContents.send('work-overview-state', null)
    }
    if (!current.owner.isDestroyed() && !current.owner.webContents.isDestroyed()) {
      current.owner.webContents.send('work-overview-closed', current.id)
    }
  }

  function cancel() {
    hide()
    if (window && !window.win.isDestroyed()) window.win.destroy()
  }

  function prepare() {
    const owner = getWindow()
    if (!owner || owner.isDestroyed() || isLocked()) return null
    if (window?.owner === owner) return window
    cancel()
    const bounds = getDisplay(null, owner).workArea
    const win = new BrowserWindow({
      ...bounds,
      title: '로컬 작업 현황', show: false, frame: false, transparent: true, hasShadow: false,
      alwaysOnTop: true, skipTaskbar: true, resizable: false, movable: false, fullscreenable: false,
      webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false,
        backgroundThrottling: false, partition: 'work-overview' }
    })
    const current = { win, owner, bounds, loaded: false }
    window = current
    const ownerContents = owner.webContents
    const dispose = () => { if (window === current) cancel() }
    const onNavigation = details => { if (details.isMainFrame && !details.isSameDocument) dispose() }
    owner.once('closed', dispose)
    ownerContents.on('render-process-gone', dispose)
    ownerContents.on('did-start-navigation', onNavigation)
    win.webContents.on('will-navigate', event => event.preventDefault())
    win.webContents.on('will-redirect', event => event.preventDefault())
    win.webContents.once('render-process-gone', dispose)
    win.on('blur', () => { if (window === current) hide() })
    win.once('closed', () => {
      if (window === current) { window = null; hide() }
      owner.removeListener('closed', dispose)
      if (!ownerContents.isDestroyed()) {
        ownerContents.removeListener('render-process-gone', dispose)
        ownerContents.removeListener('did-start-navigation', onNavigation)
      }
    })
    void loadPage(win).then(() => {
      if (window !== current || win.isDestroyed()) return
      current.loaded = true
      if (request?.state) sendState()
    }).catch(dispose)
    return current
  }

  function sendState() {
    if (window?.loaded && request?.state && !window.win.isDestroyed()) {
      window.win.webContents.send('work-overview-state', { id: request.id, ...request.state })
    }
  }

  const fromOwner = (event, id) => !isLocked() && request && request.id === id && request.owner === getWindow()
    && mainFrameOf(event, request.owner)
  const fromOverlay = (event, id) => !isLocked() && request && request.id === id && window?.owner === getWindow()
    && mainFrameOf(event, window?.win)
  const hasAgent = agentId => typeof agentId === 'string' && request?.agents?.has(agentId)

  ipcMain.on('work-overview-publish', (event, id, state) => {
    if (!fromOwner(event, id) || !Array.isArray(state?.sections) || !state.theme) return
    const agents = new Set()
    for (const project of state.sections) {
      if (!Array.isArray(project?.worktrees)) return
      for (const tree of project.worktrees) {
        if (!Array.isArray(tree?.entries)) return
        for (const agent of tree.entries) if (typeof agent?.id === 'string') agents.add(agent.id)
      }
    }
    request.state = { sections: state.sections, theme: state.theme }
    request.agents = agents
    sendState()
  })

  ipcMain.handle('work-overview-state', event => !isLocked() && request?.state && mainFrameOf(event, window?.win)
    ? { id: request.id, ...request.state } : null)
  ipcMain.on('work-overview-painted', (event, id) => {
    if (!fromOverlay(event, id) || !request.state || request.shown) return
    clearTimeout(request.timer)
    const { win } = window
    request.shown = true
    win.show()
    focusWindow(win)
  })
  ipcMain.on('work-overview-dismiss', (event, id) => { if (fromOverlay(event, id)) hide() })
  ipcMain.on('work-overview-jump', (event, id, agentId) => {
    if (!fromOverlay(event, id) || !hasAgent(agentId)) return
    const { owner } = request
    hide()
    if (owner.isMinimized()) owner.restore()
    if (!owner.isVisible()) owner.show()
    else owner.focus()
    focusWindow(owner)
    owner.webContents.send('work-overview-jump', agentId)
  })
  ipcMain.on('work-overview-preview', (event, id, agentId) => {
    if (!fromOverlay(event, id) || !hasAgent(agentId)) return
    request.preview = agentId
    request.owner.webContents.send('work-overview-preview', id, agentId)
  })
  ipcMain.on('work-overview-preview-publish', (event, id, agentId, text) => {
    if (!fromOwner(event, id) || request.preview !== agentId || !hasAgent(agentId) || typeof text !== 'string') return
    window.win.webContents.send('work-overview-preview', id, agentId, text.slice(-MAX_PREVIEW_CHARS))
  })

  return {
    prepare,
    cancel,
    open(point) {
      const current = prepare()
      if (!current) return false
      hide()
      const { win, owner } = current
      const { workArea } = getDisplay(point, owner)
      if (['x', 'y', 'width', 'height'].some(key => workArea[key] !== current.bounds[key])) {
        win.setBounds(workArea)
        current.bounds = workArea
      }
      const id = ++sequence
      request = { id, owner, timer: setTimeout(hide, REQUEST_MS) }
      owner.webContents.send('work-overview-request', id)
      return true
    }
  }
}

module.exports = { registerWorkOverviewIpc }
