import { useCallback, useEffect, useState } from 'react'
import { RiFileCopyLine, RiKey2Line, RiRobot2Line } from 'react-icons/ri'
import { toast } from '../../stores/toastStore'
import type { AssistantApiStatus } from '../../types'
import '../Mcp/Mcp.css'
import '../RemoteAccess/RemoteAccess.css'

const TITLE = 'AI 비서 API'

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

/** The AI assistant API: the user's assistant, through their home server on Tailscale, messages the PC's agents */
export function AssistantApiSettings() {
  const api = window.electronAPI
  const isSupported = typeof api?.assistantApiStatus === 'function'
  const [status, setStatus] = useState<AssistantApiStatus | null>(null)
  const [isBusy, setIsBusy] = useState(false)
  const [token, setToken] = useState<string | null>(null)
  const [port, setPort] = useState('')

  const apply = useCallback((result: AssistantApiStatus | { success: false; error: string }): boolean => {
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

  if (!isSupported) return null
  if (!status) return <p className="mcp-state">불러오는 중…</p>

  const stateText = !status.enabled ? '꺼짐' : status.isRunning ? '켜짐' : '대기 중'
  const base = status.url ?? `http://<이 PC 의 Tailscale 주소>:${status.port}`

  return (
    <div className="mcp-settings remote-access">
      <section className="settings-section mcp-settings-group">
        <div className="mcp-group-heading">
          <h3 className="settings-section-title"><RiRobot2Line size={18} />AI 비서 API</h3>
          <div className="remote-access-summary">
            <span className={`mcp-state mcp-state-badge${status.isRunning ? ' running' : ''}`}>{stateText}</span>
            {status.url && (
              <span className="remote-access-address">
                <code>{status.url}</code>
                <button type="button" className="mcp-icon-btn" onClick={() => copyText(status.url!, '주소')} aria-label="주소 복사" title="주소 복사">
                  <RiFileCopyLine size={16} />
                </button>
              </span>
            )}
          </div>
        </div>
        <p className="settings-section-desc">
          AI 비서가 홈서버를 거쳐 이 PC 의 로컬 터미널에서 돌고 있는 Claude Code·Codex 목록을 보고, 메시지를 보내고, 답장을 받습니다. 메시지는 에이전트의 메시지함으로만 들어가고 터미널에 직접 입력되지 않습니다. Tailscale 로만 연결됩니다.
        </p>
        <p className="remote-access-desc">켜면 AI 비서가 보낸 메시지로 에이전트가 이 PC 에서 명령을 실행할 수 있습니다. 토큰은 믿을 수 있는 홈서버에만 넣으세요.</p>
        <label className="mcp-toggle">
          <input type="checkbox" checked={status.enabled} disabled={isBusy} onChange={(event) => setEnabled(event.target.checked)} />
          <span>AI 비서 API 켜기</span>
        </label>
        {!status.hasTailscale && (
          <div className="mcp-setup-result warning">
            이 PC 에서 Tailscale 주소를 찾지 못했습니다. Tailscale 을 켜고 로그인한 뒤 다시 켜세요.
          </div>
        )}
        {status.error && <p className="mcp-error">{status.error}</p>}
      </section>

      {status.enabled && (
        <>
          <section className="mcp-field settings-section mcp-settings-group">
            <h3 className="settings-section-title mcp-field-label">토큰</h3>
            <p className="remote-access-desc">
              홈서버가 요청마다 <code>Authorization: Bearer &lt;토큰&gt;</code> 으로 보냅니다. 토큰은 만들 때 한 번만 보이고, 새로 만들면 이전 토큰은 바로 막힙니다. 만든 때: {dateLabel(status.tokenCreatedAt)}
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
                  <strong>지금 복사해 홈서버에 넣으세요</strong>
                  <span className="remote-access-address">
                    <code>{token}</code>
                    <button type="button" className="mcp-icon-btn" onClick={() => copyText(token, '토큰')} aria-label="토큰 복사" title="토큰 복사">
                      <RiFileCopyLine size={16} />
                    </button>
                  </span>
                  <span className="remote-access-note">이 창을 닫으면 다시 볼 수 없습니다. 다른 사람에게 보여 주지 마세요.</span>
                </div>
              </div>
            )}
          </section>

          <section className="mcp-field settings-section mcp-settings-group">
            <h3 className="settings-section-title mcp-field-label">포트</h3>
            <div className="mcp-setup-actions">
              <input className="mcp-port-input" type="number" min={1024} max={65535} value={port} disabled={isBusy}
                onChange={(event) => setPort(event.target.value)} aria-label="AI 비서 API 포트" />
              <button type="button" className="mcp-setup-btn" disabled={isBusy || port === String(status.port)} onClick={savePort}>저장</button>
            </div>
          </section>

          <section className="mcp-field settings-section mcp-settings-group">
            <h3 className="settings-section-title mcp-field-label">호출 방법</h3>
            <ul className="remote-access-facts">
              <li><code>GET {base}/v1/agents</code> 메시지를 받을 수 있는 에이전트 목록 (ID·종류·역할·상태·폴더 이름)</li>
              <li><code>POST {base}/v1/messages</code> 본문 <code>{'{"to":"claude-1","text":"…","requestId":"선택"}'}</code> → 메시지 ID</li>
              <li><code>GET {base}/v1/messages/&lt;ID&gt;?wait=60</code> 읽음 여부와 답장. <code>wait</code> 초(최대 90) 동안 답장을 기다립니다. 받은 답장 수를 <code>since</code> 로 넘기면 그다음 답장을 기다립니다.</li>
            </ul>
          </section>
        </>
      )}

      <section className="settings-section mcp-settings-group">
        <h3 className="settings-section-title">AI 비서 API 보안 안내</h3>
        <ul className="remote-access-facts">
          <li>ezShell 이 켜져 있고 잠금이 풀려 있을 때만 열립니다. 잠그면 포트를 닫습니다.</li>
          <li>이 PC 의 Tailscale 주소에만 열리고, Tailscale 주소에서 온 요청만 받습니다. 브라우저에서 보낸 요청은 받지 않습니다.</li>
          <li>토큰을 10번 틀린 주소는 5분 동안 막고, 메시지는 1분에 30개까지 받습니다.</li>
          <li>AI 비서에게는 에이전트의 폴더 경로 대신 폴더 이름만 알려 줍니다. 기록(<code>assistant-api.log</code>)에는 시각·주소·대상·글자 수만 남기고 메시지 내용은 남기지 않습니다.</li>
        </ul>
      </section>
    </div>
  )
}
