import { useCallback, useEffect, useState } from 'react'
import { RiDeleteBinLine, RiExternalLinkLine, RiFileCopyLine, RiKey2Line, RiRobot2Line } from 'react-icons/ri'
import { toast } from '../../stores/toastStore'
import type { AssistantApiStatus } from '../../types'
import { connectionSummary } from '../../lib/remoteConnection'
import '../Mcp/Mcp.css'
import '../RemoteAccess/RemoteAccess.css'

const TITLE = 'AI 비서 API'
/** While the tunnel is on, its state (connected, reconnecting after sleep) is looked at this often */
const TUNNEL_REFRESH_MS = 5000

type Result = AssistantApiStatus | { success: false; error: string }

async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    toast.success('복사됨', `${label}을(를) 복사했습니다`)
  } catch {
    toast.error('복사 실패', '클립보드에 접근할 수 없습니다')
  }
}

const dateLabel = (time: number | null): string =>
  time ? new Date(time).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' }) : '없음'

function CopyButton({ text, label }: { text: string; label: string }) {
  return (
    <button type="button" className="mcp-icon-btn" onClick={() => copyText(text, label)} aria-label={`${label} 복사`} title={`${label} 복사`}>
      <RiFileCopyLine size={16} />
    </button>
  )
}

/** The AI assistant API: the user's assistant, through their home server on Tailscale or their own ngrok tunnel, messages the PC's agents */
export function AssistantApiSettings() {
  const api = window.electronAPI
  const isSupported = typeof api?.assistantApiStatus === 'function'
  const [status, setStatus] = useState<AssistantApiStatus | null>(null)
  const [isBusy, setIsBusy] = useState(false)
  const [token, setToken] = useState<string | null>(null)
  const [port, setPort] = useState('')
  /** Picked ngrok and not agreed yet: the consent card is open */
  const [isAsking, setIsAsking] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [authtoken, setAuthtoken] = useState('')

  const apply = useCallback((result: Result): boolean => {
    if (!result.success) {
      toast.error(TITLE, result.error)
      return false
    }
    setStatus(result)
    setPort(String(result.port))
    if (result.token) setToken(result.token)
    if (!result.enabled) setToken(null)
    return true
  }, [])

  useEffect(() => {
    if (!isSupported) return
    api.assistantApiStatus!().then(apply).catch(() => toast.error(TITLE, '상태를 불러오지 못했습니다'))
  }, [api, isSupported, apply])

  const isTunnelOn = status?.enabled === true && status.mode === 'ngrok'
  useEffect(() => {
    if (!isSupported || !isTunnelOn) return
    const timer = setInterval(() => {
      api.assistantApiStatus!().then(result => { if (result.success) setStatus(result) }).catch(() => {})
    }, TUNNEL_REFRESH_MS)
    return () => clearInterval(timer)
  }, [api, isSupported, isTunnelOn])

  const run = async (task: () => Promise<unknown>) => {
    if (isBusy) return
    setIsBusy(true)
    try {
      await task()
    } catch {
      toast.error(TITLE, '요청을 처리하지 못했습니다')
    } finally {
      setIsBusy(false)
    }
  }

  const setEnabled = (isEnabled: boolean) => run(async () => apply(await api.assistantApiSetEnabled!(isEnabled)))
  const newToken = () => run(async () => apply(await api.assistantApiNewToken!()))
  const savePort = () => run(async () => {
    const value = Number(port)
    if (!Number.isInteger(value)) return void toast.error(TITLE, '포트는 숫자로 입력해 주세요.')
    if (apply(await api.assistantApiSetPort!(value))) toast.success(TITLE, '포트를 바꿨습니다')
  })
  const chooseMode = (mode: 'tailnet' | 'ngrok') => {
    if (mode === 'ngrok' && !status?.ngrok.consentAt) {
      setAgreed(false)
      setIsAsking(true)
      return
    }
    setIsAsking(false)
    run(async () => apply(await api.assistantApiSetMode!(mode)))
  }
  const agreeAndChoose = () => run(async () => {
    if (apply(await api.assistantApiSetMode!('ngrok', true))) setIsAsking(false)
  })
  const saveAuthtoken = () => run(async () => {
    if (apply(await api.assistantApiSetNgrokAuthtoken!(authtoken))) {
      setAuthtoken('')
      toast.success(TITLE, 'ngrok authtoken 을 암호화해 저장했습니다')
    }
  })
  const removeAuthtoken = () => run(async () => {
    if (apply(await api.assistantApiSetNgrokAuthtoken!(null))) toast.success(TITLE, 'ngrok authtoken 을 지웠습니다')
  })
  const openPage = (page: 'ngrok-signup' | 'ngrok-authtoken' | 'vc-redist') => {
    void api.assistantApiOpenPage?.(page)
  }

  if (!isSupported) return null
  if (!status) return <p className="mcp-state">불러오는 중…</p>

  const isNgrok = status.mode === 'ngrok'
  const tunnelState = status.ngrok.state
  const { stateText, problem } = connectionSummary(status, tunnelState === 'reconnecting')
  const base = status.url ?? (isNgrok ? 'https://<ngrok 주소>' : `http://<이 PC 의 Tailscale 주소>:${status.port}`)
  const maxWait = isNgrok ? 50 : 90

  return (
    <div className="mcp-settings remote-access">
      <section className="settings-section mcp-settings-group">
        <div className="mcp-group-heading">
          <h3 className="settings-section-title"><RiRobot2Line size={18} />AI 비서 API</h3>
          <div className="remote-access-summary">
            <span role="status" className={`mcp-state mcp-state-badge${status.isRunning && tunnelState !== 'reconnecting' ? ' running' : ''}`}>{stateText}</span>
            {status.url && (
              <span className="remote-access-address">
                <code>{status.url}</code>
                <CopyButton text={status.url} label="주소" />
              </span>
            )}
          </div>
        </div>
        <p className="settings-section-desc">
          AI 비서가 이 PC 의 로컬 터미널에서 돌고 있는 Claude Code·Codex 목록을 보고, 메시지를 보내고, 답장을 받습니다. 메시지는 에이전트의 메시지함으로만 들어가고 터미널에 직접 입력되지 않습니다.
        </p>
        <p className="remote-access-desc">켜면 AI 비서가 보낸 메시지로 에이전트가 이 PC 에서 명령을 실행할 수 있습니다. 토큰은 믿을 수 있는 곳에만 넣으세요.</p>
        <label className="mcp-toggle">
          <input type="checkbox" checked={status.enabled} disabled={isBusy} onChange={(event) => setEnabled(event.target.checked)} />
          <span>AI 비서 API 켜기</span>
        </label>
        {problem && (
          <div className="mcp-setup-result warning remote-retry">
            <span role="alert">{problem}</span>
            <button type="button" className="mcp-setup-btn" disabled={isBusy} onClick={() => setEnabled(true)}>
              {isBusy ? '확인 중…' : '다시 시도'}
            </button>
          </div>
        )}
        {isNgrok && status.enabled && tunnelState === 'reconnecting' && (
          <div className="mcp-setup-result warning">ngrok 연결이 끊겨 다시 잇는 중입니다. 주소는 그대로입니다.{status.ngrok.tunnelError ? ` ${status.ngrok.tunnelError}` : ''}</div>
        )}
      </section>

      <section className="mcp-field settings-section mcp-settings-group">
        <h3 className="settings-section-title mcp-field-label">연결 방식</h3>
        <label className="mcp-radio">
          <input type="radio" name="assistant-api-mode" checked={!isNgrok && !isAsking} disabled={isBusy} onChange={() => chooseMode('tailnet')} />
          <span className="mcp-radio-label">Tailscale (홈서버를 거쳐)</span>
          <span className="mcp-radio-desc">이 PC 의 Tailscale 주소에만 엽니다. 같은 Tailscale 에 있는 홈서버가 AI 비서의 요청을 전달합니다.</span>
        </label>
        <label className="mcp-radio">
          <input type="radio" name="assistant-api-mode" checked={isNgrok || isAsking} disabled={isBusy} onChange={() => chooseMode('ngrok')} />
          <span className="mcp-radio-label">인터넷 공개 (ngrok)</span>
          <span className="mcp-radio-desc">홈서버·Tailscale 없이 내 ngrok 무료 계정의 고정 주소(<code>https://…ngrok-free.dev</code>)로 엽니다. AI 비서가 그 주소를 바로 부릅니다.</span>
        </label>
        {isAsking && (
          <div className="remote-access-card">
            <div className="remote-access-card-text">
              <strong>ngrok 으로 인터넷에 공개하기 전에 확인하세요</strong>
              <ul className="remote-access-facts">
                <li>주소를 아는 누구나 요청을 보낼 수 있고, 막는 것은 토큰뿐입니다.</li>
                <li>ngrok(미국 회사)이 HTTPS 를 풀어 이 PC 로 넘겨 주므로, 지나가는 메시지·답장과 토큰을 볼 수 있는 자리에 있습니다.</li>
                <li>무료 계정은 한 달 요청 수와 전송량에 한도가 있고, 한 계정으로 한 곳에서만 열 수 있습니다.</li>
                <li>앱을 잠그거나 끄면 닫히고, 풀면 같은 주소로 다시 열립니다.</li>
              </ul>
              <label className="mcp-toggle">
                <input type="checkbox" checked={agreed} disabled={isBusy} onChange={(event) => setAgreed(event.target.checked)} />
                <span>이해했고, ngrok 으로 공개합니다</span>
              </label>
              <div className="mcp-setup-actions">
                <button type="button" className="mcp-setup-btn" disabled={isBusy || !agreed} onClick={agreeAndChoose}>ngrok 으로 바꾸기</button>
                <button type="button" className="mcp-setup-btn" disabled={isBusy} onClick={() => setIsAsking(false)}>취소</button>
              </div>
            </div>
          </div>
        )}
      </section>

      {isNgrok && (
        <section className="mcp-field settings-section mcp-settings-group">
          <h3 className="settings-section-title mcp-field-label">ngrok 계정</h3>
          {!status.ngrok.available && (
            <div className="mcp-setup-result warning">
              {status.ngrok.availabilityError}
              {status.ngrok.needsRuntime && (
                <div className="mcp-setup-actions">
                  <button type="button" className="mcp-setup-btn" onClick={() => openPage('vc-redist')}>
                    <RiExternalLinkLine size={16} />Visual C++ 재배포 패키지 받기
                  </button>
                </div>
              )}
            </div>
          )}
          {!status.ngrok.canSeal && (
            <div className="mcp-setup-result warning">이 PC 에서 운영체제 암호화를 쓸 수 없어 authtoken 을 저장할 수 없습니다.</div>
          )}
          <p className="remote-access-desc">
            {status.ngrok.hasAuthtoken
              ? 'authtoken 이 운영체제 암호화로 저장되어 있습니다. 바꾸려면 새 authtoken 을 넣으세요.'
              : '처음 한 번만: ngrok 에 무료로 가입하고, 대시보드의 Your Authtoken 을 복사해 아래에 넣으세요.'}
          </p>
          <div className="mcp-setup-actions">
            {!status.ngrok.hasAuthtoken && (
              <button type="button" className="mcp-setup-btn" onClick={() => openPage('ngrok-signup')}>
                <RiExternalLinkLine size={16} />ngrok 가입
              </button>
            )}
            <button type="button" className="mcp-setup-btn" onClick={() => openPage('ngrok-authtoken')}>
              <RiExternalLinkLine size={16} />authtoken 보기
            </button>
          </div>
          <div className="mcp-setup-actions">
            <input className="mcp-port-input assistant-api-authtoken" type="password" autoComplete="off" spellCheck={false} maxLength={200}
              value={authtoken} disabled={isBusy || !status.ngrok.canSeal} placeholder={status.ngrok.hasAuthtoken ? '저장된 authtoken 사용 중' : 'ngrok authtoken'}
              onChange={(event) => setAuthtoken(event.target.value)} aria-label="ngrok authtoken" />
            <button type="button" className="mcp-setup-btn" disabled={isBusy || !authtoken.trim() || !status.ngrok.canSeal} onClick={saveAuthtoken}>저장</button>
            {status.ngrok.hasAuthtoken && (
              <button type="button" className="mcp-setup-btn danger" disabled={isBusy} onClick={removeAuthtoken}>
                <RiDeleteBinLine size={16} />지우기
              </button>
            )}
          </div>
        </section>
      )}

      {status.enabled && (
        <>
          <section className="mcp-field settings-section mcp-settings-group">
            <h3 className="settings-section-title mcp-field-label">토큰</h3>
            <p className="remote-access-desc">
              {isNgrok ? 'AI 비서가' : '홈서버가'} 요청마다 <code>Authorization: Bearer &lt;토큰&gt;</code> 으로 보냅니다. 토큰은 만들 때 한 번만 보이고, 새로 만들면 이전 토큰은 바로 막힙니다. 만든 때: {dateLabel(status.tokenCreatedAt)}
            </p>
            <div className="mcp-setup-actions">
              <button type="button" className="mcp-setup-btn" disabled={isBusy} onClick={newToken}>
                <RiKey2Line size={16} />
                {status.hasToken ? '토큰 새로 만들기' : '토큰 만들기'}
              </button>
            </div>
            {token && (
              <div className="remote-access-card">
                <div className="remote-access-card-text">
                  <strong>지금 복사해 {isNgrok ? 'AI 비서' : '홈서버'}에 넣으세요</strong>
                  <span className="remote-access-address">
                    <code>{token}</code>
                    <CopyButton text={token} label="토큰" />
                  </span>
                  <span className="remote-access-note">이 창을 닫으면 다시 볼 수 없습니다. 다른 사람에게 보여 주지 마세요.</span>
                </div>
              </div>
            )}
          </section>

          {!isNgrok && (
            <section className="mcp-field settings-section mcp-settings-group">
              <h3 className="settings-section-title mcp-field-label">포트</h3>
              <div className="mcp-setup-actions">
                <input className="mcp-port-input" type="number" min={1024} max={65535} value={port} disabled={isBusy}
                  onChange={(event) => setPort(event.target.value)} aria-label="AI 비서 API 포트" />
                <button type="button" className="mcp-setup-btn" disabled={isBusy || port === String(status.port)} onClick={savePort}>저장</button>
              </div>
            </section>
          )}

          <section className="mcp-field settings-section mcp-settings-group">
            <h3 className="settings-section-title mcp-field-label">호출 방법</h3>
            {status.openApiUrl && (
              <p className="remote-access-desc">
                OpenAPI 설명(토큰 없이 읽힘): <code>{status.openApiUrl}</code> <CopyButton text={status.openApiUrl} label="OpenAPI 주소" />
              </p>
            )}
            <ul className="remote-access-facts">
              <li><code>GET {base}/v1/agents</code> 메시지를 받을 수 있는 에이전트 목록 (ID·종류·역할·상태·폴더 이름)</li>
              <li><code>POST {base}/v1/messages</code> 본문 <code>{'{"to":"claude-1","text":"…","requestId":"선택"}'}</code> → 메시지 ID</li>
              <li><code>GET {base}/v1/messages/&lt;ID&gt;?wait=30</code> 읽음 여부와 답장. <code>wait</code> 초(최대 {maxWait}) 동안 답장을 기다립니다. 받은 답장 수를 <code>since</code> 로 넘기면 그다음 답장을 기다립니다.</li>
            </ul>
          </section>
        </>
      )}

      <section className="settings-section mcp-settings-group">
        <h3 className="settings-section-title">AI 비서 API 보안 안내</h3>
        <ul className="remote-access-facts">
          <li>ezShell 이 켜져 있고 잠금이 풀려 있을 때만 열립니다. 잠그면 포트와 터널을 닫습니다.</li>
          {isNgrok
            ? <li>ngrok 방식은 이 PC 의 <code>127.0.0.1</code> 에만 열고, ngrok 터널로 들어온 요청만 받습니다. ngrok 은 지나가는 메시지와 토큰을 볼 수 있는 자리에 있습니다.</li>
            : <li>이 PC 의 Tailscale 주소에만 열리고, Tailscale 주소에서 온 요청만 받습니다.</li>}
          <li>브라우저에서 보낸 요청은 받지 않습니다. 토큰을 10번 틀린 주소는 5분 동안 막고, 메시지는 1분에 30개까지 받습니다.</li>
          <li>AI 비서에게는 에이전트의 폴더 경로 대신 폴더 이름만 알려 줍니다. 기록(<code>assistant-api.log</code>)에는 시각·주소·대상·글자 수만 남기고 메시지 내용은 남기지 않습니다.</li>
        </ul>
      </section>
    </div>
  )
}
