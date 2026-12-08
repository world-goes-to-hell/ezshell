const fs = require('node:fs')
const { createHash } = require('node:crypto')

const EDGE = 16
const PAD = 8
const PANEL = 358
const MENU = 188
const GAP = 8
const MIN_POSITION_HEIGHT = 156
const MAX_PROJECTS = 1000
const MAX_AGENTS = 200
const AGENT_KINDS = new Set(['codex', 'claude', 'antigravity', 'aside'])
const AGENT_STATES = new Set(['unknown', 'starting', 'idle', 'working', 'blocked', 'error', 'ended', 'sleeping', 'reply'])
const RUN_STATES = new Set(['running', 'starting', 'failed', 'unresponsive'])
const isKey = key => typeof key === 'string' && key.length > 0 && key.length <= 4096 && !key.includes('\0')
const displayText = (value, limit) => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, limit) : ''
const projectId = key => createHash('sha256').update(key).digest('hex')

function readPreferences(file) {
  let saved
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { /* first use or unreadable preferences */ }
  const list = Array.isArray(saved) ? saved : saved?.hidden
  const hidden = new Set(Array.isArray(list) ? list.filter(id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)).slice(0, MAX_PROJECTS) : [])
  const position = saved?.position
  return {
    hidden, pinned: saved?.pinned !== false, transparentBackground: saved?.transparentBackground === true,
    position: position && [position.x, position.y, position.displayId].every(Number.isSafeInteger)
      ? { x: position.x, y: position.y, displayId: position.displayId } : null
  }
}

function hudLayout(area, position) {
  const panelWidth = Math.max(1, Math.min(PANEL, area.width - 2 * (EDGE + PAD)))
  const rightmost = Math.max(area.x, area.x + area.width - panelWidth - 2 * PAD)
  const bottom = area.y + area.height
  const panelX = position ? Math.min(rightmost, Math.max(area.x, position.x)) : Math.max(area.x, rightmost - EDGE)
  const top = position
    ? Math.min(Math.max(area.y, bottom - MIN_POSITION_HEIGHT), Math.max(area.y, position.y))
    : area.y + Math.min(EDGE, Math.max(0, area.height - 1))
  return {
    panelWidth, top, panelX,
    menuBeside: panelX - area.x >= MENU + GAP,
    maxHeight: Math.max(1, Math.min(520, position ? bottom - top : area.height - 2 * EDGE))
  }
}

function hudBounds(area, layout, height, menuOpen) {
  const extraWidth = menuOpen && layout.menuBeside ? MENU + GAP : 0
  return {
    x: layout.panelX - extraWidth, y: layout.top,
    width: Math.min(area.width, layout.panelWidth + 2 * PAD + extraWidth),
    height: Math.min(layout.maxHeight, Math.max(1, Math.ceil(height)))
  }
}

