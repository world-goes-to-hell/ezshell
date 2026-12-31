// How many columns a character takes in the app's terminals. xterm's own table is Unicode 6: an emoji such
// as U+2705 takes one column there and two in every current terminal and CLI, so each one moved the rest of
// the screen by a column (docs/fix/2026-12-31-terminal-emoji-width.md).
// One file for main (require), the renderer (lib/terminalWidth.ts) and the remote access page (a script).
;(() => {
  const VERSION = 'ezshell'
  // East Asian wide characters, as in xterm's table; emoji are added by their Unicode property
  const WIDE = [[0x1100, 0x115f], [0x2329, 0x232a], [0x2e80, 0x303e], [0x3040, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff],
    [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6],
    [0x1f200, 0x1f202], [0x1f210, 0x1f23b], [0x1f240, 0x1f248], [0x1f260, 0x1f265], [0x20000, 0x2fffd], [0x30000, 0x3fffd]]
  const EMOJI = /\p{Emoji_Presentation}/u
  const COMBINING = /[\p{Mn}\p{Me}\p{Cf}\u1160-\u11ff]/u
  const REGIONAL = [0x1f1e6, 0x1f1ff]
  // U+20E3 draws the box of a keycap such as 1️⃣
  const SYMBOL_MARKS = [0x20d0, 0x20f0]
  const within = (code, [first, last]) => code >= first && code <= last

  function measure(code, conpty) {
    if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return 0
    if (code === 0xad || (code >= 0xd800 && code <= 0xdfff)) return 1
    // Windows' console counts a flag's two letters as two each, and the marks inside an emoji as one
    if (within(code, REGIONAL)) return conpty ? 2 : 1
    if (conpty && (code === 0xfe0f || code === 0x200d || within(code, SYMBOL_MARKS))) return 1
    const char = String.fromCodePoint(code)
    if (COMBINING.test(char)) return 0
    return WIDE.some(range => within(code, range)) || EMOJI.test(char) ? 2 : 1
  }

  function createProvider(conpty) {
    // Width + 1 of the characters seen so far (0: not measured yet)
    const known = new Uint8Array(0x20000)
    const wcwidth = code => {
      if (code >= 0x20 && code < 0x7f) return 1
      if (code >= known.length) return measure(code, conpty)
      return (known[code] ||= measure(code, conpty) + 1) - 1
    }
    return {
      version: VERSION,
      wcwidth,
      // xterm 5.5 (@xterm/headless) packs the width and "joins the character before" into one number
      charProperties(code, preceding) {
        let width = wcwidth(code)
        const before = (preceding >> 1) & 3
        const joins = width === 0 && preceding !== 0 && before !== 0
        if (joins) width = before
        return (width << 1) | (joins ? 1 : 0)
      }
    }
  }

  const providers = new Map()
  /** conpty: the output of a shell on this Windows PC. An SSH server counts as wcwidth does. */
  function applyTerminalWidths(terminal, { conpty = false } = {}) {
    if (!providers.has(conpty)) providers.set(conpty, createProvider(conpty))
    terminal.unicode.register(providers.get(conpty))
    terminal.unicode.activeVersion = VERSION
    return terminal
  }

  globalThis.ezshellTerminalWidth = { applyTerminalWidths }
  if (typeof module === 'object' && module.exports) module.exports = { applyTerminalWidths }
})()
