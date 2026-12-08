import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { registerWorkOverviewIpc } from './workOverview.js'

const home = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
const other = { workArea: { x: -1600, y: 0, width: 1600, height: 860 } }
const point = { x: -800, y: 500 }
const state = {
  sections: [{ worktrees: [{ entries: [{ id: 'agent-1' }] }] }],
  theme: {}
}

function createWindow() {
  let destroyed = false
  const webContents = Object.assign(new EventEmitter(), { isDestroyed: () => destroyed, mainFrame: {}, send: vi.fn() })
  return Object.assign(new EventEmitter(), {
    webContents, isDestroyed: () => destroyed,
    isMinimized: () => false, isVisible: () => true,
    destroy() { destroyed = true; this.emit('closed') },
    setBounds: vi.fn(), setFullScreen: vi.fn(), hide: vi.fn(), show: vi.fn(), focus: vi.fn()
  })
}

function setup() {
  const handlers = new Map()
  const ipcMain = { handle: (name, handler) => handlers.set(name, handler), on: (name, handler) => handlers.set(name, handler) }
  const owner = createWindow()
  const overlay = createWindow()
  const BrowserWindow = vi.fn(function () { return overlay })
  const isLocked = vi.fn(() => false)
  const focusWindow = vi.fn()
  const loadPage = vi.fn(async () => {})
  const api = registerWorkOverviewIpc({ ipcMain, BrowserWindow, getWindow: () => owner,
    getDisplay: target => target ? other : home, isLocked, loadPage, focusWindow })
  const event = win => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame })
  const call = (name, win, ...args) => handlers.get('work-overview-' + name)(event(win), ...args)
  const open = async (target = point) => {
    api.open(target)
    await Promise.resolve()
    return owner.webContents.send.mock.calls.filter(([channel]) => channel === 'work-overview-request').at(-1)?.[1]
  }
  return { api, owner, overlay, BrowserWindow, isLocked, loadPage, focusWindow, call, open }
}

describe('external work overview shortcut', () => {
  it('opens only the separate overlay on the foreground monitor, after its content is ready', async () => {
    const { api, owner, overlay, BrowserWindow, focusWindow, call, open, loadPage } = setup()
    api.prepare()
    const id = await open()
    expect(BrowserWindow).toHaveBeenCalledOnce()
    expect(loadPage).toHaveBeenCalledOnce()
    expect(overlay.setBounds).toHaveBeenCalledWith(other.workArea)
    call('publish', owner, id, state)
    expect(overlay.webContents.send).toHaveBeenCalledWith('work-overview-state', { id, ...state })
    expect(overlay.show).not.toHaveBeenCalled()
    call('painted', overlay, id)
    expect(overlay.show).toHaveBeenCalledOnce()
    expect(focusWindow).toHaveBeenCalledWith(overlay)
    expect(owner.show).not.toHaveBeenCalled()
    expect(owner.focus).not.toHaveBeenCalled()
    expect(owner.setBounds).not.toHaveBeenCalled()
    expect(owner.setFullScreen).not.toHaveBeenCalled()
    call('dismiss', overlay, id)
    expect(overlay.hide).toHaveBeenCalledOnce()
    expect(owner.webContents.send).toHaveBeenCalledWith('work-overview-closed', id)
    expect(overlay.isDestroyed()).toBe(false)
  })

  it('reuses the prepared overlay and ignores a stale or foreign request', async () => {
    const { call, open, overlay, owner, BrowserWindow, api } = setup()
    const first = await open()
    const current = await open(null)
    call('publish', owner, first, state)
    call('publish', overlay, current, state)
    call('painted', overlay, current)
    expect(overlay.show).not.toHaveBeenCalled()
    call('publish', owner, current, state)
    call('painted', owner, current)
    expect(overlay.show).not.toHaveBeenCalled()
    call('painted', overlay, current)
    expect(overlay.show).toHaveBeenCalledOnce()
    expect(overlay.setBounds).toHaveBeenLastCalledWith(home.workArea)
    expect(BrowserWindow).toHaveBeenCalledOnce()
    api.cancel()
  })

  it('validates the requested agent and focuses the existing main window only on a jump', async () => {
    const { call, open, overlay, owner, focusWindow } = setup()
    const id = await open()
    call('publish', owner, id, state)
    call('painted', overlay, id)
    call('preview', overlay, id, 'other-agent')
    call('jump', overlay, id, 'other-agent')
    expect(owner.focus).not.toHaveBeenCalled()
    call('preview', overlay, id, 'agent-1')
    expect(owner.webContents.send).toHaveBeenCalledWith('work-overview-preview', id, 'agent-1')
    call('preview-publish', owner, id, 'agent-1', 'output')
    expect(overlay.webContents.send).toHaveBeenCalledWith('work-overview-preview', id, 'agent-1', 'output')
    call('jump', overlay, id, 'agent-1')
    expect(owner.focus).toHaveBeenCalledOnce()
    expect(focusWindow).toHaveBeenLastCalledWith(owner)
    expect(owner.setBounds).not.toHaveBeenCalled()
    expect(owner.webContents.send).toHaveBeenLastCalledWith('work-overview-jump', 'agent-1')
  })

  it('drops an expired request and disposes the overlay when locked or when the owner reloads', async () => {
    vi.useFakeTimers()
    try {
      const { api, open, owner, overlay, call, isLocked } = setup()
      const id = await open()
      vi.advanceTimersByTime(3001)
      call('publish', owner, id, state)
      call('painted', overlay, id)
      expect(overlay.show).not.toHaveBeenCalled()
      isLocked.mockReturnValue(true)
      expect(api.open(point)).toBe(false)
      expect(call('state', overlay)).toBeNull()
      owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
      expect(overlay.isDestroyed()).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})
