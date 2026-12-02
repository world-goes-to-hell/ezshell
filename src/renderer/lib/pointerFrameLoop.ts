const FRAME_INTERVAL = 1000 / 60
const PIXEL_BUDGET = 1920 * 1080

/** Draw the overlay at up to 60 fps, even when Chromium supplies faster frames. */
export function createPointerFrameLoop(draw: (time: number, elapsed: number) => boolean) {
  let frame = 0
  let last = 0
  let deadline = 0

  function tick(time: number) {
    frame = 0
    // Allow for timestamp rounding at 60 Hz without doubling the frame interval.
    if (time + 0.5 < deadline) {
      frame = requestAnimationFrame(tick)
      return
    }
    const elapsed = Math.max(0, Math.min(40, time - last))
    last = time
    deadline = deadline && time - deadline < FRAME_INTERVAL ? deadline + FRAME_INTERVAL : time + FRAME_INTERVAL
    if (draw(time, elapsed)) frame = requestAnimationFrame(tick)
  }

  return {
    wake() {
      if (frame) return
      last = performance.now()
      deadline = 0
      frame = requestAnimationFrame(tick)
    },
    stop() {
      if (frame) cancelAnimationFrame(frame)
      frame = 0
    }
  }
}

/** Limit HiDPI oversampling on large overlays, keeping at least the viewport's CSS resolution. */
export function sizePointerCanvas(ctx: CanvasRenderingContext2D, width: number, height: number, dpr: number) {
  const scale = Math.min(2, dpr, Math.max(1, Math.sqrt(PIXEL_BUDGET / (width * height))))
  const pixelWidth = Math.round(width * scale)
  const pixelHeight = Math.round(height * scale)
  const { canvas } = ctx
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth
    canvas.height = pixelHeight
  }
  ctx.setTransform(scale, 0, 0, scale, 0, 0)
}
