import { describe, expect, it } from 'vitest'
import { createVoiceSegments, insertSpoken } from './voiceSegments'

const frame = (level: number) => new Float32Array(1600).fill(level)

describe('voice segments', () => {
  it('cuts at a pause only after twelve seconds and loses no sound', () => {
    const segments = createVoiceSegments()
    const parts: number[] = []
    const feed = (count: number, level: number) => {
      for (let i = 0; i < count; i++) {
        const part = segments.push(frame(level))
        if (part) parts.push(part.length / 1600)
      }
    }
    feed(50, 0.2)
    feed(10, 0.001)
    feed(70, 0.2)
    expect(parts).toEqual([])
    feed(5, 0.001)
    expect(parts).toEqual([133])
    expect(segments.flush()?.length).toBe(2 * 1600)
    expect(segments.flush()).toBeNull()
  })

  it('cuts speech without a pause at its quietest late moment', () => {
    const segments = createVoiceSegments()
    let part: Float32Array | null = null
    for (let i = 0; i < 280 && !part; i++) part = segments.push(frame(i === 250 ? 0.1 : 0.2))
    expect(part?.length).toBe(251 * 1600)
  })
})

describe('insertSpoken', () => {
  it.each([
    ['', 0, 0, '고쳐 줘', '고쳐 줘', 4],
    ['버튼을', 3, 3, '고쳐 줘', '버튼을 고쳐 줘', 8],
    ['버튼을 ', 4, 4, '고쳐 줘', '버튼을 고쳐 줘', 8],
    ['앞 뒤', 2, 2, '말', '앞 말 뒤', 3],
    ['앞 지울 뒤', 2, 4, '말', '앞 말 뒤', 3],
    ['(', 1, 1, '말', '(말', 2]
  ])('%j at %i-%i', (value, start, end, spoken, text, caret) => {
    expect(insertSpoken(value, start, end, spoken)).toEqual({ text, caret })
  })

  it('stays within the text box limit and keeps the text around', () => {
    expect(insertSpoken('ab', 1, 1, '1234567', 6)).toEqual({ text: 'a 123b', caret: 5 })
  })
})
