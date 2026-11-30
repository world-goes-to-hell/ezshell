import { describe, it, expect } from 'vitest'
import { placeTooltip, TOOLTIP_GAP, TOOLTIP_MARGIN } from './tooltipPosition'

const viewport = { width: 1000, height: 700 }
const tip = { width: 120, height: 28 }

describe('placeTooltip', () => {
  it('goes under the element, centered', () => {
    const at = placeTooltip({ left: 400, top: 100, width: 40, height: 30 }, tip, viewport)
    expect(at).toEqual({ left: 360, top: 130 + TOOLTIP_GAP, placement: 'below' })
  })

  it('goes above an element at the bottom of the window (status bar)', () => {
    const at = placeTooltip({ left: 400, top: 670, width: 40, height: 24 }, tip, viewport)
    expect(at.placement).toBe('above')
    expect(at.top).toBe(670 - TOOLTIP_GAP - tip.height)
  })

  it('stays inside the left and right edges', () => {
    expect(placeTooltip({ left: 2, top: 100, width: 20, height: 20 }, tip, viewport).left).toBe(TOOLTIP_MARGIN)
    expect(placeTooltip({ left: 980, top: 100, width: 20, height: 20 }, tip, viewport).left).toBe(1000 - tip.width - TOOLTIP_MARGIN)
  })

  it('stays inside the window when neither side has room', () => {
    const tall = { width: 120, height: 400 }
    const at = placeTooltip({ left: 400, top: 300, width: 40, height: 100 }, tall, viewport)
    expect(at.placement).toBe('below')
    expect(at.top + tall.height).toBeLessThanOrEqual(viewport.height - TOOLTIP_MARGIN)
  })

  it('adds clearance below the anchor for a 64px pointer', () => {
    const anchor = { left: 400, top: 20, width: 40, height: 24 }
    const cursor = { left: 388, top: 12, width: 64, height: 64 }
    expect(placeTooltip(anchor, tip, viewport, cursor))
      .toEqual({ left: 360, top: 76 + TOOLTIP_GAP, placement: 'below' })
  })

  it('moves above the pointer when the added clearance below would run off the window', () => {
    const anchor = { left: 400, top: 630, width: 40, height: 24 }
    const cursor = { left: 388, top: 615, width: 64, height: 64 }
    expect(placeTooltip(anchor, tip, viewport, cursor))
      .toEqual({ left: 360, top: 615 - tip.height - TOOLTIP_GAP, placement: 'above' })
  })

  it('moves sideways when a short window cannot fit the tooltip above or below the pointer', () => {
    const anchor = { left: 400, top: 38, width: 40, height: 24 }
    const cursor = { left: 395, top: 20, width: 64, height: 64 }
    expect(placeTooltip(anchor, tip, { ...viewport, height: 104 }, cursor))
      .toEqual({ left: 395 - tip.width - TOOLTIP_GAP, top: 70, placement: 'below' })
  })

  it('keeps its usual position when the pointer is already clear', () => {
    const anchor = { left: 400, top: 20, width: 40, height: 24 }
    const cursor = { left: 480, top: 12, width: 64, height: 64 }
    expect(placeTooltip(anchor, tip, viewport, cursor)).toEqual(placeTooltip(anchor, tip, viewport))
  })
})
