// The chat fixture with Chromium's fake microphone (a beep every second). The speech engine is a stand-in that
// notes what it was given; with EZSHELL_TEST_VOICE_MODELS (a folder with the real model files) and
// EZSHELL_TEST_VOICE_WAV it is the real engine hearing that recording.
const { app } = require('electron')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const profile = app.commandLine.getSwitchValue('user-data-dir')
app.commandLine.appendSwitch('use-fake-device-for-media-stream')
const { EZSHELL_TEST_VOICE_MODELS: models, EZSHELL_TEST_VOICE_WAV: wav } = process.env
if (wav) app.commandLine.appendSwitch('use-file-for-fake-audio-capture', wav + '%noloop')

const model = require('../../out/main/src/voiceInput/model.js')
const engine = require('../../out/main/src/voiceInput/engine.js')
if (models) {
  fs.mkdirSync(path.join(profile, 'voice-models'), { recursive: true })
  for (const { name } of Object.values(model.VOICE_FILES)) fs.linkSync(path.join(models, name), path.join(profile, 'voice-models', name))
} else {
  const body = Buffer.alloc(3 * 1024 * 1024, 7)
  const files = Object.values(model.VOICE_FILES).map(({ name, url }) => ({ name, url, size: body.length, sha256: createHash('sha256').update(body).digest('hex') }))
  const create = model.createVoiceModel
  model.createVoiceModel = options => create({
    ...options, files,
    // Held in the middle until the spec lets it go on
    fetchImpl: async () => new Response(new ReadableStream({
      async start(controller) {
        controller.enqueue(body.subarray(0, 1024 * 1024))
        while (!fs.existsSync(path.join(profile, 'voice-download-go'))) await new Promise(resolve => setTimeout(resolve, 50))
        controller.enqueue(body.subarray(1024 * 1024))
        controller.close()
      }
    }))
  })
  engine.createVoiceEngine = () => ({
    prepare() {}, stop() {},
    async transcribe(audio) {
      const loudest = audio.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0)
      fs.appendFileSync(path.join(profile, 'voice-heard'), JSON.stringify({ seconds: audio.length / 16_000, loudest }) + '\n')
      await new Promise(resolve => setTimeout(resolve, 300))
      return '로그인 오류를 고쳐 줘'
    }
  })
}
require('./agentChatApp.js')
