// IPC of the server file windows (edit / preview). Every request names its document and is answered
// only for the window that document was opened in (documents.js checks the sender's id).
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS and free of Electron imports.
const { stat } = require('node:fs/promises')
const path = require('node:path')
const { userMessage, DocumentError } = require('./documents.js')
const { repoTop } = require('../localFiles/git.js')
const { realDirectory, resolveInsideRoot, sameOrInside } = require('../localFiles/roots.js')
const { resolveLocalPreviewPath } = require('../agentChat/localPreview.js')

const LOCKED_MESSAGE = '앱이 잠겨 있습니다.'
// Shell open can execute programs and shortcuts instead of opening them in an associated viewer.
const RUNNABLE_FILE = /\.(?:exe|com|bat|cmd|msi|msp|scr|pif|cpl|lnk|url|scf|hta|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|sct|reg|application|appref-ms|msc|jar|desktop|command|tool|sh|bash|zsh|py|pyw|pl|rb)$/i

/**
 * `createWindow(atCursor?)` makes a file BrowserWindow. `openFolder(dir)` shows a folder
 * on this PC (made first when missing). `isLocked()` is true while the app is locked: logs are not
 * followed then. Returns `closeViewWindows()`, which main calls when the app locks.
 */
function registerRemoteFileIpc({ ipcMain, docs, createWindow, openFolder, isLocked = () => false, fromMainWindow = () => false, isKnownContainer = () => false, resolveLocal = null, revealLocal = null, openOfficeFile = null }) {
  const fileWindows = new Map()
  const dirty = new Set()
  const moving = new Set()
  const projectRoots = new WeakMap()
  let workspace = null
  let hintSequence = 0

  const answer = (work) => async (event, request) => {
    try {
      return { success: true, ...(await work(event.sender.id, request || {}, event)) }
    } catch (err) {
      return { success: false, error: userMessage(err) }
    }
  }

  function showWindow(win) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }

  /** Nothing about a server file is read or shown while the app is locked. */
  const refuseWhileLocked = () => {
    if (isLocked()) throw new DocumentError(LOCKED_MESSAGE)
  }

  function snapshot(state) {
    return {
      revision: state.revision,
      tabbed: state.tabbed,
      activeId: state.activeId,
      tabs: state.ids.map(docId => {
        const doc = docs.find(docId)
        return { docId, path: doc.requestedPath, local: Boolean(doc.local), projectSearch: Boolean(doc.local && doc.mode === 'edit'),
          dirty: dirty.has(docId), hint: state.hints.get(docId) }
      })
    }
  }

  function publish(state) {
    state.revision++
    if (!state.win.isDestroyed()) state.win.webContents.send('remote-file-window-changed', snapshot(state))
  }

  function createFileWindow(tabbed, atCursor) {
    const win = createWindow(atCursor)
    const ownerId = win.webContents.id
    const state = { win, ownerId, ids: [], activeId: null, tabbed, revision: 0, hints: new Map(), draft: null, discard: new Set() }
    fileWindows.set(ownerId, state)
    win.on('close', (event) => {
      const unsaved = state.ids.filter(docId => dirty.has(docId) && !state.discard.has(docId))
      state.discard.clear()
      if (!unsaved.length && !state.ids.some(docId => moving.has(docId))) return
      event.preventDefault()
      if (unsaved.length) win.webContents.send('remote-file-close-requested', unsaved)
    })
    // Flashing for a new error (remote-file-attention) stops once the user looks at the window
    win.on('focus', () => win.flashFrame(false))
    win.on('closed', () => {
      if (workspace === state) workspace = null
      fileWindows.delete(ownerId)
      for (const docId of state.ids) {
        dirty.delete(docId)
        docs.close(docId)
      }
    })
    return state
  }

  function attachTo(state, docId) {
    state.ids.push(docId)
    state.activeId = docId
    docs.attach(docId, state.ownerId)
  }

  function removeFrom(state, docId) {
    const index = state.ids.indexOf(docId)
    state.ids.splice(index, 1)
    state.hints.delete(docId)
    if (state.activeId === docId) state.activeId = state.ids[Math.min(index, state.ids.length - 1)] ?? null
    if (state.ids.length) publish(state)
    else state.win.close()
  }

  function ownedWindow(ownerId, docId) {
    const state = fileWindows.get(ownerId)
    if (!state || !state.ids.includes(docId) || docs.find(docId)?.ownerId !== ownerId) {
      throw new DocumentError('이 창에서 열린 파일이 아닙니다.')
    }
    return state
  }

  function activeLocalFile(event, docId) {
    const state = fileWindows.get(event.sender.id)
    if (isLocked() || !state || state.win.webContents !== event.sender || !event.senderFrame || event.senderFrame !== event.sender.mainFrame ||
      typeof docId !== 'string' || state.activeId !== docId || moving.has(docId)) return null
    const doc = docs.find(docId)
    return doc?.ownerId === state.ownerId && doc.mode === 'edit' ? doc.local ?? null : null
  }

  async function localProjectOf(event, docId, refresh = false) {
    refuseWhileLocked()
    const local = activeLocalFile(event, docId)
    if (!local) throw new DocumentError('이 창에서 편집 중인 로컬 파일을 확인해 주세요.')
    // Narrow a parent workspace to this file's worktree. A document never grants access above its original root.
    const base = await realDirectory(local.root)
    if (path.relative(local.root, base)) throw new DocumentError('프로젝트 폴더가 바뀌었습니다. 파일을 다시 열어 주세요.')
    if (refresh || !projectRoots.has(local)) {
      const detect = async () => {
        const parent = path.dirname(local.path)
        const directory = await realDirectory(parent).catch(() => null)
        if (!directory || path.relative(parent, directory) || !sameOrInside(base, directory)) return base
        const repo = await repoTop(directory)
        const canonical = repo && await realDirectory(repo).catch(() => null)
        return canonical && sameOrInside(base, canonical) && sameOrInside(canonical, directory) ? canonical : base
      }
      projectRoots.set(local, detect())
    }
    const root = await projectRoots.get(local)
    const currentRoot = await realDirectory(root)
    if (path.relative(root, currentRoot) || activeLocalFile(event, docId) !== local) {
      throw new DocumentError('프로젝트 폴더가 바뀌었습니다. 파일을 다시 열어 주세요.')
    }
    return root
  }

  ipcMain.handle('remote-file-project-root', async (event, docId) => {
    try { return { success: true, root: await localProjectOf(event, docId, true) } }
    catch (err) { return { success: false, error: userMessage(err) } }
  })

  const windowOf = docId => fileWindows.get(docs.find(docId)?.ownerId)

  function openWindowFor({ docId }, hint) {
    const existing = windowOf(docId)
    if (existing && !existing.win.isDestroyed()) {
      existing.activeId = docId
      if (hint) existing.hints.set(docId, { ...hint, sequence: ++hintSequence })
      publish(existing)
      showWindow(existing.win)
      return { existing: true }
    }
    const tabbed = docs.find(docId).mode === 'edit'
    let state
    try {
      state = tabbed ? (workspace ??= createFileWindow(true)) : createFileWindow(false)
    } catch (err) {
      docs.close(docId)
      throw err
    }
    const wasOpen = state.ids.length > 0
    attachTo(state, docId)
    if (hint) state.hints.set(docId, { ...hint, sequence: ++hintSequence })
    publish(state)
    if (wasOpen) showWindow(state.win)
    return { existing: false }
  }

  ipcMain.handle('remote-file-window-state', answer(senderId => {
    const state = fileWindows.get(senderId)
    return state ? snapshot(state) : { revision: 0, tabbed: false, activeId: null, tabs: [] }
  }))

  ipcMain.handle('remote-file-activate', answer((senderId, { docId }) => {
    const state = ownedWindow(senderId, docId)
    state.activeId = docId
    publish(state)
  }))

  ipcMain.handle('remote-file-detach', answer(async (senderId, { docId, draft }) => {
    refuseWhileLocked()
    const source = ownedWindow(senderId, docId)
    if (!source.tabbed || moving.has(docId) || !docs.canMoveEdit(senderId, docId)) {
      throw new DocumentError('파일이 준비된 뒤 다시 시도해 주세요.')
    }
    if (!validDraft(draft)) {
      throw new DocumentError('현재 편집 상태를 새 창으로 옮길 수 없습니다.')
    }
    moving.add(docId)
    let destination
    try {
      destination = createFileWindow(false, true)
      await destination.win.filePageReady
      refuseWhileLocked()
      ownedWindow(senderId, docId)
      if (destination.win.isDestroyed() || !docs.canMoveEdit(senderId, docId)) throw new DocumentError('파일을 새 창으로 옮기지 못했습니다.')
      destination.draft = { editor: draft.editor, top: draft.top, left: draft.left, ending: draft.ending }
      attachTo(destination, docId)
    } catch (err) {
      if (destination && !destination.win.isDestroyed()) destination.win.close()
      throw err
    } finally {
      moving.delete(docId)
    }
    removeFrom(source, docId)
    publish(destination)
    destination.win.show?.()
  }))

  ipcMain.handle('remote-file-open', answer((senderId, { sessionId, sessionName, remotePath, mode }) => {
    refuseWhileLocked()
    return openWindowFor(docs.register({ sessionId, sessionName, remotePath, mode }))
  }))

  // A container's log in the same kind of window (the container panel's 로그). Only the main window
  // may ask, and only for a container that was in the list it was just shown: the name becomes
  // part of a command line on the server.
  ipcMain.handle('container-log-open', async (event, request) => {
    try {
      const { sessionId, sessionName, name } = request || {}
      if (!fromMainWindow(event)) throw new DocumentError('본창에서만 열 수 있습니다.')
      refuseWhileLocked()
      if (typeof sessionId !== 'string' || typeof name !== 'string' || !isKnownContainer(sessionId, name)) {
        throw new DocumentError('목록을 새로고침한 뒤 다시 열어 주세요.')
      }
      openWindowFor(docs.registerContainerLog({ sessionId, sessionName, container: name }))
      return { success: true }
    } catch (err) {
      return { success: false, error: userMessage(err) }
    }
  })

  // A file on this PC from the workspace panel. Only the main window may ask; main checks the folder
  // (an open local shell's folder or its repository) and that the path stays inside it (localFiles/roots.js).
  async function resolveWorkspaceFile(event, root, relative) {
    if (!fromMainWindow(event) || !resolveLocal) throw new DocumentError('본창에서만 열 수 있습니다.')
    refuseWhileLocked()
    const found = await resolveLocal(root, relative)
    refuseWhileLocked()
    return found
  }

  const scopeDocument = root => root && typeof root === 'object' ? root.docId : undefined

  async function resolveSearchFile(event, root, relative) {
    const docId = scopeDocument(root)
    if (docId === undefined) return resolveWorkspaceFile(event, root, relative)
    const found = await resolveInsideRoot(await localProjectOf(event, docId), relative)
    if (!activeLocalFile(event, docId)) throw new DocumentError('이 창에서 편집 중인 로컬 파일을 확인해 주세요.')
    return found
  }

  function checkLocalActionWindow(event, root) {
    refuseWhileLocked()
    const docId = scopeDocument(root)
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame ||
      (docId === undefined ? !fromMainWindow(event) : !activeLocalFile(event, docId))) {
      throw new DocumentError('프로젝트 검색을 연 창에서 다시 시도해 주세요.')
    }
  }

  ipcMain.handle('local-file-open', async (event, request) => {
    try {
      const { root, path: relative, mode, label, compareHead, line } = request || {}
      const found = await resolveSearchFile(event, root, relative)
      // 프로젝트 검색's content results open at their line (docs/plan/2026-11-26-project-search.md)
      const revealLine = Number.isSafeInteger(line) && line > 0 && compareHead !== true ? line : null
      const registered = docs.registerLocal({ root: found.root, path: found.path, label, mode, compareHead: compareHead === true, ...(revealLine ? { revealLine } : {}) })
      openWindowFor(registered, compareHead === true ? { compareHead: true } : revealLine ? { line: revealLine } : undefined)
      return { success: true }
    } catch (err) {
      return { success: false, error: userMessage(err) }
    }
  })

  ipcMain.handle('local-file-reveal', async (event, request) => {
    try {
      const { root, path: relative } = request || {}
      checkLocalActionWindow(event, root)
      const found = await resolveSearchFile(event, root, relative)
      // A file, or a folder below the root (the root itself is the panel's own folder)
      const info = await stat(found.path)
      const revealable = info.isFile() || (info.isDirectory() && found.relative !== '')
      if (!revealLocal || !revealable) throw new DocumentError('파일이나 폴더를 찾을 수 없습니다.')
      checkLocalActionWindow(event, root)
      revealLocal(found.path)
      return { success: true }
    } catch (err) {
      return { success: false, error: userMessage(err) }
    }
  })

  ipcMain.handle('local-file-open-default', answer(async (_, { root, path: relative }, event) => {
    checkLocalActionWindow(event, root)
    const found = await resolveSearchFile(event, root, relative)
    const info = await stat(found.path)
    if (!openOfficeFile || !info.isFile()) throw new DocumentError('파일을 찾을 수 없습니다.')
    if (RUNNABLE_FILE.test(found.path.trimEnd())) throw new DocumentError('실행 파일이나 바로 가기는 파일 탐색기에서 열어 주세요.')
    checkLocalActionWindow(event, root)
    if (await openOfficeFile(found.path)) throw new DocumentError('연결된 기본 프로그램에서 파일을 열지 못했습니다.')
  }))

  ipcMain.handle('remote-file-load', answer(async (senderId, { docId }, event) => {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
      throw new DocumentError('파일 창의 주 화면에서만 문서를 읽을 수 있습니다.')
    }
    refuseWhileLocked()
    const state = fileWindows.get(senderId)
    if (state?.draft && state.ids.includes(docId)) return { ...docs.resumeEdit(senderId, docId), draft: state.draft }
    const file = await docs.load(senderId, docId)
    refuseWhileLocked()
    return file
  }))
  ipcMain.handle('remote-file-open-office-app', async (event, request) => {
    const docId = request?.docId
    const activeDocument = () => {
      const state = fileWindows.get(event.sender.id)
      if (typeof docId !== 'string' || isLocked() || !openOfficeFile || !state || state.win.webContents !== event.sender ||
        !event.senderFrame || event.senderFrame !== event.sender.mainFrame || state.activeId !== docId) return null
      const doc = docs.find(docId)
      return doc?.ownerId === state.ownerId && doc.officePreviewed ? doc : null
    }
    try {
      const doc = activeDocument()
      if (!doc) throw new DocumentError('이 창에서 미리 보고 있는 로컬 문서를 확인해 주세요.')
      const found = await resolveLocalPreviewPath(doc.local.path)
      if (!found.stat.isFile() || path.relative(doc.local.path, found.path) || activeDocument()?.local !== doc.local) {
        throw new DocumentError('문서 위치가 바뀌었습니다. 파일을 다시 열어 주세요.')
      }
      if (await openOfficeFile(found.path)) throw new DocumentError('연결된 문서 앱에서 파일을 열지 못했습니다.')
      return { success: true }
    } catch (err) {
      return { success: false, error: userMessage(err) }
    }
  })
  ipcMain.on('remote-file-draft-restored', (event, { docId } = {}) => {
    const state = fileWindows.get(event.sender.id)
    if (state?.ids.includes(docId)) state.draft = null
  })
  // A placeholder's definitions (`${NAME}`): the window sends the name, then opens a result by its key
  ipcMain.handle('remote-file-find-definitions', answer((senderId, { docId, name }) => {
    refuseWhileLocked()
    return docs.findDefinitions(senderId, docId, name)
  }))
  ipcMain.handle('remote-file-open-definition', answer((senderId, { docId, key }) => {
    refuseWhileLocked()
    const { registered, line } = docs.openDefinition(senderId, docId, key)
    openWindowFor(registered, { line })
    return {}
  }))
  ipcMain.handle('remote-file-tail', answer((senderId, { docId, generation, cursor }) => {
    refuseWhileLocked()
    return docs.tail(senderId, docId, { generation, cursor })
  }))
  ipcMain.handle('remote-file-review', answer((senderId, { docId, content }) => docs.review(senderId, docId, content)))
  ipcMain.handle('remote-file-save', answer((senderId, { docId, content, token }) => docs.save(senderId, docId, content, token)))
  ipcMain.handle('remote-file-backups', answer((senderId, { docId }) => docs.listBackups(senderId, docId)))
  ipcMain.handle('remote-file-read-backup', answer((senderId, { docId, name }) => docs.readBackup(senderId, docId, name)))
  ipcMain.handle('remote-file-server-backups', answer((senderId, { docId }) => docs.listServerBackups(senderId, docId)))
  ipcMain.handle('remote-file-read-server-backup', answer((senderId, { docId, name }) => docs.readServerBackup(senderId, docId, name)))
  ipcMain.handle('remote-file-open-backup-folder', answer(async (senderId, { docId }) => {
    await openFolder(docs.backupFolder(senderId, docId))
    return {}
  }))

  ipcMain.on('remote-file-dirty', (event, { docId, isDirty } = {}) => {
    const doc = docs.find(docId)
    const state = fileWindows.get(event.sender.id)
    if (doc?.mode !== 'edit' || doc.ownerId !== event.sender.id || !state || dirty.has(docId) === Boolean(isDirty)) return
    if (isDirty) dirty.add(docId)
    else dirty.delete(docId)
    publish(state)
  })

  /** A followed log printed an error while its window is in the background: flash it in the taskbar (nothing goes to the notification centre). */
  ipcMain.on('remote-file-attention', (event, { docId } = {}) => {
    const doc = docs.find(docId)
    const win = windowOf(docId)?.win
    if (!doc || doc.ownerId !== event.sender.id || !win || win.isDestroyed() || win.isFocused()) return
    win.flashFrame(true)
  })

  ipcMain.handle('remote-file-close', answer((senderId, { docId, discard }) => {
    const state = ownedWindow(senderId, docId)
    if (moving.has(docId)) throw new DocumentError('파일을 새 창으로 옮기는 중입니다.')
    if (dirty.has(docId) && discard !== true) return { needsConfirmation: true }
    dirty.delete(docId)
    docs.close(docId)
    removeFrom(state, docId)
    return { needsConfirmation: false }
  }))

  ipcMain.handle('remote-file-close-window', answer((senderId, { discardIds }) => {
    const state = fileWindows.get(senderId)
    if (!state || !Array.isArray(discardIds)) return
    state.discard = new Set(state.ids.filter(docId => discardIds.includes(docId)))
    state.win.close()
  }))

  /**
   * The app locked: close the windows that only look at a file (preview, followed log), so nothing
   * keeps showing or updating behind the lock screen. Edit windows stay: they may hold unsaved text.
   */
  function closeViewWindows() {
    for (const { ids, win } of fileWindows.values()) {
      if (win.isDestroyed()) continue
      if (ids.some(docId => docs.find(docId)?.mode !== 'edit')) win.close()
      else win.webContents.send('remote-file-project-locked')
    }
  }

  /** Unsaved edits hold an update's restart until the user decides. */
  const unsavedEditCount = () => dirty.size

  /**
   * A local file selected in Explorer or in an agent's answer. The caller validates and resolves it.
   * Text opens in the editor unless `previewText` is set. Images and PDFs open in the preview.
   */
  /** `line`: open at that line (a new window reads it; an open one is told, as for a definition) */
  function openLocalFile(realPath, label, { line, previewText = false } = {}) {
    try {
      refuseWhileLocked()
      const revealLine = Number.isInteger(line) && line > 0 ? line : null
      const registered = docs.registerLocal({ root: path.dirname(realPath), path: realPath, label, mode: 'preview', revealLine, previewText })
      openWindowFor(registered, revealLine ? { line: revealLine } : undefined)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: userMessage(err) }
    }
  }

  function openLocalEditor(source) {
    refuseWhileLocked()
    openWindowFor(docs.registerLocal({ root: source.root, path: source.path, label: path.basename(source.relative), mode: 'edit' }))
  }

  return { closeViewWindows, unsavedEditCount, openLocalFile, openLocalEditor,
    owns: event => fileWindows.get(event.sender.id)?.win.webContents === event.sender,
    editorProjects: { allows: activeLocalFile, rootOf: localProjectOf } }
}

function validDraft(draft) {
  return Boolean(draft && typeof draft.editor === 'string' && draft.editor.length <= 32 * 1024 * 1024
    && Number.isFinite(draft.top) && Number.isFinite(draft.left)
    && ['lf', 'crlf', 'mixed', 'none'].includes(draft.ending))
}

module.exports = { registerRemoteFileIpc }
