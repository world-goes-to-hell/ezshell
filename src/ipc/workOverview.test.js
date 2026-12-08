import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { registerWorkOverviewIpc } from './workOverview.js'

function setup({ fullscreen = false, locked = false, maximized = false } = {}) {
  const handlers = new Map()
  const ipcMain = { handle: (name, handler) => handlers.set(name, handler), on: (name, handler) => handlers.set(name, handler) }
  const webContents = Object.assign(new EventEmitter(), { isDestroyed: () => false, mainFrame: {} })
  const win = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => false,
    isFullScreen: () => fullscreen,
    setFullScreen: vi.fn(value => { if (!value) win.emit('leave-full-screen') }),
    getBounds: vi.fn(() => ({ x: 80, y: 100, width: 1200, height: 800 })),
    getNormalBounds: () => ({ x: 120, y: 140, width: 1000, height: 700 }),
    isMaximized: () => maximized,
    unmaximize: vi.fn(),
    maximize: vi.fn(),
    setBounds: vi.fn()
  })
  const bounds = { x: 0, y: 0, width: 1920, height: 1080 }
  const getDisplay = vi.fn(() => ({ id: 9, bounds }))
  const api = registerWorkOverviewIpc({ ipcMain, getDisplay, getWindow: () => win, isLocked: () => locked })
  const event = { sender: webContents, senderFrame: webContents.mainFrame }
  return {
    win, getDisplay, api,
    show: (requestId, sender = event) => handlers.get('work-overview-show')(sender, requestId),
    hide: () => handlers.get('work-overview-hide')(event)
  }
}

describe('external work overview shortcut', () => {
  const other = { id: 4, bounds: { x: -1920, y: 0, width: 1920, height: 1080 }, workArea: { x: -1920, y: 0, width: 1920, height: 1040 } }

  it('restores the window if the renderer exits', () => {
    const { show, win, api } = setup()
    expect(show(api.aimAt(other))).toBe(true)
    win.webContents.emit('render-process-gone')
    expect(win.setFullScreen.mock.calls).toEqual([[true], [false]])
    expect(win.setBounds).toHaveBeenLastCalledWith({ x: 80, y: 100, width: 1200, height: 800 })
  })

  it('opens on the external shortcut monitor, then restores the window', () => {
    const { show, hide, win, api } = setup()
    expect(show(api.aimAt(other))).toBe(true)
    // Moved onto that monitor (same size, in the middle of its work area) before going fullscreen
    expect(win.setBounds).toHaveBeenCalledWith({ x: -1560, y: 120, width: 1200, height: 800 })
    expect(win.setBounds.mock.invocationCallOrder[0]).toBeLessThan(win.setFullScreen.mock.invocationCallOrder[0])
    hide()
    expect(win.setFullScreen.mock.calls).toEqual([[true], [false]])
    expect(win.setBounds).toHaveBeenLastCalledWith({ x: 80, y: 100, width: 1200, height: 800 })
  })

  it('brings a maximized window back maximized', () => {
    const maximized = setup({ maximized: true })
    expect(maximized.show(maximized.api.aimAt(other))).toBe(true)
    expect(maximized.win.unmaximize).toHaveBeenCalled()
    maximized.hide()
    expect(maximized.win.setBounds).toHaveBeenLastCalledWith({ x: 120, y: 140, width: 1000, height: 700 })
    expect(maximized.win.maximize).toHaveBeenCalled()
  })

  it('forgets an expired aim', () => {
    vi.useFakeTimers()
    try {
      const late = setup()
      const requestId = late.api.aimAt(other)
      vi.advanceTimersByTime(5000)
      expect(late.show(requestId)).toBe(false)
      expect(late.win.setBounds).not.toHaveBeenCalled()
      expect(late.win.setFullScreen).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps its monitor when aimed at its own monitor and preserves existing fullscreen', () => {
    const own = setup()
    expect(own.show(own.api.aimAt(own.getDisplay()))).toBe(true)
    expect(own.win.setBounds).not.toHaveBeenCalled()
    own.hide()
    expect(own.win.setFullScreen.mock.calls).toEqual([[true], [false]])
    const full = setup({ fullscreen: true })
    expect(full.show(full.api.aimAt(other))).toBe(true)
    full.hide()
    expect(full.win.setBounds).not.toHaveBeenCalled()
    expect(full.win.setFullScreen).not.toHaveBeenCalled()
  })

  it('requires the pending request ID before changing the window', () => {
    const { show, win, api } = setup()
    const requestId = api.aimAt(other)
    expect(show()).toBe(false)
    expect(win.setBounds).not.toHaveBeenCalled()
    expect(win.setFullScreen).not.toHaveBeenCalled()
    expect(show(requestId)).toBe(true)
  })

  it('ignores external requests that were cancelled, superseded or already used', () => {
    const { api, show, hide, win } = setup()
    const cancelled = api.aimAt(other)
    hide()
    expect(show(cancelled)).toBe(false)
    const superseded = api.aimAt(other)
    const current = api.aimAt(null)
    expect(show(superseded)).toBe(false)
    expect(show(current)).toBe(true)
    hide()
    expect(show(current)).toBe(false)
    expect(win.setBounds).not.toHaveBeenCalled()
  })

  it('accepts requests only from the unlocked main renderer', () => {
    const locked = setup({ locked: true })
    const unlocked = setup()
    expect(locked.api.aimAt(other)).toBeNull()
    const requestId = unlocked.api.aimAt(other)
    expect(unlocked.show(requestId, { sender: unlocked.win.webContents, senderFrame: {} })).toBe(false)
    expect(unlocked.win.setFullScreen).not.toHaveBeenCalled()
    expect(unlocked.show(requestId)).toBe(true)
  })
})
