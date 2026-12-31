import '../../terminalWidth.js'
import type { Terminal } from 'xterm'

// The table main uses for its copies of the screen (src/terminalWidth.js): both must place a character alike
type UseTerminalWidths = (terminal: Terminal, options?: { conpty?: boolean }) => Terminal

export const applySshWidths = (terminal: Terminal) => shared()(terminal)
/** A shell on this PC: on Windows its output comes through the console, which counts a few characters its own way */
export const applyLocalWidths = (terminal: Terminal) => shared()(terminal, { conpty: /Win/i.test(navigator.platform) })

function shared(): UseTerminalWidths {
  return (globalThis as unknown as { ezshellTerminalWidth: { applyTerminalWidths: UseTerminalWidths } }).ezshellTerminalWidth.applyTerminalWidths
}
