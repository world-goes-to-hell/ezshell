const fs = require('node:fs')
const path = require('node:path')
// Projects are named with their parent folder and gather a repository's worktrees (agentProjects.js)
const { agentProjects: captureProjects, projectName } = require('./agentProjects.js')
const { isLocalFilePath } = require('./localKeyPath.js')
const { OVERLAY_URL, captureOverlayUrl, captureChipUrl } = require('./quickCaptureOverlay.js')
// The overlay computes the same rectangles to draw its marks in and to stack several captures (quickCaptureEditor.js)
const { pixelRegion, markedImage, stackLayout, composeStack, MAX_SHOTS } = require('./quickCaptureEditor.js')

const MAX_MARKS = 500
const MAX_MARKS_JSON = 2 * 1024 * 1024
const MAX_COMMENT = 20000
const MARK_TYPES = new Set(['arrow', 'box', 'pen', 'text', 'badge', 'mosaic'])
// The strip between captures is hidden this long before the screen is read, so it is not in the picture
const CHIP_HIDE_MS = 150
// Give the desktop compositor time to present the screen with the pointer effects hidden.
const POINTER_HIDE_MS = 50
const CHIP_SIZE = { width: 440, height: 48 }
const TOO_BIG_TO_STACK = '캡처가 너무 커서 한 장으로 합쳐 복사할 수 없습니다. 바로작업으로 보내거나 캡처 수를 줄여 주세요.'

// The quick work picker's favorite projects and the last place a capture went (2026-11-29 user request)
const MAX_FAVORITES = 50
const MAX_FOLDER = 4096
const folderKey = folder => path.normalize(folder).toLowerCase()
const validFolder = folder => typeof folder === 'string' && folder.length <= MAX_FOLDER && isLocalFilePath(folder) && path.isAbsolute(folder)
const isFolder = folder => {
  try { return fs.statSync(folder).isDirectory() } catch { return false }
}

function cleanTargetPrefs(raw) {
  const favorites = []
  const seen = new Set()
  for (const folder of Array.isArray(raw?.favorites) ? raw.favorites : []) {
    if (!validFolder(folder) || seen.has(folderKey(folder))) continue
    seen.add(folderKey(folder))
    favorites.push(folder)
    if (favorites.length >= MAX_FAVORITES) break
  }
  const recent = raw?.recent
  const agentId = typeof recent?.agentId === 'string' && /^[\w.-]{1,80}$/.test(recent.agentId) ? recent.agentId : null
  return {
    favorites,
    recent: validFolder(recent?.folder) ? { folder: recent.folder, agentId } : null,
    view: raw?.view === 'layout' ? 'layout' : 'list'
  }
}

// The window's local tabs and where each shell sits in them (fractions of the tab), for the picker's layout view
const MAX_TABS = 40
const MAX_PANES = 16
const fraction = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
function cleanPaneMap(raw) {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, MAX_TABS).flatMap(tab => {
    const panes = (Array.isArray(tab?.panes) ? tab.panes.slice(0, MAX_PANES) : [])
      .filter(pane => typeof pane?.shellId === 'string' && /^local:\d{1,9}$/.test(pane.shellId) &&
        ['x', 'y', 'w', 'h'].every(edge => fraction(pane[edge])) && pane.x + pane.w <= 1.001 && pane.y + pane.h <= 1.001)
      .map(({ shellId, x, y, w, h }) => ({ shellId, x, y, w, h }))
    return panes.length ? [{ title: typeof tab.title === 'string' ? tab.title.slice(0, 80) : '', panes }] : []
  })
}

/**
 * What the picker shows of each project: its folder name alone, where each agent works when that is not the
 * project folder, and the terminal tabs holding its agents drawn as their panes (a pane: an agent of this
 * project, one of another project, or a plain shell). Shell ids stay in main.
 */
