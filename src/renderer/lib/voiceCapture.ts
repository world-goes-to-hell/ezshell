// The microphone as 100 ms frames of 16 kHz mono samples. The audio stays in memory.
import workletUrl from '../worklets/voiceCapture.js?url&no-inline'
import { VOICE_SAMPLE_RATE } from './voiceSegments'

const DEVICE_KEY = 'ezshell.voiceInput.microphone'

export function voiceMicrophone(): string {
  try { return localStorage.getItem(DEVICE_KEY) ?? '' } catch { return '' }
}
export function setVoiceMicrophone(id: string): void {
  if (id) localStorage.setItem(DEVICE_KEY, id)
  else localStorage.removeItem(DEVICE_KEY)
}

export function microphoneProblem(error: unknown): string {
  const name = error instanceof Error ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return '시스템의 개인 정보 설정에서 데스크톱 앱의 마이크 사용을 허용해 주세요.'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return '연결된 마이크가 없습니다.'
  if (name === 'NotReadableError' || name === 'AbortError') return '마이크를 열 수 없습니다. 다른 프로그램이 쓰고 있는지 확인해 주세요.'
  return '마이크를 켤 수 없습니다.'
}

async function openStream(): Promise<MediaStream> {
  const audio = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
  const deviceId = voiceMicrophone()
  if (deviceId) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: deviceId } } })
    } catch (error) {
      // The chosen microphone is unplugged: the system's own choice
      if (!(error instanceof Error) || !['NotFoundError', 'OverconstrainedError'].includes(error.name)) throw error
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio })
}

const DRAIN_MS = 300

export interface VoiceCapture {
  /** Hands over the sound still on its way, so the last syllable is kept */
  drain: () => Promise<void>
  close: () => void
}

/** Resolves once sound comes in; `onLost` when the microphone goes away */
export async function openVoiceCapture(onFrame: (frame: Float32Array) => void, onLost: () => void): Promise<VoiceCapture> {
  const stream = await openStream()
  const context = new AudioContext({ sampleRate: VOICE_SAMPLE_RATE })
  const close = () => {
    for (const track of stream.getTracks()) {
      track.onended = null
      track.stop()
    }
    if (context.state !== 'closed') void context.close()
  }
  try {
    await context.audioWorklet.addModule(workletUrl)
    const node = new AudioWorkletNode(context, 'voice-capture', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' })
    let drained = () => {}
    node.port.onmessage = event => {
      if (event.data) onFrame(event.data)
      else drained()
    }
    const drain = () => new Promise<void>(resolve => {
      drained = resolve
      setTimeout(resolve, DRAIN_MS)
      node.port.postMessage('drain')
    })
    context.createMediaStreamSource(stream).connect(node)
    for (const track of stream.getAudioTracks()) track.onended = onLost
    await context.resume()
    return { drain, close }
  } catch (error) {
    close()
    throw error
  }
}
