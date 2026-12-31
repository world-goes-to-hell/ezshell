// Cuts what the user says into parts at pauses, so earlier parts turn into text while they go on talking
// (docs/architecture/agent-chat-voice.md). Frames are 100 ms of 16 kHz mono samples.
export const VOICE_SAMPLE_RATE = 16_000
export const FRAMES_PER_SECOND = 10
const CUT_AFTER = 12 * FRAMES_PER_SECOND
const CUT_BY = 28 * FRAMES_PER_SECOND
const PAUSE = 5
const SEARCH = 5 * FRAMES_PER_SECOND
const PAUSE_RATIO = 0.12

export function frameLevel(frame: Float32Array): number {
  let sum = 0
  for (const sample of frame) sum += sample * sample
  return frame.length ? Math.sqrt(sum / frame.length) : 0
}

function join(frames: Float32Array[]): Float32Array {
  const joined = new Float32Array(frames.reduce((total, frame) => total + frame.length, 0))
  let offset = 0
  for (const frame of frames) {
    joined.set(frame, offset)
    offset += frame.length
  }
  return joined
}

export function createVoiceSegments() {
  let frames: Float32Array[] = []
  let levels: number[] = []
  const take = (count: number) => {
    const part = join(frames.slice(0, count))
    frames = frames.slice(count)
    levels = levels.slice(count)
    return part
  }
  return {
    /** The part that ended with this frame, if one did */
    push(frame: Float32Array): Float32Array | null {
      frames.push(frame)
      levels.push(frameLevel(frame))
      const count = frames.length
      if (count >= CUT_BY) {
        const from = count - SEARCH
        const recent = levels.slice(from)
        return take(from + recent.indexOf(Math.min(...recent)) + 1)
      }
      if (count < CUT_AFTER) return null
      const loudest = levels.reduce((max, level) => Math.max(max, level), 0)
      const paused = levels.slice(-PAUSE).every(level => level <= loudest * PAUSE_RATIO)
      return paused ? take(count - Math.floor(PAUSE / 2)) : null
    },
    flush: (): Float32Array | null => frames.length ? take(frames.length) : null
  }
}

const NO_SPACE_BEFORE = /^[\s,.;:!?%)\]}]/
const NO_SPACE_AFTER = /[\s([{]$/

/** The draft with the spoken words at the selection, spaced from the text around them */
export function insertSpoken(value: string, start: number, end: number, spoken: string, limit = Infinity): { text: string; caret: number } {
  const before = value.slice(0, start)
  const after = value.slice(end)
  const lead = before && !NO_SPACE_AFTER.test(before) && !NO_SPACE_BEFORE.test(spoken) ? ' ' : ''
  const trail = after && !NO_SPACE_BEFORE.test(after) ? ' ' : ''
  const room = Math.max(0, limit - before.length - after.length)
  const inserted = (lead + spoken + trail).slice(0, room)
  return { text: before + inserted + after, caret: before.length + Math.min(inserted.length, lead.length + spoken.length) }
}
