// Which rows of a long list to draw: the ones in view and a few around them. A folder with twenty
// thousand files drawn whole froze the window for seconds. Uniform lists use the measured row
// height. Resizable grids supply the cumulative heights of their rows.

export interface WindowInput {
  scrollTop: number
  /** Height of the scrolling element */
  viewHeight: number
  /** Where the first row starts inside the scrolling content (after headers and other rows) */
  rowsTop: number
  rowHeight: number
  rowOffsets?: readonly number[]
  count: number
  /** Rows drawn beyond each edge so a quick scroll does not show a blank strip */
  overscan: number
}

export interface WindowRange {
  /** First row drawn */
  start: number
  /** One past the last row drawn */
  end: number
}

function boundary(offsets: readonly number[], target: number, inclusive: boolean): number {
  let low = 0
  let high = offsets.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (offsets[middle] < target || (inclusive && offsets[middle] === target)) low = middle + 1
    else high = middle
  }
  return low
}

export function windowRange({ scrollTop, viewHeight, rowsTop, rowHeight, rowOffsets, count, overscan }: WindowInput): WindowRange {
  if (count <= 0 || (!rowOffsets && rowHeight <= 0)) return { start: 0, end: 0 }
  const top = scrollTop - rowsTop
  const bottom = top + viewHeight
  const first = (rowOffsets ? boundary(rowOffsets, top, true) - 1 : Math.floor(top / rowHeight)) - overscan
  const last = (rowOffsets ? boundary(rowOffsets, bottom, false) : Math.ceil(bottom / rowHeight)) + overscan
  const start = Math.min(Math.max(first, 0), count)
  return { start, end: Math.min(Math.max(last, start), count) }
}

/**
 * The scroll position that brings row `index` into view, or null when it already is.
 * `topInset` is what covers the top of the view (a sticky header).
 */
export function scrollTopToShow(index: number, { scrollTop, viewHeight, rowsTop, rowHeight, rowOffsets, topInset }: {
  scrollTop: number
  viewHeight: number
  rowsTop: number
  rowHeight: number
  rowOffsets?: readonly number[]
  topInset: number
}): number | null {
  const top = rowsTop + (rowOffsets?.[index] ?? index * rowHeight)
  const bottom = rowsTop + (rowOffsets?.[index + 1] ?? (index + 1) * rowHeight)
  if (top < scrollTop + topInset) return Math.max(0, top - topInset)
  if (bottom > scrollTop + viewHeight) return bottom - viewHeight
  return null
}
