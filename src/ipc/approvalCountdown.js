// Claude's auto mode counts down over its permission dialog until it refuses the request by itself
// ("⚠ Claude Code will automatically block this request in 1:32, to avoid holding up an unattended
// session", 2.1.358). The seconds were part of what identifies the prompt, so the chat drew a new card,
// with its buttons locked again, every second (docs/fix/2026-12-31-chat-approval-countdown-flicker.md).
const { piecesInOrder } = require('./cliOverlayBox.js')

const compact = text => text.replace(/\s+/gu, '')
const START = '⚠'
const NOTICE = compact('⚠ Claude Code will automatically block this request in , to avoid holding up an unattended session')
// "1:32", "45s", "1m 5s" (spaces removed)
const TIME = '\\d+(?::\\d{2}){1,2}|(?:\\d+[hms]){1,3}'
const WHOLE = new RegExp(`^(${compact('⚠ Claude Code will automatically block this request in')})(?:${TIME})(,.*)$`, 'u')
// A row a notice box covers in part can end inside the time, and the next one can begin with it
const CUT_TIME = /(requestin)[\d:hms]+(?=,|$)/u
const LEADING_TIME = new RegExp(`^(?:${TIME})(?=,)`, 'u')
const MAX_ROWS = 8

function isWhole(rows) {
  const match = WHOLE.exec(compact(rows.map(row => row.text).join('')))
  return Boolean(match) && match[1] + match[2] === NOTICE
}

const isCovered = rows => rows.some(row => row.column !== undefined) &&
  piecesInOrder(rows.map(row => compact(row.text).replace(CUT_TIME, '$1').replace(LEADING_TIME, '')), NOTICE)

/**
 * The dialog's rows as they identify it: Claude's countdown is one fixed row, however it is folded and
 * whatever time it shows. Only that exact sentence: every other row stays as it is on screen, so a
 * different command is always a different prompt.
 * @param {{ text: string, width?: number, column?: number }[]} rows
 */
function withoutCountdown(rows) {
  const from = rows.findLastIndex(row => row.text.trimStart().startsWith(START))
  if (from < 0) return rows
  let end = from
  while (end < rows.length && end - from < MAX_ROWS && rows[end].text.trim()) {
    end++
    if (isWhole(rows.slice(from, end))) break
  }
  const notice = rows.slice(from, end)
  if (!isWhole(notice) && !isCovered(notice)) return rows
  return [...rows.slice(0, from), { text: NOTICE, width: 0 }, ...rows.slice(end)]
}

module.exports = { withoutCountdown }
