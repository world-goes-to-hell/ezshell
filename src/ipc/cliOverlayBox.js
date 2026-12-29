// A notice box a CLI plugin draws over the top right of Claude's screen (this PC's ko-ui plugin:
// "╭──╮ / │ ko-ui … │ / ╰──╯", seen with Claude Code 2.1.332). It covers the right part of the rows it lies
// on: the blank row under the question dialog's tab strip, where its bottom border was read as the first
// row of the question, and the end of the question's own rows. The chat then showed no card, or the card
// stopped after the first answer and handed the rest to the terminal (2026-11-27 user report,
// docs/fix/2026-11-27-chat-question-under-notice-box.md).

// A box row at the end of a row: its top or bottom border, or its text between two bars
const BOX_END = /(?:╭─+╮|╰─+╯|│[^│]*│)\s*$/u
// A box from the row's start is the row's own frame (a dialog drawn in a box), not something laid over it
const OWN_FRAME_MAX = 2

/** The row without a box laid over its right part, and whether there was one (`cut`) */
function splitOverlayBox(line) {
  const text = String(line ?? '')
  const match = BOX_END.exec(text)
  return match && match.index > OWN_FRAME_MAX ? { text: text.slice(0, match.index).trimEnd(), cut: true } : { text, cut: false }
}

const withoutOverlayBox = line => splitOverlayBox(line).text

/**
 * Whether the pieces read from rows a box covered in part (spaces removed) appear in `full` in order, the
 * first at its start: a covered row shows only the beginning of its text, the next row goes on after it
 */
function piecesInOrder(pieces, full) {
  const shown = pieces.filter(Boolean)
  let at = 0
  for (const [index, piece] of shown.entries()) {
    const found = full.indexOf(piece, at)
    if (found < 0 || (index === 0 && found !== 0)) return false
    at = found + piece.length
  }
  return shown.length > 0
}

/**
 * Boxes docked to the right edge of the screen over other rows: the notice box, also while it slides in
 * (the edge cuts its pieces). Read by cells, so wide characters before a box do not move its column.
 * Box drawing that stops short of the edge is part of the screen's own text.
 * @returns {Map<number, number>} screen row → the column its box starts at
 */
function dockedBoxColumns(buffer, rows, cols) {
  const cellsOf = row => buffer.getLine(buffer.baseY + row)
  const at = (row, x) => cellsOf(row)?.getCell(x)?.getChars() ?? ''
  // The bottom edge runs to the screen's edge (cut there while the box slides in), or closes next to it
  const docked = (row, x) => {
    let end = x + 1
    while (end < cols && at(row, end) === '─') end++
    return end === cols || (at(row, end) === '╯' && end >= cols - 3)
  }
  const columns = new Map()
  for (let bottom = 0; bottom < rows; bottom++) {
    for (let x = OWN_FRAME_MAX + 1; x < cols; x++) {
      if (at(bottom, x) !== '╰' || !docked(bottom, x)) continue
      let top = bottom - 1
      while (top >= 0 && at(top, x) === '│') top--
      // Its top corner, or a box whose top has scrolled off the screen
      if (top === bottom - 1 || (top >= 0 && at(top, x) !== '╭')) continue
      for (let row = Math.max(0, top); row <= bottom; row++) columns.set(row, Math.min(x, columns.get(row) ?? x))
    }
  }
  return columns
}

module.exports = { splitOverlayBox, withoutOverlayBox, piecesInOrder, dockedBoxColumns }
