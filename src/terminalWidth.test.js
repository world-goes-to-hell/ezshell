import { describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/headless'
import { applyTerminalWidths } from './terminalWidth.js'

const open = (options, cols = 20) => applyTerminalWidths(new Terminal({ cols, rows: 6, allowProposedApi: true }), options)
const write = (terminal, text) => new Promise(resolve => terminal.write(text, resolve))
async function columns(text, options) {
  const terminal = open(options)
  await write(terminal, text)
  return terminal.buffer.active.cursorX
}

describe('terminal character widths', () => {
  it('gives emoji two columns, and Hangul and Latin what they had', async () => {
    for (const [text, width] of [['✅', 2], ['⚡', 2], ['❌', 2], ['🎉', 2], ['🪄', 2], ['🟰', 2], ['한글', 4], ['abc', 3], ['✔', 1], ['─', 1], ['\ue0b0', 1], ['e\u0301', 1]]) {
      expect([text, await columns(text), await columns(text, { conpty: true })]).toEqual([text, width, width])
    }
  })

  it('counts emoji made of several characters as the Windows console does for a shell on this PC', async () => {
    for (const [text, server, conpty] of [['⚠️', 1, 2], ['1️⃣', 1, 3], ['🇰🇷', 2, 4], ['👩‍💻', 4, 5]]) {
      expect([text, await columns(text), await columns(text, { conpty: true })]).toEqual([text, server, conpty])
    }
  })

  it('keeps the rows below an emoji in place when full rows follow each other', async () => {
    const terminal = open({ conpty: true })
    // As the Windows console sends full rows: one after the other, with no line break
    const row = index => `row${index} ✅ ok`.padEnd(19)
    await write(terminal, [0, 1, 2, 3].map(row).join(''))
    for (let index = 0; index < 4; index++) {
      expect(terminal.buffer.active.getLine(index).translateToString().trimEnd()).toBe(`row${index} ✅ ok`)
    }
  })
})
