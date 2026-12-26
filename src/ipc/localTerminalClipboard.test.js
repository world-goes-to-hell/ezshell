import { describe, expect, it, vi } from 'vitest'
import { createLocalTerminalClipboard } from './localTerminalClipboard.js'

const png = (width, height) => {
  const data = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(data)
  data.write('IHDR', 12)
  data.writeUInt32BE(width, 16)
  data.writeUInt32BE(height, 20)
  return data
}
/** An EXIF-like segment (with a small thumbnail frame inside it) before the frame header */
const jpeg = (width, height) => {
  const frame = (w, h) => Buffer.from([0xff, 0xc2, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0])
  const thumbnail = frame(16, 16)
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, thumbnail.length + 2]), thumbnail, Buffer.from([0xff]), frame(width, height), Buffer.from([0xff, 0xd9])])
}

function setup() {
  const image = { isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }) }
  const nativeImage = { createFromBuffer: vi.fn(() => image) }
  return { nativeImage, store: createLocalTerminalClipboard({}, nativeImage) }
}

describe('a picture that came as bytes', () => {
  it('is refused by the size its header names, before anything decodes it', async () => {
    const { nativeImage, store } = setup()
    for (const data of [png(12000, 12000), png(100000, 100000), jpeg(30000, 30000), png(5000, 5000).subarray(0, 20), Buffer.from([0xff, 0xd8, 0xff, 0xd9])]) {
      await expect(store.decodeImageBytes(data)).rejects.toThrow()
    }
    expect(nativeImage.createFromBuffer).not.toHaveBeenCalled()
  })

  it('is decoded when its size is one a screen has', async () => {
    const { nativeImage, store } = setup()
    await store.decodeImageBytes(png(3840, 2160))
    await store.decodeImageBytes(jpeg(4000, 3000))
    expect(nativeImage.createFromBuffer).toHaveBeenCalledTimes(2)
  })
})
