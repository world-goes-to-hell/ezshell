import { describe, expect, it } from 'vitest'
import { createScreenRedraw } from './agentScreenRedraw.js'

function setup({ readableAfter = 0, busy = false, cols = 100 } = {}) {
  let time = 0
  const state = { size: { cols, rows: 30 }, sizes: [], during: () => {} }
  const redraw = createScreenRedraw({
    size: () => state.size,
    resize: (width, rows) => { state.sizes.push([width, rows]) },
    readable: () => state.sizes.length > 1 && time >= 250 + readableAfter,
    busy: () => busy,
    now: () => time,
    wait: async ms => { time += ms; state.during(time) }
  })
  return { state, redraw, pass: ms => { time += ms } }
}

describe('drawing a damaged screen again', () => {
  it('narrows by one column, goes back, and says the screen can be read', async () => {
    const { state, redraw } = setup({ readableAfter: 300 })
    expect(await redraw()).toBe(true)
    expect(state.sizes).toEqual([[99, 30], [100, 30]])
  })

  it('goes back to the size the window has by then', async () => {
    const { state, redraw } = setup()
    state.during = () => { state.size = { cols: 140, rows: 40 } }
    await redraw()
    expect(state.sizes.at(-1)).toEqual([140, 40])
  })

  it('says so when nothing readable was drawn, and not again within ten seconds', async () => {
    const { state, redraw, pass } = setup({ readableAfter: 60_000 })
    const [one, two] = await Promise.all([redraw(), redraw()])
    expect([one, two, state.sizes.length]).toEqual([false, false, 2])
    expect(await redraw()).toBe(false)
    expect(state.sizes).toHaveLength(2)
    pass(10_000)
    await redraw()
    expect(state.sizes).toHaveLength(4)
  })

  it('leaves the terminal alone while keys are on their way, when it is too narrow, or without an agent', async () => {
    for (const options of [{ busy: true }, { cols: 20 }]) {
      const { state, redraw } = setup(options)
      expect(await redraw()).toBe(false)
      expect(state.sizes).toEqual([])
    }
    const { state, redraw } = setup()
    state.during = () => { state.size = null }
    expect(await redraw()).toBe(false)
    expect(state.sizes).toEqual([[99, 30]])
  })
})
