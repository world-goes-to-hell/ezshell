import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { registerDiskSearchWindow } from './diskSearchWindow.js'

const home = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
const other = { workArea: { x: -1600, y: 0, width: 1600, height: 860 } }
const state = { query: 'report', hideAgentFiles: false, keys: ['Ctrl', 'Shift', 'E'], theme: { id: 'dark', scheme: 'dark', tokens: {} } }

function createWindow() {
  let destroyed = false
  const webContents = Object.assign(new EventEmitter(), { isDestroyed: () => destroyed, mainFrame: {}, send: vi.fn(), focus: vi.fn() })
  return Object.assign(new EventEmitter(), {
    webContents, isDestroyed: () => destroyed, isMinimized: vi.fn(() => false), isVisible: () => true,
    destroy() { destroyed = true; this.emit('closed') },
    setBounds: vi.fn(), hide: vi.fn(), show: vi.fn(), focus: vi.fn(), restore: vi.fn()
  })
}

async function setup() {
  const handlers = new Map()
  const on = (name, handler) => handlers.set(name, handler)
  const owner = createWindow()
  const panel = createWindow()
  const BrowserWindow = vi.fn(function () { return panel })
  const isLocked = vi.fn(() => false)
  const focusWindow = vi.fn()
  const api = registerDiskSearchWindow({ ipcMain: { handle: on, on }, BrowserWindow, getWindow: () => owner,
    getDisplay: point => point ? other : home, isLocked, loadPage: async () => {}, focusWindow })
  const event = win => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame })
  const call = (name, win, ...args) => handlers.get('disk-search-' + name)(event(win), ...args)
  const sent = (win, channel) => win.webContents.send.mock.calls.filter(([name]) => name === 'disk-search-' + channel)
  const open = async (point = { x: -800, y: 500 }) => {
    api.open(point)
    await Promise.resolve()
    const id = sent(owner, 'request').at(-1)[1]
    call('publish', owner, id, state)
    call('painted', panel, id)
    return id
  }
  return { api, owner, panel, BrowserWindow, isLocked, focusWindow, call, sent, open, event }
}

describe('disk search over another program', () => {
  it('shows only the panel, on the monitor of the program in front', async () => {
    const { api, owner, panel, BrowserWindow, focusWindow, open, sent } = await setup()
    const id = await open()
    expect(BrowserWindow).toHaveBeenCalledWith(expect.objectContaining(other.workArea))
    expect(sent(panel, 'state')).toEqual([['disk-search-state', { id, ...state }]])
    expect(panel.show).toHaveBeenCalledOnce()
    expect(focusWindow).toHaveBeenCalledWith(panel)
    for (const method of ['show', 'focus', 'restore']) expect(owner[method]).not.toHaveBeenCalled()
    api.open(null)
    expect(BrowserWindow).toHaveBeenCalledOnce()
    expect(panel.setBounds).toHaveBeenCalledWith(home.workArea)
  })

  it('may read the disk index only while it is open and unlocked', async () => {
    const { api, panel, owner, isLocked, call, open, event } = await setup()
    expect(api.owns(event(panel))).toBe(false)
    const id = await open()
    expect(api.owns(event(panel))).toBe(true)
    expect(api.owns({ ...event(panel), senderFrame: {} })).toBe(false)
    expect(api.owns(event(owner))).toBe(false)
    isLocked.mockReturnValue(true)
    expect(api.owns(event(panel))).toBe(false)
    isLocked.mockReturnValue(false)
    call('dismiss', panel, id)
    expect(api.owns(event(panel))).toBe(false)
  })

  it('closes when another program takes the focus, but not for the administrator prompt', async () => {
    const { api, owner, panel, call, open, sent } = await setup()
    const id = await open()
    call('keep', panel, id, { query: 'budget', hideAgentFiles: true })
    api.hold(true)
    panel.emit('blur')
    expect(panel.hide).not.toHaveBeenCalled()
    api.hold(false)
    panel.emit('blur')
    expect(panel.hide).toHaveBeenCalledOnce()
    expect(sent(owner, 'closed')).toEqual([['disk-search-closed', { query: 'budget', hideAgentFiles: true }]])
  })

  it('brings the main window forward only to hand paths to an agent', async () => {
    const { owner, panel, call, open, sent } = await setup()
    const id = await open()
    call('handoff', panel, id, 'x'.repeat(8001))
    call('handoff', owner, id, 'C:\\a.txt')
    call('handoff', panel, id + 1, 'C:\\a.txt')
    expect(owner.focus).not.toHaveBeenCalled()
    owner.isMinimized.mockReturnValue(true)
    call('handoff', panel, id, 'C:\\a.txt')
    expect(panel.hide).toHaveBeenCalledOnce()
    expect(owner.restore).toHaveBeenCalledOnce()
    expect(sent(owner, 'handoff')).toEqual([['disk-search-handoff', 'C:\\a.txt']])
  })

  it('does not open while locked, and locking closes it', async () => {
    const { api, panel, isLocked, open } = await setup()
    isLocked.mockReturnValue(true)
    expect(api.open(null)).toBe(false)
    isLocked.mockReturnValue(false)
    await open()
    api.cancel()
    expect(panel.isDestroyed()).toBe(true)
  })
})
