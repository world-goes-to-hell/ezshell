// IPC of the agent chat's microphone (docs/architecture/agent-chat-voice.md): the unlocked main window only.
// The window sends audio and gets text back; it cannot name a model address or a file.
// Loaded by main.js at runtime (copied to out/main/src): CommonJS, no Electron.
const LOCKED = '잠금 해제 후 본창에서 이용할 수 있습니다.'
const SAMPLE_RATE = 16_000
const MIN_SAMPLES = SAMPLE_RATE / 10
const MAX_SAMPLES = SAMPLE_RATE * 40
const MAX_WAITING = 4

const isAudio = value => value instanceof Float32Array && value.length >= MIN_SAMPLES && value.length <= MAX_SAMPLES
  && value.every(sample => Number.isFinite(sample) && Math.abs(sample) <= 4)

/** One line of plain text: what the model heard never carries a line break or a control character */
const plainLine = text => String(text ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/ {2,}/g, ' ').trim()

function registerVoiceInputIpc({ ipcMain, fromMainWindow, isLocked, supported, model, engine, askMicrophone = async () => true }) {
  let waiting = 0
  // Bumped when the app locks or the model is removed: a text still on its way is not given out
  let generation = 0
  const allowed = event => Boolean(event.senderFrame) && fromMainWindow(event) && !isLocked()
    && !event.sender.isDestroyed() && event.sender.mainFrame === event.senderFrame
  const handle = (channel, run) => ipcMain.handle('voice-input-' + channel, async (event, input) => {
    if (!allowed(event)) return { ok: false, error: LOCKED }
    if (!supported) return { ok: false, error: '이 PC에서는 음성 인식을 쓸 수 없습니다.' }
    return run(input, () => allowed(event))
  })
  const stop = () => {
    generation++
    engine.stop()
  }

  handle('status', () => ({ ok: true, ...model.status() }))
  handle('download', () => {
    void model.download()
    return { ok: true }
  })
  handle('cancel-download', async () => {
    await model.cancel()
    return { ok: true }
  })
  handle('remove', async () => {
    stop()
    try {
      await model.remove()
      return { ok: true }
    } catch {
      return { ok: false, error: '모델 파일을 지우지 못했습니다. 잠시 뒤 다시 시도해 주세요.' }
    }
  })
  handle('prepare', async () => {
    if (model.status().state !== 'ready') return { ok: false, error: '음성 인식 모델을 먼저 내려받아 주세요.' }
    engine.prepare()
    return await askMicrophone() ? { ok: true } : { ok: false, error: '시스템 설정에서 ezShell의 마이크 사용을 허용해 주세요.' }
  })
  handle('transcribe', async (audio, stillAllowed) => {
    if (!isAudio(audio)) return { ok: false, error: '녹음한 소리를 읽을 수 없습니다.' }
    if (model.status().state !== 'ready') return { ok: false, error: '음성 인식 모델을 먼저 내려받아 주세요.' }
    if (waiting >= MAX_WAITING) return { ok: false, error: '앞의 말을 아직 글로 바꾸고 있습니다.' }
    const started = generation
    waiting++
    try {
      const text = plainLine(await engine.transcribe(audio))
      return started === generation && stillAllowed() ? { ok: true, text } : { ok: false, cancelled: true }
    } catch {
      return started === generation ? { ok: false, error: '말한 내용을 글로 바꾸지 못했습니다.' } : { ok: false, cancelled: true }
    } finally {
      waiting--
    }
  })

  return { stop }
}

module.exports = { registerVoiceInputIpc }
