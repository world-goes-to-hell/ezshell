import { describe, expect, it, vi } from 'vitest'
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { hudBounds, hudLayout, registerProjectHudIpc } = require('./projectHud.js')

describe('project HUD placement', () => {
  it('anchors the panel to the upper right on a secondary monitor as the menu opens', () => {
    const area = { x: -1440, y: 32, width: 1440, height: 850 }
    const layout = hudLayout(area)
    const closed = hudBounds(area, layout, 160, false)
    const open = hudBounds(area, layout, 220, true)
    expect(closed.x + closed.width).toBe(-16)
    expect(open.x + open.width).toBe(-16)
    expect(open.y).toBe(48)
    expect(open.width - closed.width).toBe(196)
  })

  it('keeps narrow-monitor bounds inside the work area and puts the menu below', () => {
    const area = { x: 120, y: 20, width: 380, height: 365 }
    const layout = hudLayout(area)
    const bounds = hudBounds(area, layout, 1000, true)
    expect(layout.menuBeside).toBe(false)
    expect(bounds.x + bounds.width).toBe(484)
    expect(bounds.y + bounds.height).toBe(369)
  })

  it('keeps a custom position while rows grow or the visibility list opens', () => {
    const area = { x: 120, y: 20, width: 1000, height: 400 }
    const layout = hudLayout(area, { x: 145, y: 311 })
    expect(layout.menuBeside).toBe(false)
    const closed = hudBounds(area, layout, 100, false)
    const open = hudBounds(area, layout, 360, true)
    expect(closed).toMatchObject({ x: 145, y: 264, height: 100 })
    expect(open).toMatchObject({ x: closed.x, y: closed.y, height: 156 })
  })
})

function fixture(preferencesFile = '') {
  const handlers = new Map(), listeners = new Map()
  const ipcMain = { handle: (channel, callback) => handlers.set(channel, callback), on: (channel, callback) => listeners.set(channel, callback) }
  const windowMock = () => Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
    webContents: Object.assign(new EventEmitter(), { mainFrame: {}, send: vi.fn(), isDestroyed: () => false })
  })
  const owner = windowMock()
  const display = { id: 1, workArea: owner.getBounds() }
  const secondary = { id: 2, workArea: { ...display.workArea, x: -1200 } }
  const displays = [display, secondary]
  const screen = Object.assign(new EventEmitter(), {
    getAllDisplays: () => displays,
    getDisplayMatching: bounds => bounds.x < 0 && displays.includes(secondary) ? secondary : display
  })
  let bounds
  const win = Object.assign(windowMock(), {
    getBounds: () => bounds,
    setBounds: vi.fn(next => { bounds = next; win.emit('move') }),
    setMovable: vi.fn(), showInactive: vi.fn(), isVisible: () => false,
    loadFile: vi.fn(async () => {}), destroy: vi.fn(() => win.emit('closed'))
  })
  const BrowserWindow = vi.fn(function ({ x, y, width, height }) { bounds = { x, y, width, height }; return win })
  let locked = false
  const hud = registerProjectHudIpc({ ipcMain, BrowserWindow, getScreen: () => screen, getOwner: () => owner, isLocked: () => locked,
    preferencesFile, rendererUrl: () => null, rendererFile: 'project-hud.html', getRuns: () => [] })
  const ownerEvent = { sender: owner.webContents, senderFrame: owner.webContents.mainFrame }
  const hudEvent = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
  return {
    hud, win, screen, displays, BrowserWindow, ownerEvent, hudEvent, lock: () => { locked = true },
    toggle: handlers.get('project-hud-toggle'), publish: listeners.get('project-hud-publish'),
    getState: handlers.get('project-hud-state'), size: listeners.get('project-hud-size'),
    pin: handlers.get('project-hud-pinned'),
    transparency: handlers.get('project-hud-transparent-background')
  }
}

const state = { projects: [{ key: '/work/service', worktrees: ['/work/service'], name: 'service', agents: [] }] }