function pickerProjects(projects, tabs) {
  const owner = new Map(projects.flatMap(project => project.agents.map(agent => [agent.shellId, { project, agent }])))
  const place = (project, agent) => {
    const relative = path.relative(project.folder, agent.cwd)
    if (!relative) return null
    return relative.startsWith('..') || path.isAbsolute(relative) ? path.basename(agent.cwd) || agent.cwd : relative
  }
  return projects.map(project => ({
    ...project,
    short: path.basename(project.folder) || project.folder,
    agents: project.agents.map(agent => ({ ...agent, place: place(project, agent) })),
    terminals: tabs.filter(tab => tab.panes.some(pane => owner.get(pane.shellId)?.project === project)).map(tab => ({
      title: tab.title,
      panes: tab.panes.map(({ shellId, ...rect }) => {
        const found = owner.get(shellId)
        return { ...rect, agentId: found?.project === project ? found.agent.id : null, elsewhere: Boolean(found && found.project !== project) }
      })
    }))
  }))
}

/**
 * The picker's saved choices in a small JSON file of the user data folder. The page has no storage of its own
 * (a data: page), so main keeps them and checks every folder the page names against the projects it was given.
 */
function createCaptureTargets(file, { exists = isFolder } = {}) {
  let prefs = null
  const read = () => {
    if (!prefs) {
      try { prefs = cleanTargetPrefs(JSON.parse(fs.readFileSync(file, 'utf8'))) } catch { prefs = cleanTargetPrefs(null) }
    }
    return prefs
  }
  const write = next => {
    prefs = cleanTargetPrefs(next)
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const temp = file + '.tmp'
      fs.writeFileSync(temp, JSON.stringify(prefs))
      fs.renameSync(temp, file)
    } catch {
      // Kept for this run; the next start reads the last file written
    }
  }
  const favoriteKeys = () => new Set(read().favorites.map(folderKey))
  return {
    /**
     * The projects with their favorite mark, and favorite folders with no agent open now (still on disk) so a new
     * session can start there; the folder to choose first and the agent to send to again.
     */
    annotate(projects) {
      const favorites = favoriteKeys()
      const listed = new Set(projects.map(project => folderKey(project.folder)))
      const extra = read().favorites.filter(folder => !listed.has(folderKey(folder)) && exists(folder))
        .map(folder => ({ folder, name: projectName(folder), agents: [] }))
      const all = [...projects, ...extra].map(project => ({ ...project, favorite: favorites.has(folderKey(project.folder)) }))
      const recent = read().recent
      const place = recent && all.find(project => folderKey(project.folder) === folderKey(recent.folder))
      const agent = place && recent.agentId ? place.agents.find(item => item.id === recent.agentId) : null
      return { projects: all, recent: place ? { folder: place.folder, agentId: agent?.id ?? null } : null }
    },
    favorite(folder, on) {
      const rest = read().favorites.filter(item => folderKey(item) !== folderKey(folder))
      write({ ...read(), favorites: on ? [...rest, folder] : rest })
    },
    remember(folder, agentId) {
      if (validFolder(folder)) write({ ...read(), recent: { folder, agentId: agentId ?? null } })
    },
    view: () => read().view,
    setView(view) {
      write({ ...read(), view })
    },
    prefs: () => JSON.parse(JSON.stringify(read()))
  }
}

/**
 * The marks the overlay drew on a capture. Main keeps them between captures only to give them back to the next
 * overlay as data, so they stay editable: a bounded list of known mark types, or nothing.
 */
function cleanMarks(value) {
  if (!Array.isArray(value) || value.length > MAX_MARKS) return []
  if (!value.every(mark => mark && typeof mark === 'object' && !Array.isArray(mark) && MARK_TYPES.has(mark.type))) return []
  try {
    const text = JSON.stringify(value)
    return text.length <= MAX_MARKS_JSON ? JSON.parse(text) : []
  } catch {
    return []
  }
}

