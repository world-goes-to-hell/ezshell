// The terminal cursor's blink, driven by one timer instead of xterm's CSS animation
// (docs/fix/2026-11-30-cursor-blink-and-idle-animations.md). xterm 5 blinks the cursor with an endless
// `step-end` keyframe animation of its colours: the value changes twice a second, but the main thread
// recomputes its style on every frame (60 to 144 a second, more while the pointer moves). Here the animation
// is turned off (styles/app/terminal-cursor.css) and a class on the root turns the cursor off and on.
// xterm puts `xterm-cursor-blink` only on the focused terminal's cursor, so only that cursor follows the class.

export const CURSOR_OFF_CLASS = 'ezs-cursor-off'
/** Half of xterm's 1s blink: on for 500ms, off for 500ms */
export const CURSOR_BLINK_MS = 500

export function createCursorBlink(doc: Document, win: Window): void {
  let off = false
  let timer: number | undefined
  const show = (hidden: boolean) => {
    off = hidden
    doc.documentElement.classList.toggle(CURSOR_OFF_CLASS, hidden)
  }
  const stop = () => {
    if (timer !== undefined) win.clearInterval(timer)
    timer = undefined
  }
  // Shown at once and the beat started over: a key (as xterm's own redraw does while typing), focus, coming back
  const restart = () => {
    stop()
    show(false)
    if (doc.visibilityState === 'hidden' || !doc.hasFocus()) return
    timer = win.setInterval(() => show(!off), CURSOR_BLINK_MS)
  }
  win.addEventListener('keydown', restart, true)
  win.addEventListener('focus', restart)
  win.addEventListener('blur', () => { stop(); show(false) })
  doc.addEventListener('visibilitychange', restart)
  restart()
}

let installed = false

/** Every window of the app (main and popped-out terminals): main.tsx calls this once */
export function installCursorBlink(): void {
  if (installed || typeof document === 'undefined') return
  installed = true
  createCursorBlink(document, window)
}
