import { RiLoader4Line, RiMicLine, RiStopFill } from 'react-icons/ri'
import { toast } from '../../stores/toastStore'
import { megabytes } from '../../stores/voiceInputStore'
import type { VoiceInput } from './useVoiceInput'
import './VoiceInput.css'

export function VoiceInputButton({ voice, disabled }: { voice: VoiceInput; disabled?: boolean }) {
  if (!voice.available) return null
  const label = voice.active ? '음성 입력 마치기' : voice.phase === 'finishing' ? '글로 바꾸는 중' : '음성 입력'
  return (
    <button ref={voice.meterRef} type="button" className="agent-chat-add-image agent-chat-voice" aria-label={label} title={label}
      aria-pressed={voice.active} data-phase={voice.phase} disabled={voice.phase === 'finishing' || (disabled && !voice.active)} onClick={voice.toggle}>
      {voice.phase === 'finishing' || voice.phase === 'starting' ? <RiLoader4Line className="agent-chat-spin" aria-hidden />
        : voice.active ? <RiStopFill aria-hidden /> : <RiMicLine aria-hidden />}
    </button>
  )
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`

export async function downloadVoiceModel() {
  const result = await window.electronAPI.voiceInputDownload?.().catch(() => null)
  if (!result?.ok) toast.error('내려받지 못했습니다', result?.error)
}

/** The line over the text box: what the recording is doing, or the one-time model download */
export function VoiceInputLine({ voice }: { voice: VoiceInput }) {
  if (voice.busy) {
    return (
      <div className="agent-chat-force-send agent-chat-voice-line">
        <span role="status">{voice.phase === 'starting' ? '마이크를 켜는 중…' : voice.phase === 'finishing' ? '글로 바꾸는 중…' : '듣고 있습니다. Enter 로 마치고 Esc 로 취소합니다.'}</span>
        {voice.phase === 'listening' && <span className="agent-chat-voice-time" aria-hidden>{clock(voice.seconds)}</span>}
        <button type="button" onClick={voice.cancel}>취소</button>
      </div>
    )
  }
  const { status } = voice
  if (!voice.setupOpen || !status) return null
  const downloading = status.state === 'downloading'
  return (
    <div className="agent-chat-force-send agent-chat-voice-line" role="group" aria-label="음성 인식 모델">
      <span>{status.error ?? (downloading ? `음성 인식 모델을 내려받는 중… ${megabytes(status.received)} / ${megabytes(status.size)}`
        : `처음 한 번 음성 인식 모델(${megabytes(status.size)})을 내려받아야 합니다. 말소리는 이 PC 안에서만 처리합니다.`)}</span>
      {downloading && <progress value={status.received} max={status.size} aria-label="내려받기 진행률" />}
      {downloading
        ? <button type="button" onClick={() => void window.electronAPI.voiceInputCancelDownload?.()}>중단</button>
        : <button type="button" onClick={() => void downloadVoiceModel()}>{status.received ? '이어받기' : '내려받기'}</button>}
      <button type="button" onClick={voice.closeSetup}>닫기</button>
    </div>
  )
}
