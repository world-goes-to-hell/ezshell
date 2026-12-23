const MODEL_FOOTER = /\s+·\s+(?:minimal|low|medium|high|xhigh|max)\s*$/i
const IDLE_FOOTER = /^\? for shortcuts\s{2,}\S/i
const WORKING_FOOTER = /^\s*esc to cancel\b/i
const QUEUED_FOOTER = /^\s*Press up to edit queued messages\b/i
const AUTO_HINT = 'Auto mode: edits & safe commands auto-approved (shift+tab to cycle)'
const RULE = /^─{8,}$/u
const SCROLLED_DRAFT = /^> ↑ [1-9]\d* more lines?\s*$/u
const MENU_KEYS = /^\s*(?:[↑↓/]+\s+Navigate\s+·|Keyboard:)\s*.*\benter (?:Select|Confirm|Save)\b/iu
const QUESTION = /^\s*Question [1-9]\d*\/[1-9]\d*:\s*\S/i
const SELECTED_CHOICE = /^>\s+[1-9]\d*\.\s+\S/
const TRUST = /^\s*Do you trust the contents of this project\?\s*$/i
const COMPLETIONS = '↑/↓ Navigate · enter Select · tab Complete'

/** Antigravity CLI's normal inline editor, verified from the rules, footer, and live caret. */
function readAntigravityScreen(screen, allowWorking = false, command) {
  const buffer = screen.buffer.active
  const cellLine = row => buffer.getLine(buffer.baseY + row)
  const rows = Array.from({ length: screen.rows }, (_, row) => cellLine(row)?.translateToString(true) ?? '')
  // In a split pane agy drops the model and clips the completion help to fit.
  const footer = rows.findLastIndex(row => MODEL_FOOTER.test(row) ||
    (screen.cols <= 50 && /^(?:\? for shortcuts|esc to cancel|Press up to edit queued messages)$/i.test(row.trim())))
  const nearFooter = rows.slice(Math.max(0, footer - 9), footer < 0 ? rows.length : footer)
  // agy puts its slash completions between the bottom rule and the model footer.
  // Only the command we just pasted can own this menu. Ghost text after the caret
  // (e.g. " reload" after /skills) is not part of the selected command.
  const { cursorX, cursorY } = buffer
  const help = rows[footer - 1]?.trimEnd()
  if (command && /^\/[\w:-]+$/.test(command) && screen.modes.bracketedPasteMode && buffer.type === 'normal'
    && cursorY >= 1 && cursorY + 4 <= footer && cursorX === command.length + 2
    && RULE.test(rows[cursorY - 1]) && RULE.test(rows[cursorY + 1])
    && rows[cursorY].slice(0, cursorX) === '> ' + command
    && rows[cursorY + 2].trimEnd().split(/\s+/)[1] === command && rows[cursorY + 2].startsWith('> /')
    && help === ('  ' + COMPLETIONS).slice(0, screen.cols).trimEnd() && help.includes('enter Select')
    && WORKING_FOOTER.test(rows[footer])
    && !nearFooter.some(row => TRUST.test(row) || QUESTION.test(row) || SELECTED_CHOICE.test(row))) {
    return { blocked: false, composer: { text: command, display: command, atStart: false, endsAtCursor: true } }
  }
  const blocked = nearFooter.some(row => MENU_KEYS.test(row) || TRUST.test(row)) ||
    (nearFooter.some(row => QUESTION.test(row)) && nearFooter.some(row => SELECTED_CHOICE.test(row)))
  const unavailable = { blocked, composer: null }
  const busy = WORKING_FOOTER.test(rows[footer]) || QUEUED_FOOTER.test(rows[footer])
  if (blocked || buffer.type !== 'normal' || !screen.modes.bracketedPasteMode || footer < 3 || (!allowWorking && busy)) return unavailable

  const bottom = footer - 1
  if (!RULE.test(rows[bottom])) return unavailable
  const first = rows.slice(0, bottom).findLastIndex(row => RULE.test(row)) + 1
  const clipped = SCROLLED_DRAFT.test(rows[first])
  // A clipped editor is evidence of a visible draft only, even if the first rule is off-screen.
  if ((first === 0 && !clipped) || (rows[first] !== '>' && !rows[first]?.startsWith('> '))) return unavailable
  if (cursorY < first || cursorY >= bottom || (cursorY === first && cursorX < 2)) return unavailable

  const draft = rows.slice(first, bottom)
  draft[0] = clipped ? '' : draft[0].slice(2)
  const display = draft.map(row => row.trimEnd()).join('\n')
  const text = display.replace(/\s/g, '')
  const idle = IDLE_FOOTER.test(rows[footer]) || rows[footer].trim() === '? for shortcuts'
  const atCaret = !clipped && draft.length === 1 && cursorY === first && cursorX === 2
  const suggestion = atCaret && idle && (display === AUTO_HINT ||
    (display.length >= 20 && display.endsWith('...') && AUTO_HINT.startsWith(display.slice(0, -3))))
  const atStart = atCaret && (!text || suggestion) && (idle || (allowWorking && busy))
  if (clipped && !text) return unavailable
  if (!atStart && !text) return unavailable
  const afterCursor = cellLine(cursorY)?.translateToString(false, cursorX) ?? ''
  const endsAtCursor = !clipped && !afterCursor.trim() && !rows.slice(cursorY + 1, bottom).some(row => row.trim())
  return { blocked, composer: { atStart, endsAtCursor, text, display, suggestion } }
}

module.exports = { readAntigravityScreen }
