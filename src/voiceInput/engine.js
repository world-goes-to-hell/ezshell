// Keeps the speech engine's process: starts it when the user begins to talk, ends it after some quiet
// minutes (its memory goes back), and falls back from the GPU to the CPU when the GPU fails.
// Loaded by main.js at runtime (copied to out/main/src): CommonJS, no Electron.
const IDLE_MS = 5 * 60_000
// The first GPU load compiles shaders and can take tens of seconds on a slow driver
const LOAD_MS = 120_000
const RUN_MS = 120_000

function createVoiceEngine({ spawn, modules, speech, vad, threads, idleMs = IDLE_MS, loadMs = LOAD_MS, runMs = RUN_MS, log = () => {} }) {
  let live = null
  let gpuFailed = false
  let nextId = 0
  let idleTimer

  function end(worker, reason) {
    if (live === worker) live = null
    clearTimeout(idleTimer)
    if (worker.ended) return
    worker.ended = true
    for (const { reject, timer } of worker.pending.values()) {
      clearTimeout(timer)
      reject(new Error(reason))
    }
    worker.pending.clear()
    worker.child.kill()
  }

  function request(worker, message, limit) {
    return new Promise((resolve, reject) => {
      if (worker.ended) return reject(new Error('ended'))
      const id = ++nextId
      const timer = setTimeout(() => end(worker, 'timeout'), limit)
      worker.pending.set(id, { resolve, reject, timer })
      worker.child.postMessage({ ...message, id })
    })
  }

  function start(backend) {
    const worker = { child: spawn(), pending: new Map(), ended: false, backend }
    live = worker
    worker.child.on('message', reply => {
      const waiting = worker.pending.get(reply?.id)
      if (!waiting) return
      worker.pending.delete(reply.id)
      clearTimeout(waiting.timer)
      if (reply.ok) waiting.resolve(reply)
      else waiting.reject(new Error(reply.error))
    })
    worker.child.on('exit', () => end(worker, 'exit'))
    worker.ready = request(worker, { type: 'load', modules, speech, vad, backend, threads }, loadMs)
    worker.ready.then(({ device }) => log(`voice engine ready on ${device}`), () => {})
    return worker
  }

  function rest() {
    clearTimeout(idleTimer)
    const worker = live
    if (!worker) return
    idleTimer = setTimeout(() => { if (!worker.pending.size) end(worker, 'idle') }, idleMs)
    idleTimer.unref?.()
  }

  /** The loaded process, on the CPU when the GPU failed before */
  async function ready() {
    clearTimeout(idleTimer)
    const worker = live ?? start(gpuFailed ? 'cpu' : 'auto')
    try {
      await worker.ready
      return worker
    } catch (error) {
      const stopped = worker.stopped
      end(worker, 'load failed')
      if (stopped || worker.backend === 'cpu') throw error
      log(`voice engine: GPU load failed (${error.message}), using the CPU`)
      gpuFailed = true
      return ready()
    }
  }

  async function transcribe(audio) {
    const worker = await ready()
    try {
      return (await request(worker, { type: 'run', audio }, runMs)).text
    } catch (error) {
      if (worker.stopped || worker.backend === 'cpu') throw error
      log(`voice engine: GPU run failed (${error.message}), using the CPU`)
      gpuFailed = true
      end(worker, 'run failed')
      return transcribe(audio)
    } finally { rest() }
  }

  return {
    transcribe,
    /** Loads the model while the user talks; a failure shows up with the first transcription */
    prepare() { ready().then(rest, () => {}) },
    stop() {
      if (!live) return
      live.stopped = true
      end(live, 'stopped')
    }
  }
}

module.exports = { createVoiceEngine }
