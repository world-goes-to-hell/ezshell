import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createVoiceEngine } from './engine.js'
import { registerVoiceInputIpc } from './ipc.js'
import { createVoiceModel } from './model.js'

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

describe('voice model download', () => {
  const body = Buffer.from('0123456789')
  const file = { name: 'speech.gguf', url: 'https://example.test/speech', size: body.length, sha256: createHash('sha256').update(body).digest('hex') }
  let dir
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-voice-')) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))
  const make = (fetchImpl, options) => createVoiceModel({ dir, files: [file], fetchImpl, ...options })
  const at = name => path.join(dir, name)

  it('puts a checked file in place', async () => {
    const model = make(async () => new Response(body))
    expect(model.status()).toEqual({ state: 'missing', received: 0, size: 10 })
    const done = model.download()
    expect(model.status().state).toBe('downloading')
    await done
    expect(model.status().state).toBe('ready')
    expect(fs.readFileSync(at('speech.gguf'))).toEqual(body)
  })

  it('goes on from the part file', async () => {
    fs.writeFileSync(at('speech.gguf.part'), body.subarray(0, 4))
    const fetchImpl = vi.fn(async () => new Response(body.subarray(4), { status: 206, headers: { 'content-range': 'bytes 4-9/10' } }))
    const model = make(fetchImpl)
    await model.download()
    expect(fetchImpl.mock.calls[0][1].headers).toEqual({ Range: 'bytes=4-' })
    expect(fs.readFileSync(at('speech.gguf'))).toEqual(body)
  })

  it('starts over when the server ignores the range', async () => {
    fs.writeFileSync(at('speech.gguf.part'), 'xxxx')
    const model = make(async () => new Response(body))
    await model.download()
    expect(fs.readFileSync(at('speech.gguf'))).toEqual(body)
  })

  it.each([['other content', 'abcdefghij'], ['a longer file', '0123456789abc']])('never keeps %s', async (_name, content) => {
    const model = make(async () => new Response(content))
    await model.download()
    expect(model.status()).toMatchObject({ state: 'missing', received: 0, error: expect.any(String) })
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('keeps a broken-off download for the next try', async () => {
    const model = make(async () => new Response(body.subarray(0, 6)))
    await model.download()
    expect(model.status()).toMatchObject({ state: 'missing', received: 6, error: expect.stringContaining('이어받') })
  })

  it('stops when cancelled, without an error', async () => {
    const model = make((_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))))
    void model.download()
    await flush()
    await model.cancel()
    expect(model.status()).toEqual({ state: 'missing', received: 0, size: 10 })
  })

  it('gives up on a silent connection', async () => {
    const model = make((_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))), { stallMs: 20 })
    await model.download()
    expect(model.status().error).toContain('멈췄')
  })
})

describe('voice engine', () => {
  function setup(answer, options) {
    const children = []
    const engine = createVoiceEngine({
      modules: 'm', speech: 's', vad: 'v', threads: 2, ...options,
      spawn() {
        const child = Object.assign(new EventEmitter(), {
          sent: [], kill: vi.fn(),
          postMessage(message) {
            child.sent.push(message)
            const reply = answer(message, children.indexOf(child))
            if (reply === 'exit') queueMicrotask(() => child.emit('exit', 1))
            else if (reply) queueMicrotask(() => child.emit('message', { id: message.id, ...reply }))
          }
        })
        children.push(child)
        return child
      }
    })
    return { engine, children }
  }
  const audio = new Float32Array(1600)

  it('uses one process for several texts and ends it when idle', async () => {
    const { engine, children } = setup(message => message.type === 'load' ? { ok: true } : { ok: true, text: '안녕' }, { idleMs: 10 })
    engine.prepare()
    expect(await engine.transcribe(audio)).toBe('안녕')
    expect(await engine.transcribe(audio)).toBe('안녕')
    expect(children).toHaveLength(1)
    await vi.waitFor(() => expect(children[0].kill).toHaveBeenCalled())
  })

  it.each([['load', 'exit'], ['run', 'exit'], ['run', { ok: false, error: 'device lost' }]])('goes to the CPU when the GPU fails at %s', async (type, failure) => {
    const { engine, children } = setup((message, child) => child === 0 && message.type === type ? failure
      : message.type === 'load' ? { ok: true } : { ok: true, text: '됨' })
    expect(await engine.transcribe(audio)).toBe('됨')
    expect(children.map(child => child.sent[0].backend)).toEqual(['auto', 'cpu'])
  })

  it('reports a CPU failure instead of trying forever', async () => {
    const { engine, children } = setup(() => 'exit')
    await expect(engine.transcribe(audio)).rejects.toThrow()
    expect(children).toHaveLength(2)
  })

  it('does not start again after a stop', async () => {
    const { engine, children } = setup(message => message.type === 'load' ? { ok: true } : null)
    const text = engine.transcribe(audio)
    await flush()
    engine.stop()
    await expect(text).rejects.toThrow()
    expect(children).toHaveLength(1)
  })
})

