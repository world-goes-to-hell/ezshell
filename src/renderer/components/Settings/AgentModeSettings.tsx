import { useState } from 'react'
import { modeKey, sdkMode, type SdkKind } from '../../lib/sdkChat'
import { toast } from '../../stores/toastStore'

function Mode({ agent, name, protocol }: { agent: SdkKind; name: string; protocol: string }) {
  const [sdk, setSdk] = useState(() => sdkMode(agent))
  return (
    <fieldset className="sdk-mode">
      <legend>{name}</legend>
      {['terminal', 'sdk'].map(mode => (
        <label key={mode}>
          <input type="radio" name={modeKey(agent)} value={mode} checked={(mode === 'sdk') === sdk}
            onChange={() => {
              try {
                localStorage.setItem(modeKey(agent), mode)
                setSdk(mode === 'sdk')
              } catch { toast.error('실행 방식을 저장하지 못했습니다.') }
            }} />
          {mode === 'sdk' ? 'SDK · ' + protocol + ' (실험적)' : '터미널 (기본)'}
        </label>
      ))}
    </fieldset>
  )
}

export function AgentModeSettings() {
  return (
    <section className="settings-section">
      <h3 className="settings-section-title">에이전트 실행 방식</h3>
      <p className="settings-section-desc">선택 즉시 저장되며 새 로컬 에이전트에 적용됩니다. 기존 대화와 기록 다시 열기는 그대로 유지됩니다.</p>
      <Mode agent="claude" name="Claude Code" protocol="stream-json" />
      <Mode agent="codex" name="Codex" protocol="App Server" />
      <p className="settings-section-desc">SDK는 PC의 공식 CLI에 직접 로그인한 계정으로 실행합니다. 신뢰하는 폴더에서만 사용하세요. 구독 한도와 추가 사용 요금은 계정 설정을 따릅니다. SDK는 텍스트 채팅 전용이며 터미널 전환과 업데이트 중 작업 유지를 지원하지 않습니다.</p>
    </section>
  )
}
