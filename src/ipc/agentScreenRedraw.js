// Makes a CLI draw its whole screen again: one column narrower for a moment, then back. The app reads the
// composer and the questions off a copy of the screen, and a copy that lost or garbled output stays wrong
// until something is drawn there. A resize sends no key, so a draft and an open question are left alone.
// Checked with Claude Code 2.1.358 and Codex 0.180.0 (docs/fix/2026-12-31-chat-damaged-screen-redraw.md).
const NARROW_MS = 250
const DRAW_MS = 1500
const POLL_MS = 50
const STEADY_READS = 3
// Screens of the CLI's own cannot be told from a damaged one: not again and again over those
const AGAIN_MS = 10_000
const MIN_COLUMNS = 21

/**
 * size(): { cols, rows } now, or null once the agent is gone; resize(cols, rows): the terminal and its copy;
 * readable(): the copy shows the composer or a question; busy(): keys are on their way, so not now
 */
function createScreenRedraw({ size, resize, readable, busy = () => false, now = Date.now, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  let running = null
  let last = -Infinity
  async function run() {
    const before = size()
    if (!before || before.cols < MIN_COLUMNS || busy()) return false
    last = now()
    resize(before.cols - 1, before.rows)
    await wait(NARROW_MS)
    // The window can have changed size meanwhile
    const after = size()
    if (!after) return false
    resize(after.cols, after.rows)
    const until = now() + DRAW_MS
    for (let steady = 0; now() < until;) {
      await wait(POLL_MS)
      if (!size()) return false
      steady = readable() ? steady + 1 : 0
      if (steady >= STEADY_READS) return true
    }
    return false
  }
  /** Resolves true when the screen can be read afterwards */
  return function redraw() {
    if (running) return running
    if (now() - last < AGAIN_MS) return Promise.resolve(false)
    running = run().catch(error => {
      console.error('Agent screen redraw failed:', error.message)
      return false
    }).finally(() => { running = null })
    return running
  }
}

module.exports = { createScreenRedraw }
