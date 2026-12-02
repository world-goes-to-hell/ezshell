import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPointerFrameLoop, sizePointerCanvas } from './pointerFrameLoop'

function animationClock() {
  const pending = new Map<number, FrameRequestCallback>()
  let id = 0
  vi.stubGlobal('requestAnimationFrame', (tick: FrameRequestCallback) => {
    pending.set(++id, tick)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => pending.delete(frame))
  const start = performance.now()
  return {
    pending,
    frame(at: number) {
      const callbacks = [...pending.values()]
      pending.clear()
      callbacks.forEach(tick => tick(start + at))
    }
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('pointer effect animation', () => {
  it.each([60, 100, 240])('paints roughly 60 times in a second on a %s Hz frame clock', refreshRate => {
    const clock = animationClock()
    const draw = vi.fn(() => true)
    const loop = createPointerFrameLoop(draw)
    loop.wake()
    for (let frame = 0; frame < refreshRate; frame++) clock.frame(frame * 1000 / refreshRate)
    expect(draw.mock.calls.length).toBeGreaterThanOrEqual(59)
    expect(draw.mock.calls.length).toBeLessThanOrEqual(60)
  })

  it('wakes on the next frame and stops without leaving a pending request', () => {
    const clock = animationClock()
    const draw = vi.fn(() => false)
    const loop = createPointerFrameLoop(draw)
    loop.wake()
    loop.wake()
    expect(clock.pending.size).toBe(1)
    clock.frame(1)
    expect(draw).toHaveBeenCalledTimes(1)
    expect(clock.pending.size).toBe(0)

    loop.wake()
    loop.stop()
    clock.frame(2)
    expect(draw).toHaveBeenCalledTimes(1)
    loop.wake()
    clock.frame(3)
    expect(draw).toHaveBeenCalledTimes(2)
  })
})

it.each([
  [800, 600, 2, 1600, 1200, 2],
  [1600, 900, 1.5, 1920, 1080, 1.2],
  [2560, 1440, 2, 2560, 1440, 1]
])('sizes a %s × %s overlay at DPR %s without shifting the pointer position', (width, height, dpr, pixelWidth, pixelHeight, scale) => {
  const canvas = { width: 0, height: 0 }
  const setTransform = vi.fn()
  sizePointerCanvas({ canvas, setTransform } as unknown as CanvasRenderingContext2D, width, height, dpr)
  expect(canvas).toEqual({ width: pixelWidth, height: pixelHeight })
  expect(setTransform).toHaveBeenCalledWith(scale, 0, 0, scale, 0, 0)
})
