import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { createWindowsCapture, pngFrames } from './quickCaptureWin.js'

const monitor = { x: -1920, y: -120, width: 1920, height: 1080 }
const integer = number => {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32LE(number)
  return bytes
}
const pngHeader = (width, height) => {
  const bytes = Buffer.from('89504e470d0a1a0a0000000d494844520000000000000000', 'hex')
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  return bytes
}

function fakeWorker() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: vi.fn() })
  const write = vi.fn()
  child.stdin.on('data', write)
  const spawnProcess = vi.fn(() => child)
  const capture = createWindowsCapture({ spawnProcess, env: { SystemRoot: 'D:\\Windows' } })
  return { capture, spawnProcess, child, write }
}

describe('Windows screen capture helper', () => {
  it('returns each validated PNG in order and rejects a different rectangle or incomplete packet', () => {
    const image = pngHeader(monitor.width, monitor.height)
    const packet = Buffer.concat([integer(image.length), image])
    expect(pngFrames(packet, [monitor])).toEqual([image])
    expect(pngFrames(packet, [{ ...monitor, width: 1 }])).toBeNull()
    expect(pngFrames(packet.subarray(0, -1), [monitor])).toBeNull()
    expect(pngFrames(Buffer.concat([packet, integer(0)]), [monitor])).toBeNull()
  })

  it('falls back while starting and reuses the ready helper with signed physical bounds', async () => {
    const { capture, spawnProcess, child, write } = fakeWorker()
    try {
      expect(await capture.capture([monitor])).toBeNull()
      expect(spawnProcess).toHaveBeenCalledOnce()
      child.stdout.write(integer(0))
      await new Promise(resolve => setImmediate(resolve))
      const result = capture.capture([monitor])
      expect(write.mock.calls[0][0].toString()).toBe('-1920,-120,1920,1080\n')
      const image = pngHeader(monitor.width, monitor.height)
      child.stdout.write(integer(4 + image.length).subarray(0, 2))
      child.stdout.write(integer(4 + image.length).subarray(2))
      child.stdout.write(integer(image.length))
      child.stdout.write(image)
      expect(await result).toEqual([image])
      const fallback = capture.capture([monitor])
      child.stdout.write(integer(0))
      expect(await fallback).toBeNull()
      expect(spawnProcess).toHaveBeenCalledOnce()
    } finally { capture.stop() }
  })

  it('rejects excessive captures and terminates a cancelled request before reuse', async () => {
    const { capture, spawnProcess, child } = fakeWorker()
    const abort = new AbortController()
    expect(await capture.capture([{ ...monitor, width: 8192, height: 8192 }])).toBeNull()
    expect(spawnProcess).not.toHaveBeenCalled()
    capture.warm()
    child.stdout.write(integer(0))
    await new Promise(resolve => setImmediate(resolve))
    const result = capture.capture([monitor], abort.signal)
    abort.abort()
    expect(await result).toBeNull()
    expect(child.kill).toHaveBeenCalledOnce()
  })
})