describe('voice input IPC', () => {
  const audio = new Float32Array(16_000)
  function setup(overrides = {}) {
    const handlers = new Map()
    const state = { locked: false, main: true }
    const engine = { transcribe: vi.fn(async () => ' 로그인을\n고쳐\u0007 줘 '), prepare: vi.fn(), stop: vi.fn() }
    const model = { status: vi.fn(() => ({ state: 'ready', received: 1, size: 1 })), download: vi.fn(), cancel: vi.fn(), remove: vi.fn() }
    const voice = registerVoiceInputIpc({
      ipcMain: { handle: (name, run) => handlers.set(name, run) }, fromMainWindow: () => state.main, isLocked: () => state.locked,
      supported: true, engine, model, ...overrides
    })
    const frame = {}
    const event = { senderFrame: frame, sender: { mainFrame: frame, isDestroyed: () => false } }
    return { handlers, state, engine, model, voice, event, call: (name, input, from = event) => handlers.get('voice-input-' + name)(from, input) }
  }

  it('refuses every channel from other windows, inner frames, and while locked', async () => {
    for (const change of [state => { state.locked = true }, state => { state.main = false }, (_state, event) => { event.senderFrame = {} }]) {
      const { handlers, state, event, engine, model } = setup()
      change(state, event)
      for (const run of handlers.values()) expect(await run(event, audio)).toMatchObject({ ok: false })
      for (const used of [engine.transcribe, engine.prepare, model.download, model.cancel, model.remove, model.status]) expect(used).not.toHaveBeenCalled()
    }
  })

  it('returns the words as one plain line', async () => {
    expect(await setup().call('transcribe', audio)).toEqual({ ok: true, text: '로그인을 고쳐 줘' })
  })

  it.each([
    ['nothing', undefined], ['a plain array', [0, 0]], ['too little', new Float32Array(10)], ['too much', new Float32Array(16_000 * 41)],
    ['not a number', new Float32Array(16_000).fill(NaN)], ['out of range', new Float32Array(16_000).fill(1e9)]
  ])('does not hand %s to the engine', async (_name, value) => {
    const { call, engine } = setup()
    expect(await call('transcribe', value)).toMatchObject({ ok: false })
    expect(engine.transcribe).not.toHaveBeenCalled()
  })

  it('drops a text that arrives after the lock, even if unlocked again', async () => {
    let answer
    const { call, engine, voice } = setup()
    engine.transcribe.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    const reply = call('transcribe', audio)
    await flush()
    voice.stop()
    answer('비밀')
    expect(await reply).toEqual({ ok: false, cancelled: true })
    expect(engine.stop).toHaveBeenCalled()
  })

  it('does not record without the model or the system permission', async () => {
    const denied = setup({ askMicrophone: async () => false })
    expect(await denied.call('prepare')).toMatchObject({ ok: false })
    const { call, model, engine } = setup()
    model.status.mockReturnValue({ state: 'missing' })
    expect(await call('prepare')).toMatchObject({ ok: false })
    expect(engine.prepare).not.toHaveBeenCalled()
  })
})
