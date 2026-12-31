// Runs the speech engine in its own process (engine.js starts it): native code that fails ends this
// process, not the app. One request at a time. No audio is written to disk.
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const port = process.parentPort
let session
let vad
let language

async function load({ modules, speech, vad: vadFile, backend, threads }) {
  const { initialize, TranscribeModel } = await import(pathToFileURL(path.join(modules, 'transcribe-cpp', 'dist', 'index.js')).href)
  await initialize()
  vad = (await TranscribeModel.load(vadFile, { backend: 'cpu' })).createVadSession({ nThreads: 1 })
  const loaded = await TranscribeModel.load(speech, { backend })
  session = loaded.createSession({ nThreads: threads })
  const { languages } = loaded.capabilities
  language = languages.find(code => code === 'ko') ?? languages.find(code => code.startsWith('ko-'))
  // The first run compiles the GPU pipelines: done while the user still talks
  await session.run(new Float32Array(16_000), { timestamps: 'none', ...(language && { language }) }).catch(ignoreTruncated)
  return { device: loaded.device?.kind ?? backend }
}

// A repetition loop on noise ends with what it had so far
function ignoreTruncated(error) {
  if (error?.name !== 'OutputTruncated') throw error
  return { text: error.partialResult?.text ?? '' }
}

async function transcribe({ audio }) {
  // Given silence or noise, the speech model makes a word up ("이미."), so only audio with a voice gets to it
  const { segments } = await vad.run(audio)
  if (!segments.length) return { text: '' }
  const { text } = await session.run(audio, { timestamps: 'none', ...(language && { language }) }).catch(ignoreTruncated)
  return { text }
}

let queue = Promise.resolve()
port.on('message', ({ data }) => {
  queue = queue.then(async () => {
    try {
      port.postMessage({ id: data.id, ok: true, ...await (data.type === 'load' ? load(data) : transcribe(data)) })
    } catch (error) {
      port.postMessage({ id: data.id, ok: false, error: String(error?.message ?? error).slice(0, 500) })
    }
  })
})
