// The speech model files: pinned downloads, each checked by size and SHA-256 before it is ever loaded
// (docs/architecture/agent-chat-voice.md). A stopped download keeps its part file and goes on from there.
// Loaded by main.js at runtime (copied to out/main/src): CommonJS, no Electron.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')

const hub = (repository, revision, name, size, sha256) => ({
  name, size, sha256, url: `https://huggingface.co/handy-computer/${repository}/resolve/${revision}/${name}?download=true`
})
// Korean was compared on this app's own sentences: docs/architecture/agent-chat-voice.md
const VOICE_FILES = {
  vad: hub('silero-vad-v6.2-gguf', '97bbd75179f535e4708bccdf61e9278b8b60dfc7', 'silero-vad-v6.2-F32.gguf',
    1_241_056, '0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6'),
  speech: hub('Qwen3-ASR-0.6B-gguf', '7e7c69a577fa2725dfedbe34b5e999336e30a19b', 'Qwen3-ASR-0.6B-Q8_0.gguf',
    850_423_456, 'f081b2d5e23bd669d92cc331d722a8a0681943b8e6f34b48996fd5c319b5acd8')
}

const STALL_MS = 30_000
const PROGRESS_MS = 250
const SPARE_BYTES = 100 * 1024 * 1024

class VoiceModelError extends Error {}

const sizeOf = file => {
  try { return fs.statSync(file).size } catch { return 0 }
}

function createVoiceModel({ dir, files = Object.values(VOICE_FILES), fetchImpl = fetch, onChange = () => {}, stallMs = STALL_MS }) {
  const items = files.map(file => ({ ...file, path: path.join(dir, file.name), part: path.join(dir, file.name + '.part') }))
  const size = items.reduce((sum, item) => sum + item.size, 0)
  const placed = item => sizeOf(item.path) === item.size
  const have = item => placed(item) ? item.size : Math.min(sizeOf(item.part), item.size)
  let running = null
  let error = null

  function status() {
    if (items.every(placed)) return { state: 'ready', received: size, size }
    const received = items.reduce((sum, item) => sum + (running?.item === item ? running.received : have(item)), 0)
    return { state: running ? 'downloading' : 'missing', received, size, ...(!running && error && { error }) }
  }

  /** One file into its part file, from where an earlier try stopped, then into place once it checks out */
  async function fetchFile(item, task) {
    const { signal } = task.abort
    let start = sizeOf(item.part)
    if (start > item.size) start = 0
    let hash = createHash('sha256')
    if (start) for await (const chunk of fs.createReadStream(item.part)) hash.update(chunk)
    Object.assign(task, { item, received: start })
    signal.throwIfAborted()
    if (start < item.size) {
      // A connection that stops sending is given up on, so the download never hangs
      const stall = new AbortController()
      let timer
      const alive = () => { clearTimeout(timer); timer = setTimeout(() => stall.abort(), stallMs) }
      let out
      try {
        alive()
        const response = await fetchImpl(item.url, {
          signal: AbortSignal.any([signal, stall.signal]), ...(start && { headers: { Range: `bytes=${start}-` } })
        })
        const resumed = response.status === 206
        if (!response.ok || !response.body || (resumed && !response.headers.get('content-range')?.startsWith(`bytes ${start}-`))) {
          throw new VoiceModelError(`모델 서버가 요청을 처리하지 못했습니다 (${response.status}).`)
        }
        if (start && !resumed) {
          hash = createHash('sha256')
          task.received = 0
        }
        out = await fs.promises.open(item.part, resumed ? 'a' : 'w')
        let told = 0
        for await (const chunk of response.body) {
          alive()
          task.received += chunk.length
          if (task.received > item.size) break
          await out.write(chunk)
          hash.update(chunk)
          if (Date.now() - told >= PROGRESS_MS) {
            told = Date.now()
            onChange()
          }
        }
      } catch (failure) {
        if (stall.signal.aborted && !signal.aborted) throw new VoiceModelError('내려받기가 멈췄습니다. 다시 누르면 이어받습니다.')
        throw failure
      } finally {
        clearTimeout(timer)
        await out?.close()
      }
      if (task.received < item.size) throw new VoiceModelError('연결이 끊겼습니다. 다시 누르면 이어받습니다.')
    }
    if (task.received !== item.size || hash.digest('hex') !== item.sha256) {
      fs.rmSync(item.part, { force: true })
      throw new VoiceModelError('받은 파일이 원본과 다릅니다. 다시 내려받아 주세요.')
    }
    fs.renameSync(item.part, item.path)
  }

  async function run(task) {
    fs.mkdirSync(dir, { recursive: true })
    const { bavail, bsize } = fs.statfsSync(dir)
    if (bavail * bsize < size - status().received + SPARE_BYTES) throw new VoiceModelError('디스크 공간이 부족합니다.')
    for (const item of items) if (!placed(item)) await fetchFile(item, task)
  }

  async function cancel() {
    running?.abort.abort()
    await running?.done
  }

  return {
    status, cancel,
    paths: Object.fromEntries(items.map(item => [item.name, item.path])),
    /** Resolves when the files are in place or the try ended. A second call joins the one that runs. */
    download() {
      if (running) return running.done
      if (status().state === 'ready') return Promise.resolve()
      error = null
      const task = { abort: new AbortController(), item: null, received: 0 }
      running = task
      task.done = run(task).catch(failure => {
        if (!task.abort.signal.aborted) error = failure instanceof VoiceModelError ? failure.message : '모델을 내려받지 못했습니다. 인터넷 연결을 확인해 주세요.'
      }).then(() => {
        running = null
        onChange()
      })
      onChange()
      return task.done
    },
    async remove() {
      await cancel()
      // The engine's process may still be letting go of the file
      for (const item of items) for (const target of [item.part, item.path]) await fs.promises.rm(target, { force: true, recursive: true, maxRetries: 10, retryDelay: 200 })
      error = null
      onChange()
    }
  }
}

module.exports = { createVoiceModel, VOICE_FILES }
