import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CURSOR_OFF_CLASS, CURSOR_BLINK_MS, createCursorBlink } from './terminalCursorBlink'

function fakeDom({ focused = true, hidden = false } = {}) {
  const classes = new Set<string>()
  const listeners = new Map<string, Array<() => void>>()
  const on = (type: string, listener: () => void) => listeners.set(type, [...(listeners.get(type) ?? []), listener])
  const doc = {
    visibilityState: hidden ? 'hidden' : 'visible',
    hasFocus: () => focused,
    documentElement: { classList: { toggle: (name: string, force: boolean) => { if (force) classes.add(name); else classes.delete(name) } } },
    addEventListener: on,
    removeEventListener: () => {}
  }
  const win = { setInterval, clearInterval, addEventListener: on, removeEventListener: () => {} }
  const fire = (type: string) => { for (const listener of listeners.get(type) ?? []) listener() }
  return { doc, win, classes, fire, set: (patch: { focused?: boolean; hidden?: boolean }) => {
    if (patch.focused !== undefined) focused = patch.focused
    if (patch.hidden !== undefined) doc.visibilityState = patch.hidden ? 'hidden' : 'visible'
  } }
}

describe('terminal cursor blink', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('turns the cursor off and on with one timer, twice a second', () => {
    const dom = fakeDom()
    createCursorBlink(dom.doc as unknown as Document, dom.win as unknown as Window)
    expect(dom.classes.has(CURSOR_OFF_CLASS)).toBe(false)
    vi.advanceTimersByTime(CURSOR_BLINK_MS)
    expect(dom.classes.has(CURSOR_OFF_CLASS)).toBe(true)
    vi.advanceTimersByTime(CURSOR_BLINK_MS)
    expect(dom.classes.has(CURSOR_OFF_CLASS)).toBe(false)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('shows the cursor again on a key and starts the beat over, as xterm does while typing', () => {
    const dom = fakeDom()
    createCursorBlink(dom.doc as unknown as Document, dom.win as unknown as Window)
    vi.advanceTimersByTime(CURSOR_BLINK_MS)
    expect(dom.classes.has(CURSOR_OFF_CLASS)).toBe(true)
    vi.advanceTimersByTime(CURSOR_BLINK_MS - 100)
    dom.fire('keydown')
    expect(dom.classes.has(CURSOR_OFF_CLASS)).toBe(false)
    vi.advanceTimersByTime(CURSOR_BLINK_MS - 1)
    expect(dom.classes.has(CURSOR_OFF_CLASS)).toBe(false)
    vi.advanceTimersByTime(1)
    expect(dom.classes.has(CURSOR_OFF_CLASS)).toBe(true)
  })

  it('stops with the cursor shown while the window is in the background or hidden, and starts again on focus', () => {
    const dom = fakeDom()
    createCursorBlink(dom.doc as unknown as Document, dom.win as unknown as Window)
    vi.advanceTimersByTime(CURSOR_BLINK_MS)
    dom.set({ focused: false })
    dom.fire('blur')
    expect(dom.classes.has(CURSOR_OFF_CLASS)).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    dom.set({ focused: true, hidden: true })
    dom.fire('visibilitychange')
    expect(vi.getTimerCount()).toBe(0)
    dom.set({ hidden: false })
    dom.fire('focus')
    expect(vi.getTimerCount()).toBe(1)
  })

  it('does not run in a window that opens in the background', () => {
    const dom = fakeDom({ focused: false })
    createCursorBlink(dom.doc as unknown as Document, dom.win as unknown as Window)
    expect(vi.getTimerCount()).toBe(0)
    expect(dom.classes.has(CURSOR_OFF_CLASS)).toBe(false)
  })
})