it('opens without activation, restricts IPC to the two primary frames, and clears the HUD on lock', () => {
  const { hud, win, screen, BrowserWindow, ownerEvent, hudEvent, lock, toggle, publish, getState, size } = fixture()

  expect(toggle({ ...ownerEvent, senderFrame: {} })).toBe(false)
  expect(toggle(ownerEvent)).toBe(true)
  expect(BrowserWindow).toHaveBeenCalledWith(expect.objectContaining({ alwaysOnTop: true, show: false, skipTaskbar: true }))
  publish({ ...ownerEvent, senderFrame: {} }, state)
  expect(getState(hudEvent)).toBeNull()
  publish(ownerEvent, state)
  expect(getState(ownerEvent)).toBeNull()
  expect(getState({ ...hudEvent, senderFrame: {} })).toBeNull()
  expect(getState(hudEvent).projects[0]).toMatchObject({ name: 'service', visible: true })
  expect(getState(hudEvent).projects[0]).not.toHaveProperty('roots')
  win.webContents.emit('did-finish-load')
  expect(win.showInactive).not.toHaveBeenCalled()
  size(hudEvent, 94, false)
  expect(win.showInactive).toHaveBeenCalledOnce()
  lock()
  expect(getState(hudEvent)).toBeNull()
  hud.close()
  expect(win.destroy).toHaveBeenCalledOnce()
  expect(screen.listenerCount('display-removed')).toBe(0)
})

it('restores the HUD position and appearance while retaining old hidden project preferences', ({ onTestFinished }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-hud-test-'))
  onTestFinished(() => fs.rmSync(directory, { recursive: true, force: true }))
  const file = path.join(directory, 'project-hud.json')
  const hidden = ['a'.repeat(64)]
  fs.writeFileSync(file, JSON.stringify(hidden))
  const { hud, win, ownerEvent, hudEvent, toggle, publish, getState, size, pin, transparency } = fixture(file)
  expect(toggle(ownerEvent)).toBe(true)
  publish(ownerEvent, state)
  size(hudEvent, 94, false)
  expect(getState(hudEvent).pinned).toBe(true)
  expect(pin(ownerEvent, false)).toBe(false)
  expect(pin(hudEvent, 'false')).toBe(false)
  expect(pin(hudEvent, false)).toBe(true)
  expect(win.setMovable).toHaveBeenLastCalledWith(true)
  const position = { x: -750, y: 140, displayId: 2 }
  win.setBounds({ ...win.getBounds(), x: position.x, y: position.y })
  expect(pin(hudEvent, true)).toBe(true)
  expect(win.setMovable).toHaveBeenLastCalledWith(false)
  expect(getState(hudEvent).transparentBackground).toBe(false)
  expect(transparency(ownerEvent, true)).toBe(false)
  expect(transparency(hudEvent, 'true')).toBe(false)
  expect(transparency(hudEvent, true)).toBe(true)
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ pinned: true, position, hidden, transparentBackground: true })
  hud.close()

  const fresh = fixture(file)
  expect(fresh.toggle(fresh.ownerEvent)).toBe(true)
  expect(fresh.BrowserWindow).toHaveBeenCalledWith(expect.objectContaining({ x: position.x, y: position.y, movable: false }))
  fresh.publish(fresh.ownerEvent, state)
  expect(fresh.getState(fresh.hudEvent).transparentBackground).toBe(true)
  fresh.size(fresh.hudEvent, 166, true)
  const expanded = fresh.win.getBounds()
  fresh.size(fresh.hudEvent, 94, false)
  expect(expanded.x + expanded.width).toBe(position.x + fresh.win.getBounds().width)
  expect(expanded.y).toBe(position.y)
  fresh.displays.pop()
  fresh.screen.emit('display-removed')
  expect(fresh.win.getBounds()).toMatchObject({ x: 810, y: 16 })
  fresh.hud.close()
})