function readPublication(input) {
  if (!Array.isArray(input?.projects)) return null
  const projects = new Map()
  for (const entry of input.projects.slice(0, MAX_PROJECTS)) {
    if (!isKey(entry?.key) || !Array.isArray(entry.worktrees) || !Array.isArray(entry.agents)) continue
    const name = displayText(entry.name, 240)
    if (!name) continue
    const id = projectId(entry.key)
    if (projects.has(id)) continue
    const agents = new Map()
    for (const agent of entry.agents.slice(0, MAX_AGENTS)) {
      if (!isKey(agent?.id) || agent.id.length > 160 || !AGENT_KINDS.has(agent.kind) || !AGENT_STATES.has(agent.status)) continue
      const label = displayText(agent.label, 240)
      if (label) agents.set(agent.id, { id: agent.id, kind: agent.kind, status: agent.status, label, unreachable: agent.unreachable === true })
    }
    projects.set(id, { id, name, roots: [entry.key, ...entry.worktrees.slice(0, MAX_PROJECTS).filter(isKey)], agents: [...agents.values()] })
  }
  const values = input.theme?.tokens
  const tokens = values && typeof values === 'object' && !Array.isArray(values)
    ? Object.fromEntries(Object.entries(values).slice(0, 64).filter(([name, value]) =>
      /^--[a-z0-9-]{1,60}$/.test(name) && typeof value === 'string' && value.length <= 240 && !/[;{}]|url\s*\(/i.test(value)))
    : {}
  return { projects, theme: { scheme: input.theme?.scheme === 'light' ? 'light' : 'dark', tokens } }
}

function registerProjectHudIpc({ ipcMain, BrowserWindow, getScreen, getOwner, isLocked, preferencesFile,
  rendererFile, preload, rendererUrl, icon, getRuns }) {
  let open = null
  let preferences
  const ownerIs = (event, win) => Boolean(win && !win.isDestroyed() && event.sender === win.webContents
    && event.senderFrame && event.senderFrame === win.webContents.mainFrame)
  const fromOwner = event => !isLocked() && ownerIs(event, getOwner())
  const fromHud = event => !isLocked() && open?.owner === getOwner() && ownerIs(event, open?.win)

  function close() {
    if (open && !open.win.isDestroyed()) open.win.destroy()
  }

  function savePreferences(next) {
    try {
      fs.writeFileSync(preferencesFile + '.tmp', JSON.stringify({ ...next, hidden: [...next.hidden] }), 'utf8')
      fs.renameSync(preferencesFile + '.tmp', preferencesFile)
    } catch { return false }
    preferences = next
    return true
  }

  function placement(owner, displayId) {
    const screen = getScreen()
    const { position } = preferences
    const displays = screen.getAllDisplays()
    const display = displays.find(item => item.id === position?.displayId)
      ?? displays.find(item => item.id === displayId)
      ?? screen.getDisplayMatching(owner.getBounds())
    const area = display.workArea
    return { displayId: display.id, area, layout: hudLayout(area, position?.displayId === display.id ? position : null) }
  }

  function sendState(current) {
    if (open !== current || isLocked() || current.win.isDestroyed() || !current.publication) return
    const { projects, theme } = current.publication
    const roots = new Map()
    for (const project of projects.values()) for (const root of project.roots) if (!roots.has(root)) roots.set(root, project.id)
    const running = new Map()
    for (const run of getRuns()) {
      const id = roots.get(run.worktreeKey) ?? roots.get(run.projectKey)
      if (!id || !RUN_STATES.has(run.kind)) continue
      if (!running.has(id)) running.set(id, new Map())
      const byStatus = running.get(id)
      const group = byStatus.get(run.kind)
      if (group) group.count += 1
      else byStatus.set(run.kind, { count: 1, folder: run.folder, presetId: run.presetId })
    }
    current.runs = running
    const { panelWidth, menuBeside, maxHeight } = current.layout
    const state = {
      theme, pinned: preferences.pinned, transparentBackground: preferences.transparentBackground,
      layout: { panelWidth, menuBeside, maxHeight },
      projects: [...projects.values()].map(({ id, name, agents }) => ({
        id, name, visible: !preferences.hidden.has(id), agents,
        runs: Object.fromEntries([...(running.get(id) ?? [])].map(([kind, entry]) => [kind, entry.count]))
      }))
    }
    const json = JSON.stringify(state)
    if (json === current.lastState) return
    current.lastState = json
    current.state = state
    if (current.loaded) current.win.webContents.send('project-hud-state', state)
  }

  function resize(current) {
    const { win, area, layout, height, menuOpen } = current
    if (open !== current || isLocked() || win.isDestroyed() || current.moveTimer) return
    const next = hudBounds(area, layout, height, menuOpen)
    const previous = current.bounds
    if (!previous || Object.keys(next).some(key => next[key] !== previous[key])) {
      current.bounds = next
      win.setBounds(next)
    }
    if (current.loaded && current.measured && !win.isVisible()) win.showInactive()
  }

  function finishMove(current) {
    if (!current.moveTimer) return
    clearTimeout(current.moveTimer)
    current.moveTimer = null
    savePreferences(preferences)
    if (open !== current || current.win.isDestroyed() || isLocked()) return
    Object.assign(current, placement(current.owner, current.displayId))
    sendState(current)
    resize(current)
  }

  ipcMain.handle('project-hud-is-open', event => fromOwner(event) && !!open)
  ipcMain.handle('project-hud-toggle', event => {
    if (!fromOwner(event)) return false
    if (open) { close(); return false }
    const owner = getOwner()
    const ownerContents = owner.webContents
    const screen = getScreen()
    preferences ??= readPreferences(preferencesFile)
    const place = placement(owner)
    const { area, layout } = place
    const bounds = hudBounds(area, layout, 55, false)
    const win = new BrowserWindow({
      ...bounds, icon, title: 'ezShell HUD', show: false, frame: false, transparent: true, hasShadow: false,
      alwaysOnTop: true, skipTaskbar: true, resizable: false, movable: !preferences.pinned, maximizable: false,
      minimizable: false, fullscreenable: false,
      webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'project-hud' }
    })
    const current = { owner, win, ...place, bounds, height: 55, menuOpen: false, runs: new Map(), moveTimer: null }
    open = current
    const dispose = () => { if (open === current) close() }
    const ownerNavigates = details => { if (details.isMainFrame && !details.isSameDocument) dispose() }
    const displayChanged = () => {
      Object.assign(current, placement(owner, current.displayId))
      sendState(current)
      resize(current)
    }
    win.on('move', () => {
      if (preferences.pinned || !current.measured || isLocked()) return
      const moved = win.getBounds()
      if (moved.x === current.bounds.x && moved.y === current.bounds.y) return
      const extraWidth = current.menuOpen && current.layout.menuBeside ? MENU + GAP : 0
      const x = moved.x + extraWidth
      const { y } = moved
      const header = { x, y, width: moved.width - extraWidth, height: 36 + PAD }
      const { id, workArea } = screen.getDisplayMatching(header)
      if (x >= workArea.x + workArea.width || x + header.width <= workArea.x ||
        y >= workArea.y + workArea.height || y + header.height <= workArea.y) return
      current.bounds = moved
      preferences = { ...preferences, position: { x, y, displayId: id } }
      clearTimeout(current.moveTimer)
      current.moveTimer = setTimeout(() => finishMove(current), 180)
    })
    const displayEvents = ['display-added', 'display-removed', 'display-metrics-changed']
    for (const name of displayEvents) screen.on(name, displayChanged)
    owner.once('closed', dispose)
    ownerContents.on('render-process-gone', dispose)
    ownerContents.on('did-start-navigation', ownerNavigates)
    win.webContents.on('will-navigate', event => event.preventDefault())
    win.webContents.on('will-redirect', event => event.preventDefault())
    win.webContents.once('render-process-gone', dispose)
    win.once('closed', () => {
      if (open === current) open = null
      finishMove(current)
      for (const name of displayEvents) screen.removeListener(name, displayChanged)
      owner.removeListener('closed', dispose)
      if (!ownerContents.isDestroyed()) {
        ownerContents.removeListener('render-process-gone', dispose)
        ownerContents.removeListener('did-start-navigation', ownerNavigates)
        ownerContents.send('project-hud-open-changed', false)
      }
    })
    win.webContents.once('did-finish-load', () => {
      current.loaded = true
      if (current.state) win.webContents.send('project-hud-state', current.state)
      resize(current)
    })
    const devUrl = rendererUrl()
    const loaded = devUrl ? win.loadURL(new URL('project-hud.html', devUrl).href) : win.loadFile(rendererFile)
    void loaded.catch(dispose)
    ownerContents.send('project-hud-open-changed', true)
    return true
  })

  ipcMain.on('project-hud-publish', (event, input) => {
    if (!open || !fromOwner(event) || open.owner !== getOwner()) return
    const publication = readPublication(input)
    if (!publication) return
    open.publication = publication
    sendState(open)
  })
  ipcMain.handle('project-hud-state', event => fromHud(event) ? open.state ?? null : null)
  ipcMain.on('project-hud-size', (event, height, menuOpen) => {
    if (!fromHud(event) || !open.state || !Number.isFinite(height) || height <= 0 || typeof menuOpen !== 'boolean') return
    open.height = height
    open.menuOpen = menuOpen
    open.measured = true
    resize(open)
  })
  ipcMain.handle('project-hud-visible', (event, id, visible) => {
    if (!fromHud(event) || typeof visible !== 'boolean' || !open.publication?.projects.has(id)) return false
    if (visible === !preferences.hidden.has(id)) return true
    const next = new Set(preferences.hidden)
    if (visible) next.delete(id)
    else next.add(id)
    if (!savePreferences({ ...preferences, hidden: new Set([...next].slice(-MAX_PROJECTS)) })) return false
    sendState(open)
    return true
  })
  ipcMain.handle('project-hud-pinned', (event, pinned) => {
    if (!fromHud(event) || typeof pinned !== 'boolean') return false
    if (pinned === preferences.pinned) return true
    if (!savePreferences({ ...preferences, pinned })) return false
    open.win.setMovable(!pinned)
    finishMove(open)
    sendState(open)
    return true
  })
  ipcMain.handle('project-hud-transparent-background', (event, transparentBackground) => {
    if (!fromHud(event) || typeof transparentBackground !== 'boolean') return false
    if (transparentBackground === preferences.transparentBackground) return true
    if (!savePreferences({ ...preferences, transparentBackground })) return false
    sendState(open)
    return true
  })
  ipcMain.handle('project-hud-navigate', (event, action) => {
    if (!fromHud(event) || !action || preferences.hidden.has(action.projectId)) return false
    const project = open.publication?.projects.get(action.projectId)
    if (!project) return false
    let target
    if (action.kind === 'agent' && project.agents.some(agent => agent.id === action.agentId)) {
      target = { kind: 'agent', agentId: action.agentId }
    } else if (action.kind === 'run') {
      const entry = open.runs.get(project.id)?.get(action.status)
      if (entry) target = { kind: 'run', folder: entry.folder, presetId: entry.presetId }
    }
    if (!target) return false
    const owner = open.owner
    if (owner.isMinimized()) owner.restore()
    owner.show()
    owner.focus()
    owner.webContents.send('project-hud-navigated', target)
    return true
  })
  ipcMain.on('project-hud-close', event => { if (fromHud(event)) close() })

  return { close, runsChanged: () => { if (open) sendState(open) } }
}

module.exports = { registerProjectHudIpc, hudLayout, hudBounds }
