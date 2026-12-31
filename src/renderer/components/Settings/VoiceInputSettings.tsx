// 설정 > 터미널: the microphone and the speech model of the agent chat (docs/architecture/agent-chat-voice.md)
import { useEffect, useState } from 'react'
import { RiMicLine } from 'react-icons/ri'
import { setVoiceMicrophone, voiceMicrophone } from '../../lib/voiceCapture'
import { toast } from '../../stores/toastStore'
import { megabytes, useVoiceInputStore, watchVoiceInput } from '../../stores/voiceInputStore'
import { downloadVoiceModel } from '../AgentChat/VoiceInput'

export function VoiceInputSettings() {
  const status = useVoiceInputStore(state => state.status)
  const [chosen, setChosen] = useState(voiceMicrophone)
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([])
  const [removing, setRemoving] = useState(false)
  useEffect(() => {
    watchVoiceInput()
    let active = true
    const read = () => void navigator.mediaDevices.enumerateDevices().then(devices => {
      if (active) setMicrophones(devices.filter(device => device.kind === 'audioinput' && device.deviceId
        && device.deviceId !== 'default' && device.deviceId !== 'communications'))
    }, () => {})
    read()
    navigator.mediaDevices.addEventListener('devicechange', read)
    return () => {
      active = false
      navigator.mediaDevices.removeEventListener('devicechange', read)
    }
  }, [])
  if (!status) return null
  const remove = async () => {
    setRemoving(true)
    const result = await window.electronAPI.voiceInputRemove?.().catch(() => null)
    setRemoving(false)
    if (!result?.ok) toast.error('지우지 못했습니다', result?.error)
  }
  return (
    <section className="settings-section voice-input-settings">
      <h3 className="settings-section-title"><RiMicLine size={18} />음성 입력</h3>
      <p className="settings-section-desc">
        에이전트 채팅의 마이크 버튼으로 말한 내용을 입력창에 글로 넣습니다. 말소리는 이 PC 안에서만 처리하고 저장하지 않습니다.
      </p>
      <label className="voice-input-microphone">
        <span>마이크</span>
        <select value={microphones.some(device => device.deviceId === chosen) ? chosen : ''} onChange={event => {
          setVoiceMicrophone(event.target.value)
          setChosen(event.target.value)
        }}>
          <option value="">시스템 기본 마이크</option>
          {microphones.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || `마이크 ${index + 1}`}</option>)}
        </select>
      </label>
      <div className="portable-explorer-actions">
        <span role="status" className="portable-explorer-state">
          {status.state === 'ready' ? `음성 인식 모델 설치됨 (${megabytes(status.size)})`
            : status.state === 'downloading' ? `모델을 내려받는 중… ${megabytes(status.received)} / ${megabytes(status.size)}`
              : `음성 인식 모델 없음 (${megabytes(status.size)})`}
        </span>
        {status.state === 'missing' && <button type="button" className="btn-primary" onClick={() => void downloadVoiceModel()}>{status.received ? '이어받기' : '내려받기'}</button>}
        {status.state === 'downloading' && <button type="button" className="btn-secondary" onClick={() => void window.electronAPI.voiceInputCancelDownload?.()}>중단</button>}
        {(status.state === 'ready' || (status.state === 'missing' && status.received > 0)) && (
          <button type="button" className="btn-secondary" disabled={removing} onClick={() => void remove()}>모델 지우기</button>
        )}
      </div>
      {status.error && <p className="settings-section-desc" role="alert">{status.error}</p>}
    </section>
  )
}