/**
 * The captures the overlay returns (docs/plan/2026-11-24-capture-multiple-shots.md): each one an earlier capture
 * main holds (its index, at most once) or the one cut from this screen (-1, at most once, with a valid region).
 * Null when the list does not match: then nothing is copied or sent. The pixels always come from main.
 */
function resolveShots(list, earlierCount, imageSize) {
  if (!Array.isArray(list) || !list.length || list.length > MAX_SHOTS) return null
  const seen = new Set()
  const shots = []
  for (const item of list) {
    const source = item?.source
    if (!Number.isInteger(source) || source < -1 || source >= earlierCount || seen.has(source)) return null
    seen.add(source)
    const region = source === -1 ? pixelRegion(item.region, imageSize) : null
    if (source === -1 && !region) return null
    const marks = cleanMarks(item.marks)
    // Marks main cannot keep as data (too many, too big): the picture with them drawn in is kept instead
    const dropped = Array.isArray(item.marks) && item.marks.length > 0 && marks.length === 0
    shots.push({ source, region, marks, dropped, image: typeof item.image === 'string' ? item.image : null })
  }
  return shots
}

function createQuickCapture({
  desktopCapturer, clipboard, ClipboardItem, BrowserWindow, getDisplay, getDisplays = () => [getDisplay()], isAvailable, nativeImage = null,
  readScreens = null,
  listAgents = () => [], repoFolders = async () => [], paneMap = async () => null, storeAttachment, sendCapture, sendNewCapture, focusWindow = () => {},
  onSent = () => {}, onError = () => {}, pausePointerEffects = () => null, appWindowRects = () => [], targets: captureTargets = null,
  delay = ms => new Promise(resolve => setTimeout(resolve, ms))
}) {
  let active = null
  // The captures of a run that goes on after `추가 캡처`: each one's cropped pixels (main's own) and marks, the
  // comment, the display of the last capture and the strip shown meanwhile. Memory only; never written to disk.
  let session = null
  let theme
  let overlayUrl = OVERLAY_URL

  function setTheme(next) {
    theme = next
    overlayUrl = captureOverlayUrl(next)
  }

  function closeChip(run = session) {
    const chip = run?.chip
    if (run) run.chip = null
    if (chip && !chip.isDestroyed()) chip.destroy()
  }

  function clearSession() {
    closeChip()
    session = null
  }

  function endTask(task) {
    if (active === task) active = null
    task.abort()
    if (task.window && !task.window.isDestroyed()) task.window.destroy()
    // The overlays of the other displays, while no drag has chosen one yet
    for (const other of task.others ?? []) if (!other.isDestroyed()) other.destroy()
    task.others = []
    task.resumePointerEffects?.()
    task.resumePointerEffects = null
  }

  /** Everything ends, earlier captures included: lock, quit, the main window closing */
  function cancel() {
    clearSession()
    if (active) endTask(active)
  }

  /** Esc reported by the helper right after the hotkey: only this capture; earlier ones stay with their strip */
  function cancelCapture() {
    if (active) endTask(active)
  }

  // The strip between captures: it does not take the keyboard from the program the user is changing the screen in
  async function showChip(run) {
    if (session !== run || run.chip) return
    // A run nobody can see or go on with is not kept
    if (!isAvailable()) return clearSession()
    const area = run.display?.workArea ?? run.display?.bounds
    if (!area) return clearSession()
    const chip = new BrowserWindow({
      ...CHIP_SIZE, x: Math.round(area.x + (area.width - CHIP_SIZE.width) / 2), y: Math.round(area.y + 12),
      show: false, frame: false, transparent: true, resizable: false, movable: false, minimizable: false,
      maximizable: false, fullscreenable: false, skipTaskbar: true, hasShadow: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    run.chip = chip
    // Closed by the user (Alt+F4) rather than by us: the captures are thrown away, not kept out of sight
    chip.once('closed', () => {
      if (run.chip !== chip) return
      run.chip = null
      if (session === run && !active) session = null
    })
    chip.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    chip.webContents.on('will-navigate', event => event.preventDefault())
    chip.setAlwaysOnTop(true, 'screen-saver')
    const current = () => session === run && run.chip === chip && !chip.isDestroyed()
    try {
      await chip.loadURL(captureChipUrl(theme))
      if (!current()) return
      await chip.webContents.executeJavaScript(`window.showCaptureCount(${run.captures.length})`)
      if (!current()) return
      chip.showInactive()
      const choice = await chip.webContents.executeJavaScript('window.waitChip()')
      if (!current()) return
      if (choice === 'discard' || active || !isAvailable()) clearSession()
      else if (choice === 'capture' || choice === 'open') void start({ review: choice === 'open' })
    } catch {
      // The strip was closed while it loaded or waited
    }
  }

  /**
   * Freeze every display and let the user choose and mark a region on any of them (2026-12-01 user request: only
   * the display under the pointer could be captured). Each display gets an overlay of its own frozen screen; the
   * one where a drag starts stays and the others close. With earlier captures of the run, they come back into the
   * overlay; `review` opens them, without choosing a new region, on the display under the pointer only.
   * True when the captures were copied or sent.
   */
  async function start({ review = false, released } = {}) {
    if (active || !isAvailable()) return false
    if (!session) session = { captures: [], comment: '', display: null, chip: null }
    const run = session
    let abort
    const cancelled = new Promise(resolve => { abort = () => resolve(null) })
    const wait = (...operations) => Promise.race([...operations, cancelled])
    const reading = new AbortController()
    const task = { window: null, abort: () => { abort(); reading.abort() }, userClosed: false }
    const available = () => active === task && !task.window?.isDestroyed() && isAvailable()
    active = task
    // closed (or failed): keep earlier captures unless the user closed the overlay; paused: keep them all; done: clear
    let outcome = 'closed'
    let timer
    try {
      const pointerEffects = pausePointerEffects()
      task.resumePointerEffects = pointerEffects?.resume
      if (run.chip) {
        closeChip(run)
        await wait(delay(CHIP_HIDE_MS))
        if (!available()) return false
      }
      // The display under the pointer first: its overlay takes the focus, and it alone opens a review
      const pointerDisplay = getDisplay()
      const displays = review ? [pointerDisplay] : [pointerDisplay, ...(getDisplays() ?? [])
        .filter(item => item?.bounds && item.id !== pointerDisplay.id)]
      // ezShell's own windows on screen now (DIP), before the overlay opens: a capture that overlaps one is about
      // ezShell, and its request carries the app's state (docs/plan/2026-11-28-diagnostics.md)
      let appRects = []
      try { appRects = appWindowRects() } catch { appRects = [] }
      // Each display's screen at its own size (one size for all would scale the smaller ones)
      const screenOf = display => desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: Math.round(display.bounds.width * display.scaleFactor), height: Math.round(display.bounds.height * display.scaleFactor) }
      }).then(sources => sources.find(source => source.display_id === String(display.id))?.thumbnail, () => null)
      const overlays = displays.map(display => ({ display, win: null, loaded: null, next: null, dropped: false }))
      const url = overlayUrl
      task.others = []
      function openOverlay(entry) {
        const win = new BrowserWindow({
          ...entry.display.bounds, show: false, frame: false, movable: false, skipTaskbar: true,
          hasShadow: false, backgroundColor: '#131820',
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
        })
        entry.win = win
        if (entry === overlays[0]) task.window = win
        else task.others.push(win)
        // Closing an overlay discarded by main must not close the capture the user selected.
        win.on('close', () => {
          if (entry.dropped) return
          task.userClosed = true
          win.hide()
        })
        win.once('closed', () => {
          if (entry.dropped) return
          if (task.window === win) task.window = null
          if (active === task) endTask(task)
        })
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
        win.webContents.on('will-navigate', event => event.preventDefault())
        win.webContents.once('render-process-gone', () => { if (!win.isDestroyed()) win.destroy() })
        entry.loaded = wait(win.loadURL(url)).then(() => true, () => false)
      }
      // With a native reader the hidden pages can load while the desktop is being read.
      if (readScreens && nativeImage && !released) overlays.forEach(openOverlay)

      const images = await wait(
        (async () => {
          if (pointerEffects?.ready) {
            await pointerEffects.ready
            if (!available()) return []
            await delay(POINTER_HIDE_MS)
          }
          if (!available()) return []
          if (readScreens && nativeImage) {
            let pngs
            try {
              pngs = await readScreens(displays, reading.signal)
            } catch { /* Use Electron when the native capture is unavailable. */ }
            if (!available()) return []
            if (pngs?.length === displays.length) return pngs.map(png => ({ png }))
          }
          return Promise.all(displays.map(async display => ({ image: await screenOf(display) })))
        })(),
        new Promise(resolve => { timer = setTimeout(resolve, 4000, []); timer.unref?.() })
      )
      if (!available()) return false
      const hasFrame = frame => frame?.png || (frame?.image && !frame.image.isEmpty())
      if (!hasFrame(images?.[0])) throw new Error('해당 모니터의 화면을 읽지 못했습니다.')
      // A display whose screen could not be read is left out; the one under the pointer is required
      const entries = overlays.filter((entry, index) => {
        const frame = images[index]
        if (hasFrame(frame)) {
          Object.assign(entry, frame)
          return true
        }
        entry.dropped = true
        entry.win?.destroy()
        return false
      })
      if (released && (!await wait(released) || !available())) return false

      // Hidden renderers can load and decode in parallel before all overlays are shown together.
      await Promise.all(entries.map(async entry => {
        if (!entry.win) openOverlay(entry)
        const win = entry.win
        const loaded = await entry.loaded
        if (!available() || win.isDestroyed()) return
        if (!loaded) throw new Error('캡처 창을 열지 못했습니다.')
        win.setAlwaysOnTop(true, 'screen-saver')
        win.webContents.setZoomFactor(1)
        const urlOfImage = entry.png ? 'data:image/png;base64,' + entry.png.toString('base64') : entry.image.toDataURL()
        await wait(win.webContents.executeJavaScript(`window.setCaptureImage(${JSON.stringify(urlOfImage)})`))
      }))
      if (!available()) return false
      const script = (target, code) => wait(target.webContents.executeJavaScript(code))
      const earlier = run.captures
      const state = JSON.stringify({
        captures: earlier.map(capture => ({ image: capture.crop.toDataURL(), marks: capture.marks })),
        comment: run.comment,
        review: review && earlier.length > 0
      })
      for (const entry of entries) entry.next = script(entry.win, `window.pickCaptureRegion(${state})`)
      // A normal Windows window stops at the taskbar; the selection must cover the whole display.
      for (const entry of entries.slice(1)) {
        entry.win.setFullScreen(true)
        entry.win.show()
      }
      const primary = entries[0]
      primary.win.setFullScreen(true)
      primary.win.show()
      primary.win.moveTop()
      primary.win.focus()
      focusWindow(primary.win)
      // Several displays: the overlay where a drag starts (or that answers first, as Esc does) is this capture's
      let chosen = primary
      if (entries.length > 1) {
        const settled = entry => promise => promise.then(() => entry, () => entry)
        chosen = await wait(Promise.race(entries.flatMap(entry => [
          settled(entry)(script(entry.win, 'window.waitRegionStart()')),
          settled(entry)(entry.next)
        ])))
        if (!chosen || !available()) return false
        for (const entry of entries) {
          if (entry === chosen) continue
          entry.dropped = true
          if (!entry.win.isDestroyed()) entry.win.destroy()
        }
        task.window = chosen.win
        task.others = []
        if (!available()) return false
      }
      const { display, win } = chosen
      // Only the chosen monitor needs a second decode in main for cropping and copying.
      const image = chosen.image ?? nativeImage.createFromBuffer(chosen.png)
      if (image.isEmpty()) throw new Error('해당 모니터의 화면을 읽지 못했습니다.')
      run.display = display
      const { bounds, scaleFactor } = display
      const regionAboutApp = region => appRects.some(rect => {
        const left = bounds.x + region.x / scaleFactor
        const top = bounds.y + region.y / scaleFactor
        return left < rect.x + rect.width && rect.x < left + region.width / scaleFactor &&
          top < rect.y + rect.height && rect.y < top + region.height / scaleFactor
      })
      const action = code => wait(win.webContents.executeJavaScript(code))
      let next = chosen.next
      let projects = []
      let recent = null
      let targets = new Map()
      // The projects, the place to choose first and the agent to send to again, given to the picker
      let tabs = []
      // `force`: the agent's composer holds the user's text; the token sends anyway (erasing it) when the user chooses so
      const offer = (error, agentId, force = null) => action(`window.chooseCaptureTarget(${JSON.stringify(pickerProjects(projects, tabs))}, ${JSON.stringify(error ?? '')}, ${JSON.stringify(agentId ?? null)}, ${JSON.stringify(recent)}, ${JSON.stringify(captureTargets?.view() ?? 'list')}, ${JSON.stringify(force)})`)
      // The stored files of the images last sent: a retry reuses them unless the marks changed meanwhile
      let stored = null
      while (available()) {
        const capture = await next
        if (!capture || !available()) return false
        // Esc or 취소 while main waits on the overlay: the page answers instead of closing itself, so no request
        // is left to fail as its frame goes away (that failure came before the window's close event)
        if (capture.action === 'close') {
          task.userClosed = true
          return false
        }
        if (capture.action === 'targets') {
          const found = await wait(Promise.all([captureProjects(listAgents(), repoFolders), Promise.resolve().then(paneMap).catch(() => null)]))
          if (!found || !available()) return false
          projects = found[0]
          tabs = cleanPaneMap(found[1])
          if (captureTargets) ({ projects, recent } = captureTargets.annotate(projects))
          targets = new Map(projects.flatMap(project => project.agents.map(agent => [agent.id, agent])))
          next = offer()
          continue
        }
        // The agents shown as a list or as their terminal panes: kept for the next picker
        if (capture.action === 'view') {
          if (capture.view === 'list' || capture.view === 'layout') captureTargets?.setView(capture.view)
          next = action('window.waitCaptureTarget()')
          continue
        }
        // A star in the picker: only a listed project, and the page goes on waiting where it was
        if (capture.action === 'favorite') {
          const project = projects.find(item => item.folder === capture.folder)
          if (project && typeof capture.on === 'boolean') {
            project.favorite = capture.on
            captureTargets?.favorite(project.folder, capture.on)
          }
          next = action('window.waitCaptureTarget()')
          continue
        }
        const shots = resolveShots(capture.shots, earlier.length, image.getSize())
        if (!shots || typeof capture.comment !== 'string') {
          outcome = 'invalid'
          return false
        }
        const cropOf = shot => shot.source === -1 ? image.crop(shot.region) : earlier[shot.source].crop
        const aboutAppOf = shot => shot.source === -1 ? regionAboutApp(shot.region) : earlier[shot.source].aboutApp === true
        // Each capture with the user's marks when the overlay drew any (checked against main's size), else main's crop
        const pictureOf = shot => {
          const size = shot.source === -1 ? shot.region : earlier[shot.source].crop.getSize()
          return markedImage(shot.image, size, nativeImage) ?? cropOf(shot)
        }
        if (capture.action === 'more') {
          if (shots.length >= MAX_SHOTS) {
            outcome = 'invalid'
            return false
          }
          run.captures = shots.map(shot => ({ crop: shot.dropped ? pictureOf(shot) : cropOf(shot), marks: shot.marks, aboutApp: aboutAppOf(shot) }))
          run.comment = capture.comment.slice(0, MAX_COMMENT)
          outcome = 'paused'
          return false
        }
        if (capture.action === 'copy') {
          // The clipboard holds one picture: several captures are copied stacked into one
          const pictures = shots.map(pictureOf)
          const picture = pictures.length === 1 ? pictures[0]
            : markedImage(capture.combined, stackLayout(pictures.map(item => item.getSize())), nativeImage)
              ?? composeStack(pictures, nativeImage)
          if (!picture) {
            // Never copy only some of the captures: say so and leave the overlay open
            next = action(`window.captureNotice(${JSON.stringify(TOO_BIG_TO_STACK)})`)
            continue
          }
          const contents = { 'image/png': new Blob([picture.toPNG()], { type: 'image/png' }) }
          if (capture.comment.trim()) contents['text/plain'] = capture.comment
          await wait(clipboard.write([new ClipboardItem(contents)]))
          if (!available()) return false
          outcome = 'done'
          return true
        }
        const newSession = capture.action === 'send-new'
        if (!newSession && capture.action !== 'send') return false
        const agent = targets.get(capture.agentId)
        let error = '선택한 에이전트를 찾을 수 없습니다.'
        let force = null
        // 강제로 보내기: only the token main issued for this agent's composer (checked again by the wake)
        const forceToken = !newSession && typeof capture.forceToken === 'string' && capture.forceToken.length === 36 ? capture.forceToken : undefined
        if (agent || newSession) {
          try {
            // Reuse the same files if the user retries. Keep them available to the CLI as long as
            // other chat attachments, including if the input was left in its composer.
            const key = JSON.stringify(shots.map(shot => [shot.source, shot.region, shot.image]))
            const attachments = () => {
              if (stored?.key !== key) stored = { key, attachments: shots.map(shot => storeAttachment(pictureOf(shot))) }
              return stored.attachments
            }
            const folder = projects.find(project => project.folder === capture.folder)?.folder
            const aboutApp = shots.some(aboutAppOf)
            const result = await wait(newSession
              ? sendNewCapture(capture.kind, folder, win, available, capture.comment, attachments, aboutApp)
              : sendCapture(agent, capture.comment, attachments, available, aboutApp, forceToken))
            if (!available()) return false
            if (result.ok) {
              const place = newSession ? folder : projects.find(item => item.agents.includes(agent))?.folder
              if (place) captureTargets?.remember(place, newSession ? result.agentId : agent.id)
              if (newSession) onSent({ id: result.agentId }, true)
              else onSent(agent)
              outcome = 'done'
              return true
            }
            error = result.cancelled ? '' : result.error
            if (result.forceToken && agent) force = { agentId: agent.id, token: result.forceToken }
          } catch {
            error = '캡처와 코멘트를 보내지 못했습니다. 다시 시도해 주세요.'
          }
        }
        if (!available()) return false
        next = offer(error, capture.agentId, force)
      }
      return false
    } catch (error) {
      // A request still pending when the user closes the overlay (Esc) fails as its frame goes away: not an error
      if (active === task && !task.userClosed && !task.window?.isDestroyed()) onError(error)
      return false
    } finally {
      clearTimeout(timer)
      endTask(task)
      if (session === run) {
        const keep = outcome === 'paused' || (outcome === 'closed' && !task.userClosed)
        if (keep && run.captures.length) void showChip(run)
        else clearSession()
      }
    }
  }

  return { start, cancel, cancelCapture, setTheme, pending: () => session?.captures.length ?? 0 }
}

module.exports = { createQuickCapture, createCaptureTargets, cleanTargetPrefs, cleanPaneMap, pickerProjects, pixelRegion, captureProjects, resolveShots, cleanMarks }
