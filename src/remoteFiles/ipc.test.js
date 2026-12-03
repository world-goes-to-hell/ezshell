import { describe, it, expect, vi } from 'vitest'
import { EventEmitter } from 'events'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { registerRemoteFileIpc } = require('./ipc.js')
const { createRemoteDocuments, MESSAGES } = require('./documents.js')
const { createFakeSftp } = require('../mcp/fakeSftp.testhelper.js')
const { createLocalRoots } = require('../localFiles/roots.js')
const { wordDocument } = require('../../e2e/support/documentFixture')

function fakeWindow(id) {
  const win = new EventEmitter()
  const sent = []
  let destroyed = false
  Object.assign(win, {
    webContents: { id, mainFrame: {}, send: (channel) => sent.push(channel) },
    sent,
    isDestroyed: () => destroyed,
    isMinimized: () => false,
    restore: () => {},
    focus: () => { win.focused = true },
    isFocused: () => Boolean(win.focused),
    flashFrame: (flag) => { win.flashing = flag },
    close: () => {
      const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
      win.emit('close', event)
      if (!event.defaultPrevented) { destroyed = true; win.emit('closed') }
    }
  })
  return win
}

function setup({ isLocked, waitForDetachedPage, fromMainWindow, resolveLocal, revealLocal, localFiles, openOfficeFile } = {}) {
  const handlers = new Map()
  const listeners = new Map()
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn), on: (channel, fn) => listeners.set(channel, fn) }
  const sftp = createFakeSftp({ '/etc': { type: 'dir' }, '/etc/a.conf': { type: 'file', data: 'a\n' }, '/etc/b.log': { type: 'file', data: 'b\n' } })
  const docs = createRemoteDocuments({ openSftp: async () => sftp, serverOf: () => null, backups: { root: 'unused', store: {} }, localFiles })
  const windows = []
  let nextId = 100
  const { closeViewWindows, openLocalFile } = registerRemoteFileIpc({
    ipcMain, docs, isLocked, fromMainWindow, resolveLocal, revealLocal, openOfficeFile, openFolder: async () => {},
    createWindow: atCursor => {
      const win = fakeWindow(nextId++)
      if (atCursor) win.filePageReady = waitForDetachedPage?.()
      windows.push(win)
      return win
    }
  })
  const invoke = (channel, senderId, request, subframe = false) => {
    const sender = windows.find(win => win.webContents.id === senderId)?.webContents ?? { id: senderId, mainFrame: {} }
    return handlers.get(channel)({ sender, senderFrame: subframe ? {} : sender.mainFrame }, request)
  }
  const send = (channel, senderId, request) => listeners.get(channel)({ sender: { id: senderId } }, request)
  return { invoke, send, windows, docs, closeViewWindows, openLocalFile }
}

const openRequest = { sessionId: 'tab-1', sessionName: 'dev', remotePath: '/etc/a.conf', mode: 'edit' }
const secondEdit = { ...openRequest, remotePath: '/etc/b.log' }
const draft = { editor: JSON.stringify({ doc: 'draft\n', selection: { ranges: [{ anchor: 2, head: 2 }], main: 0 } }), top: 0, left: 0, ending: 'lf' }

