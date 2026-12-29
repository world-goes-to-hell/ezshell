// "이 PC" search over the program in front (docs/plan/2026-12-29-disk-search-overlay.md): the global shortcut shows
// the search panel in its own transparent window on that program's monitor, and the main window stays where it is.
// The main window gives the theme and the last search, and gets the search back when the panel closes.
const REQUEST_MS = 10_000
const MAX_QUERY = 200
const MAX_HANDOFF = 8000

const isMainFrameOf = (event, win) => Boolean(win && !win.isDestroyed() && event.sender === win.webContents
  && event.senderFrame && event.senderFrame === win.webContents.mainFrame)
const isSearch = value => typeof value?.query === 'string' && value.query.length <= MAX_QUERY && typeof value.hideAgentFiles === 'boolean'

function registerDiskSearchWindow({ ipcMain, BrowserWindow, getWindow, getDisplay, isLocked, loadPage, preload, focusWindow }) {
  let window = null
  let request = null
  let sequence = 0
  // The administrator prompt is open: losing the focus to it does not close the panel
  let held = false

  function hide() {
    const current = request
    if (!current) return
    request = null
    clearTimeout(current.timer)
    if (window?.loaded && !window.win.isDestroyed()) {
      window.win.hide()
      window.win.webContents.send('disk-search-state', null)
    }
    if (current.kept && !current.owner.isDestroyed() && !current.owner.webContents.isDestroyed()) {
      current.owner.webContents.send('disk-search-closed', current.kept)
    }
  }

  function cancel() {
    hide()
    if (window && !window.win.isDestroyed()) window.win.destroy()
  }

  // Made at the first use and kept: the next opening is immediate
  function prepare(owner, workArea) {
    if (window?.owner === owner) return window
    cancel()
    const win = new BrowserWindow({
      ...workArea,
      title: '이 PC 검색', show: false, frame: false, transparent: true, hasShadow: false,
      alwaysOnTop: true, skipTaskbar: true, resizable: false, movable: false, fullscreenable: false,
      webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false,
        backgroundThrottling: false, partition: 'disk-search' }
    })
    const current = { win, owner, bounds: workArea, loaded: false }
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
    win.on('blur', () => { if (window === current && request?.shown && !held) hide() })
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
      sendState()
    }).catch(dispose)
    return current
  }

  function sendState() {
    if (window?.loaded && request?.state && !window.win.isDestroyed()) {
      window.win.webContents.send('disk-search-state', { id: request.id, ...request.state })
    }
  }

  const fromOwner = (event, id) => !isLocked() && request && request.id === id && request.owner === getWindow()
    && isMainFrameOf(event, request.owner)
  /** The page of the panel, while it is open for the current main window */
  const owns = event => Boolean(!isLocked() && request?.state && window && window.owner === getWindow() && isMainFrameOf(event, window.win))
  const fromPanel = (event, id) => owns(event) && request.id === id

  ipcMain.on('disk-search-publish', (event, id, state) => {
    if (!fromOwner(event, id) || request.state || !isSearch(state) || !state.theme || !Array.isArray(state.keys)
      || !state.keys.every(key => typeof key === 'string')) return
    request.state = { query: state.query, hideAgentFiles: state.hideAgentFiles, keys: state.keys, theme: state.theme }
    sendState()
  })
  ipcMain.handle('disk-search-state', event => owns(event) ? { id: request.id, ...request.state } : null)
  ipcMain.on('disk-search-painted', (event, id) => {
    if (!fromPanel(event, id) || request.shown) return
    clearTimeout(request.timer)
    request.shown = true
    const { win } = window
    win.show()
    focusWindow(win)
    win.webContents.focus()
  })
  ipcMain.on('disk-search-keep', (event, id, kept) => {
    if (fromPanel(event, id) && isSearch(kept)) request.kept = { query: kept.query, hideAgentFiles: kept.hideAgentFiles }
  })
  ipcMain.on('disk-search-dismiss', (event, id) => { if (fromPanel(event, id)) hide() })
  // The agents are in the main window: it comes forward and goes on with the paths
  ipcMain.on('disk-search-handoff', (event, id, text) => {
    if (!fromPanel(event, id) || typeof text !== 'string' || !text || text.length > MAX_HANDOFF) return
    const { owner } = request
    hide()
    if (owner.isMinimized()) owner.restore()
    if (!owner.isVisible()) owner.show()
    else owner.focus()
    focusWindow(owner)
    owner.webContents.focus()
    owner.webContents.send('disk-search-handoff', text)
  })

  return {
    cancel,
    owns,
    /** While the administrator prompt is open; afterwards the panel takes the focus back */
    hold(value) {
      held = value
      if (!value && request?.shown && window && !window.win.isDestroyed()) focusWindow(window.win)
    },
    open(point) {
      const owner = getWindow()
      if (!owner || owner.isDestroyed() || isLocked()) return false
      hide()
      const { workArea } = getDisplay(point, owner)
      const current = prepare(owner, workArea)
      if (['x', 'y', 'width', 'height'].some(key => workArea[key] !== current.bounds[key])) {
        current.win.setBounds(workArea)
        current.bounds = workArea
      }
      const id = ++sequence
      request = { id, owner, timer: setTimeout(hide, REQUEST_MS) }
      owner.webContents.send('disk-search-request', id)
      return true
    }
  }
}

module.exports = { registerDiskSearchWindow }
