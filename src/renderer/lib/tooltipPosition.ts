/** Center the tooltip under its element or above it, with room for a custom pointer when needed. */

export interface Box {
  left: number
  top: number
  width: number
  height: number
}

export interface Size {
  width: number
  height: number
}

/** Distance between the element and the tooltip */
export const TOOLTIP_GAP = 8
/** The tooltip keeps this far from the window edges */
export const TOOLTIP_MARGIN = 6

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

export function boxesOverlap(a: Box, b: Box): boolean {
  return a.left < b.left + b.width && a.left + a.width > b.left &&
    a.top < b.top + b.height && a.top + a.height > b.top
}

interface TooltipPosition {
  left: number
  top: number
  placement: 'below' | 'above'
}

export function placeTooltip(anchor: Box, tip: Size, viewport: Size, avoid?: Box): TooltipPosition {
  const maxLeft = Math.max(TOOLTIP_MARGIN, viewport.width - tip.width - TOOLTIP_MARGIN)
  const maxTop = Math.max(TOOLTIP_MARGIN, viewport.height - tip.height - TOOLTIP_MARGIN)
  const below = anchor.top + anchor.height + TOOLTIP_GAP
  const above = anchor.top - TOOLTIP_GAP - tip.height
  const fitsBelow = below + tip.height + TOOLTIP_MARGIN <= viewport.height
  // Above only when it fits there; otherwise below, pushed up to stay inside the window
  const placement = fitsBelow || above < TOOLTIP_MARGIN ? 'below' : 'above'
  const top = placement === 'below' ? clamp(below, TOOLTIP_MARGIN, maxTop) : above
  const centered = anchor.left + anchor.width / 2 - tip.width / 2
  const left = Math.round(clamp(centered, TOOLTIP_MARGIN, maxLeft))
  const preferred: TooltipPosition = { left, top: Math.round(top), placement }
  if (!avoid || !boxesOverlap({ ...tip, ...preferred }, avoid)) return preferred

  // Keep centered on the anchor when the cursor and the anchor leave room on either side.
  const clearBelow = Math.ceil(Math.max(below, avoid.top + avoid.height + TOOLTIP_GAP))
  const clearAbove = Math.floor(Math.min(above, avoid.top - tip.height - TOOLTIP_GAP))
  if (placement === 'below' && clearBelow <= maxTop) return { left, top: clearBelow, placement: 'below' }
  if (clearAbove >= TOOLTIP_MARGIN) return { left, top: clearAbove, placement: 'above' }
  if (clearBelow <= maxTop) return { left, top: clearBelow, placement: 'below' }

  // In a short window, move the tooltip sideways at its original height.
  const clearLeft = Math.floor(avoid.left - tip.width - TOOLTIP_GAP)
  const clearRight = Math.ceil(avoid.left + avoid.width + TOOLTIP_GAP)
  if (clearLeft >= TOOLTIP_MARGIN && (clearRight > maxLeft || left - clearLeft <= clearRight - left)) {
    return { ...preferred, left: clearLeft }
  }
  if (clearRight <= maxLeft) return { ...preferred, left: clearRight }
  return preferred
}