describe('file window IPC', () => {
  it('opens only a successfully previewed local Office file from its own primary frame', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'ezshell-office-preview-')))
    try {
      const file = join(root, 'notes.docx')
      writeFileSync(file, wordDocument())
      let locked = false
      const openOfficeFile = vi.fn(async () => '')
      const { invoke, windows, openLocalFile } = setup({ isLocked: () => locked, openOfficeFile,
        localFiles: { read: require('../localFiles/localRead.js') } })
      expect(openLocalFile(file, '이 PC')).toEqual({ ok: true })
      const owner = windows[0].webContents.id
      const { activeId: docId } = await invoke('remote-file-window-state', owner)
      const edit = (id, subframe) => invoke('remote-file-open-office-app', id, { docId, path: 'untrusted' }, subframe)
      expect(await edit(owner)).toMatchObject({ success: false })
      expect(await invoke('remote-file-load', owner, { docId }, true)).toMatchObject({ success: false })
      expect(await invoke('remote-file-load', owner, { docId })).toMatchObject({ success: true, kind: 'office', local: true })
      expect(await edit(owner + 1)).toMatchObject({ success: false })
      expect(await edit(owner, true)).toMatchObject({ success: false })
      expect(openOfficeFile).not.toHaveBeenCalled()
      expect(await edit(owner)).toEqual({ success: true })
      expect(openOfficeFile).toHaveBeenCalledExactlyOnceWith(file)
      locked = true
      expect(await edit(owner)).toMatchObject({ success: false })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('scopes project search and result opening to the active local document of its own frame', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'ezshell-editor-project-')))
    try {
      const project = join(root, 'service')
      mkdirSync(project)
      execFileSync('git', ['init', '-q'], { cwd: project, windowsHide: true })
      for (const file of ['alpha.yml', 'beta.yml']) writeFileSync(join(project, file), file)
      writeFileSync(join(root, 'outside.yml'), 'outside the service')
      let locked = false
      let hasTerminal = true
      const revealLocal = vi.fn()
      const openOfficeFile = vi.fn(async () => '')
      const roots = createLocalRoots({ knownFolders: () => hasTerminal ? [root] : [], repoFolders: async () => [] })
      const { invoke, windows, closeViewWindows } = setup({ isLocked: () => locked, fromMainWindow: event => event.sender.id === 1,
        resolveLocal: roots.resolveInside, revealLocal, openOfficeFile, localFiles: {} })
      const open = (owner, scope, relative, line) => invoke('local-file-open', owner, { root: scope, path: relative, mode: 'edit', line })
      expect(await open(1, root, 'service/alpha.yml')).toEqual({ success: true })
      const owner = windows[0].webContents.id
      const { activeId } = await invoke('remote-file-window-state', owner)
      hasTerminal = false
      const scope = { docId: activeId }
      expect(await invoke('remote-file-project-root', owner, activeId)).toEqual({ success: true, root: project })
      expect(await invoke('remote-file-project-root', owner, activeId, true)).toMatchObject({ success: false })
      expect(await invoke('remote-file-project-root', 1, activeId)).toMatchObject({ success: false })
      expect(await open(owner, scope, '../outside.yml')).toMatchObject({ success: false })
      expect(await open(owner, scope, '.git/config')).toMatchObject({ success: false })
      expect(await invoke('local-file-reveal', owner, { root: scope, path: 'beta.yml' })).toEqual({ success: true })
      expect(revealLocal).toHaveBeenCalledExactlyOnceWith(join(project, 'beta.yml'))
      expect(await invoke('local-file-open-default', owner, { root: scope, path: 'beta.yml' })).toEqual({ success: true })
      expect(openOfficeFile).toHaveBeenCalledExactlyOnceWith(join(project, 'beta.yml'))
      expect(await open(owner, scope, 'beta.yml', 42)).toEqual({ success: true })
      const state = await invoke('remote-file-window-state', owner)
      expect(state.tabs.find(tab => tab.docId === state.activeId)?.hint.line).toBe(42)
      expect(await invoke('remote-file-project-root', owner, activeId)).toMatchObject({ success: false })
      expect(await invoke('local-file-open-default', owner, { root: scope, path: 'beta.yml' })).toMatchObject({ success: false })
      locked = true
      closeViewWindows()
      expect(windows[0].sent).toContain('remote-file-project-locked')
      expect(await invoke('remote-file-project-root', owner, state.activeId)).toMatchObject({ success: false })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('opens a project document with its associated app only from an authorized primary frame', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'ezshell-open-associated-')))
    try {
      const name = '요구사항 정리.xlsx'
      const file = join(root, name)
      writeFileSync(file, 'test document')
      writeFileSync(join(root, 'tool.exe'), 'not an associated document')
      const roots = createLocalRoots({ knownFolders: () => [root], repoFolders: async () => [] })
      let locked = false
      const openOfficeFile = vi.fn(async () => '')
      const { invoke } = setup({ fromMainWindow: event => event.sender.id === 1, resolveLocal: roots.resolveInside,
        isLocked: () => locked, openOfficeFile })
      const open = (owner, path = name, subframe = false) => invoke('local-file-open-default', owner, { root, path }, subframe)
      expect(await open(2)).toMatchObject({ success: false })
      expect(await open(1, name, true)).toMatchObject({ success: false })
      expect(await open(1, '../outside.xlsx')).toMatchObject({ success: false })
      expect(await open(1, 'tool.exe')).toMatchObject({ success: false })
      expect(openOfficeFile).not.toHaveBeenCalled()
      expect(await open(1)).toEqual({ success: true })
      expect(openOfficeFile).toHaveBeenCalledExactlyOnceWith(file)
      locked = true
      expect(await open(1)).toMatchObject({ success: false })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reveals only an existing workspace file from the unlocked main window', async () => {
    const localFile = fileURLToPath(import.meta.url)
    const root = dirname(localFile)
    const request = { root, path: basename(localFile) }
    const roots = createLocalRoots({ knownFolders: () => [root], repoFolders: async () => [] })
    const revealed = []
    let locked = false
    const { invoke, windows } = setup({
      isLocked: () => locked,
      fromMainWindow: event => event.sender.id === 1,
      resolveLocal: roots.resolveInside,
      revealLocal: file => revealed.push(file)
    })
    expect(await invoke('local-file-reveal', 1, request)).toEqual({ success: true })
    expect(await invoke('local-file-reveal', 2, request)).toMatchObject({ success: false })
    expect(await invoke('local-file-reveal', 1, { root, path: '../localFiles/roots.js' })).toMatchObject({ success: false })
    expect(await invoke('local-file-reveal', 1, { root, path: '.' })).toMatchObject({ success: false })
    locked = true
    expect(await invoke('local-file-reveal', 1, request)).toMatchObject({ success: false })
    expect(revealed).toEqual([(await roots.resolveInside(root, request.path)).path])
    expect(windows).toHaveLength(0)
  })

  it('reveals a folder below the workspace root, not the root itself', async () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const root = dirname(here)
    const roots = createLocalRoots({ knownFolders: () => [root], repoFolders: async () => [] })
    const revealed = []
    const { invoke } = setup({
      fromMainWindow: event => event.sender.id === 1,
      resolveLocal: roots.resolveInside,
      revealLocal: file => revealed.push(file)
    })
    expect(await invoke('local-file-reveal', 1, { root, path: basename(here) })).toEqual({ success: true })
    expect(await invoke('local-file-reveal', 1, { root, path: '.' })).toMatchObject({ success: false })
    expect(await invoke('local-file-reveal', 1, { root, path: '' })).toMatchObject({ success: false })
    expect(revealed).toEqual([(await roots.resolveInside(root, basename(here))).path])
  })

  it('follows a log only while the app is unlocked', async () => {
    let locked = false
    const { invoke, windows, docs } = setup({ isLocked: () => locked })
    const request = { ...openRequest, remotePath: '/etc/b.log', mode: 'tail' }
    await invoke('remote-file-open', 1, request)
    const { docId } = docs.register(request)
    const owner = windows[0].webContents.id
    const { follow } = await invoke('remote-file-load', owner, { docId })
    expect(await invoke('remote-file-tail', owner, { docId, ...follow })).toMatchObject({ success: true, status: 'same' })
    locked = true
    expect(await invoke('remote-file-tail', owner, { docId, ...follow })).toMatchObject({ success: false })
    expect(await invoke('remote-file-load', owner, { docId })).toMatchObject({ success: false })
    expect(await invoke('remote-file-open', 1, { ...request, remotePath: '/etc/a.conf' })).toMatchObject({ success: false })
  })

  it('closes the windows that only look at a file when the app locks, and keeps edit windows', async () => {
    const { invoke, windows, closeViewWindows } = setup()
    await invoke('remote-file-open', 1, openRequest)
    await invoke('remote-file-open', 1, { ...openRequest, remotePath: '/etc/b.log', mode: 'tail' })
    await invoke('remote-file-open', 1, { ...openRequest, mode: 'preview' })
    closeViewWindows()
    expect(windows.map(win => win.isDestroyed())).toEqual([false, true, true])
  })

  it('flashes a background window for a new error, and stops when it gets focus', async () => {
    const { invoke, send, windows, docs } = setup()
    const request = { ...openRequest, remotePath: '/etc/b.log', mode: 'tail' }
    await invoke('remote-file-open', 1, request)
    const { docId } = docs.register(request)
    const win = windows[0]
    send('remote-file-attention', 999, { docId })
    expect(win.flashing).toBeUndefined()
    send('remote-file-attention', win.webContents.id, { docId })
    expect(win.flashing).toBe(true)
    win.emit('focus')
    expect(win.flashing).toBe(false)
  })

  it('opens editors in the same window and selects an existing tab when reopened', async () => {
    const { invoke, windows, docs } = setup()
    expect(await invoke('remote-file-open', 1, openRequest)).toEqual({ success: true, existing: false })
    expect(await invoke('remote-file-open', 1, secondEdit)).toEqual({ success: true, existing: false })
    expect(await invoke('remote-file-open', 1, openRequest)).toEqual({ success: true, existing: true })
    expect(windows).toHaveLength(1)
    expect(windows[0].focused).toBe(true)
    expect(await invoke('remote-file-window-state', windows[0].webContents.id)).toMatchObject({
      tabbed: true, activeId: docs.register(openRequest).docId,
      tabs: [{ path: '/etc/a.conf' }, { path: '/etc/b.log' }]
    })
  })

  it('moves the existing edit and draft to its new owner, keeping the other tab open', async () => {
    const { invoke, send, windows, docs } = setup()
    await invoke('remote-file-open', 1, openRequest)
    await invoke('remote-file-open', 1, secondEdit)
    const { docId } = docs.register(openRequest)
    const owner = windows[0].webContents.id
    await invoke('remote-file-load', owner, { docId })
    send('remote-file-dirty', owner, { docId, isDirty: true })
    expect(await invoke('remote-file-detach', 1, { docId, draft })).toMatchObject({ success: false })
    expect(await invoke('remote-file-detach', owner, { docId, draft })).toMatchObject({ success: true })
    const destination = windows[1].webContents.id
    expect(await invoke('remote-file-load', owner, { docId })).toMatchObject({ success: false })
    expect(await invoke('remote-file-load', destination, { docId })).toMatchObject({ success: true, content: 'a\n', draft })
    expect(await invoke('remote-file-window-state', owner)).toMatchObject({ tabs: [{ path: '/etc/b.log' }] })
    expect(await invoke('remote-file-window-state', destination)).toMatchObject({ tabs: [{ docId, dirty: true }] })
    expect(await invoke('remote-file-open', 1, openRequest)).toMatchObject({ success: true, existing: true })
    expect(windows).toHaveLength(2)
    expect(windows[1].focused).toBe(true)
  })

  it('keeps the source tab when the new window fails to load', async () => {
    const { invoke, windows, docs } = setup({ waitForDetachedPage: async () => { throw new Error('Window load failed') } })
    await invoke('remote-file-open', 1, openRequest)
    const { docId } = docs.register(openRequest)
    const owner = windows[0].webContents.id
    await invoke('remote-file-load', owner, { docId })
    expect(await invoke('remote-file-detach', owner, { docId, draft })).toMatchObject({ success: false })
    expect(windows[1].isDestroyed()).toBe(true)
    expect(await invoke('remote-file-window-state', owner)).toMatchObject({ activeId: docId, tabs: [{ docId }] })
  })

  it('refuses another window asking for the document', async () => {
    const { invoke, windows, docs } = setup()
    await invoke('remote-file-open', 1, openRequest)
    const { docId } = docs.register(openRequest)
    expect(await invoke('remote-file-load', 1, { docId })).toEqual({ success: false, error: MESSAGES.gone })
    const own = await invoke('remote-file-load', windows[0].webContents.id, { docId })
    expect(own).toMatchObject({ success: true, content: 'a\n' })
  })

  it('holds a window with unsaved changes until the user chooses to close it', async () => {
    const { invoke, send, windows, docs } = setup()
    await invoke('remote-file-open', 1, openRequest)
    const { docId } = docs.register(openRequest)
    const win = windows[0]
    send('remote-file-dirty', 999, { docId, isDirty: true })
    win.close()
    expect(win.isDestroyed()).toBe(true)

    await invoke('remote-file-open', 1, openRequest)
    const second = windows[1]
    const { docId: secondId } = docs.register(openRequest)
    send('remote-file-dirty', second.webContents.id, { docId: secondId, isDirty: true })
    second.close()
    expect(second.isDestroyed()).toBe(false)
    expect(second.sent.at(-1)).toBe('remote-file-close-requested')
    await invoke('remote-file-close', 1, { docId: secondId })
    expect(second.isDestroyed()).toBe(false)
    expect(await invoke('remote-file-close', second.webContents.id, { docId: secondId })).toMatchObject({ needsConfirmation: true })
    expect(second.isDestroyed()).toBe(false)
    await invoke('remote-file-close-window', second.webContents.id, { discardIds: [secondId] })
    expect(second.isDestroyed()).toBe(true)
    expect(docs.find(secondId)).toBeNull()
  })

  it('closes a single tab after confirmation and keeps the other file open', async () => {
    const { invoke, send, windows, docs } = setup()
    await invoke('remote-file-open', 1, openRequest)
    await invoke('remote-file-open', 1, secondEdit)
    const { docId } = docs.register(secondEdit)
    const win = windows[0]
    const owner = win.webContents.id
    send('remote-file-dirty', owner, { docId, isDirty: true })
    expect(await invoke('remote-file-close', owner, { docId })).toMatchObject({ needsConfirmation: true })
    expect(await invoke('remote-file-close', owner, { docId, discard: true })).toMatchObject({ needsConfirmation: false })
    expect(win.isDestroyed()).toBe(false)
    expect(docs.find(docId)).toBeNull()
    expect(await invoke('remote-file-window-state', owner)).toMatchObject({
      activeId: docs.register(openRequest).docId, tabs: [{ path: '/etc/a.conf' }]
    })
  })

  it('rejects requests that are not a server path or mode', async () => {
    const { invoke } = setup()
    expect((await invoke('remote-file-open', 1, { ...openRequest, remotePath: 'relative' })).success).toBe(false)
    expect((await invoke('remote-file-open', 1, { ...openRequest, mode: 'write' })).success).toBe(false)
  })
})
