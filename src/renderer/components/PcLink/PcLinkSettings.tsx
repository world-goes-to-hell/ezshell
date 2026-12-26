import { useCallback, useEffect, useState } from 'react'
import { RiComputerLine, RiDeleteBinLine, RiFileCopyLine, RiLinksLine, RiShieldKeyholeLine } from 'react-icons/ri'
import { toast } from '../../stores/toastStore'
import { useSessionStore } from '../../stores/sessionStore'
import type { PcLinkResult, PcLinkStatus, PcLinkVia } from '../../lib/pcLink'
import type { QrMatrix } from '../../types'
import { QrCode, copyText } from '../RemoteAccess/RemoteAccessSettings'
import '../Mcp/Mcp.css'
import '../RemoteAccess/RemoteAccess.css'
import './PcLink.css'

const TITLE = 'PC 연동'

const VIA_LABELS: Record<PcLinkVia, string> = {
  direct: 'Tailscale 직접 연결',
  ssh: '상대 PC 에 SSH 로 접속',
  relay: '두 PC 가 모두 접속하는 SSH 서버를 거쳐서'
}
const KIND_LABELS = { direct: 'Tailscale', tunnel: 'SSH 경유', loopback: '상대가 연 길' }

export function PcLinkSettings() {
  const api = window.electronAPI
  const isSupported = typeof api?.pcLinkStatus === 'function'
  const sessions = useSessionStore(state => state.sessions)
  const [status, setStatus] = useState<PcLinkStatus | null>(null)
  const [isBusy, setIsBusy] = useState(false)
  const [name, setName] = useState('')
  const [authenticator, setAuthenticator] = useState<{ secret: string; qr: QrMatrix } | null>(null)
  const [link, setLink] = useState<string | null>(null)
  const [pasted, setPasted] = useState('')
  const [via, setVia] = useState<PcLinkVia>('ssh')
  const [viaSessionId, setViaSessionId] = useState('')
  const [otp, setOtp] = useState('')
  const [confirmingId, setConfirmingId] = useState<string | null>(null)

  const apply = useCallback((result: PcLinkResult<PcLinkStatus>): boolean => {
    if (!result.success) {
      toast.error(TITLE, result.error)
      return false
    }
    setStatus(result)
    if (!result.enabled) {
      setLink(null)
      setAuthenticator(null)
    }
    return true
  }, [])

  const reload = useCallback(() => {
    if (!isSupported) return
    api.pcLinkStatus!().then(apply).catch(() => toast.error(TITLE, '상태를 불러오지 못했습니다'))
  }, [api, isSupported, apply])

  useEffect(() => {
    reload()
    return api?.onPcLinkChanged?.(reload)
  }, [api, reload])

  useEffect(() => { setName(status?.name ?? '') }, [status?.name])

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

  const setEnabled = (isEnabled: boolean) => run(async () => apply(await api.pcLinkSetEnabled!(isEnabled)))
  const saveName = () => { if (status && name.trim() !== status.name) void run(async () => apply(await api.pcLinkSetName!(name))) }
  const setRelay = (sessionId: string) => run(async () => apply(await api.pcLinkSetRelay!(sessionId || null)))

  const createLink = () => run(async () => {
    const result = await api.pcLinkCreateLink!()
    if (!result.success) return void toast.error(TITLE, result.error)
    setLink(result.link)
  })

  const toggleAuthenticator = () => {
    if (authenticator) return setAuthenticator(null)
    return run(async () => {
      const result = await api.pcLinkAuthenticator!()
      if (!result.success) return void toast.error(TITLE, result.error)
      setAuthenticator({ secret: result.secret, qr: result.qr })
    })
  }

  const add = () => run(async () => {
    const result = await api.pcLinkAdd!(pasted, { kind: via, sessionId: via === 'direct' ? null : viaSessionId }, otp)
    if (!apply(result) || !result.success) return
    setPasted('')
    setOtp('')
    toast.success(TITLE, `${result.added} 를 연동했습니다`)
  })

  const remove = (peerId: string) => run(async () => {
    setConfirmingId(null)
    apply(await api.pcLinkRemove!(peerId))
  })

  if (!isSupported) return <p className="mcp-transfer-empty">앱을 다시 시작하면 사용할 수 있습니다.</p>
  if (!status) return <p className="mcp-state">불러오는 중…</p>

  const sessionName = (id: string | null) => sessions.find(session => session.id === id)?.name ?? '삭제된 세션'
  const sessionOptions = sessions.map(session => <option key={session.id} value={session.id}>{session.name || session.host}</option>)
  const canAdd = pasted.trim() !== '' && /^\d{6}$/.test(otp.trim()) && (via === 'direct' || viaSessionId !== '')
  const failing = status.publishing.filter(item => !item.isUp && item.error)

  return (
    <div className="mcp-settings remote-access pc-link">
      <section className="settings-section mcp-settings-group">
        <div className="mcp-group-heading">
          <h3 className="settings-section-title"><RiComputerLine size={18} />PC 연동 (다른 PC 의 ezShell)</h3>
          <span role="status" className={`mcp-state mcp-state-badge${status.isRunning ? ' running' : ''}`}>{status.isRunning ? '연동 가능' : '꺼짐'}</span>
        </div>
        <p className="settings-section-desc">
          연동한 PC 끼리는 서로의 저장 세션으로 접속하고 켜 둔 SSH 탭을 이어 씁니다. 한 번 연동하면 해제할 때까지 코드 없이 접속합니다.
          앱을 직접 잠그면 접속이 끊깁니다.
        </p>
        <label className="mcp-toggle">
          <input type="checkbox" checked={status.enabled} disabled={isBusy} onChange={event => setEnabled(event.target.checked)} />
          <span>PC 연동 사용</span>
        </label>
        {status.error && <div className="mcp-setup-result warning"><span role="alert">{status.error}</span></div>}
        {status.enabled && (
          <label className="pc-link-field">
            <span>이 PC 의 이름</span>
            <input value={name} maxLength={40} disabled={isBusy} onChange={event => setName(event.target.value)} onBlur={saveName} />
          </label>
        )}
      </section>

      {status.enabled && (
        <>
          <section className="mcp-field settings-section mcp-settings-group">
            <h3 className="settings-section-title mcp-field-label">상대 PC 에서 이 PC 를 연동하려면</h3>
            <p className="remote-access-desc">
              인증 앱에 이 PC 를 등록해 두고, 연동 링크를 만들어 상대 PC 에 붙여넣으세요. 링크는 24시간 동안 한 번 쓸 수 있고,
              붙여넣을 때 이 PC 의 인증 앱 코드를 함께 입력합니다.
            </p>
            <label className="pc-link-field">
              <span>중계 SSH 서버 (두 PC 가 서로 직접 닿지 못할 때)</span>
              <select value={status.relaySessionId ?? ''} disabled={isBusy} onChange={event => setRelay(event.target.value)}>
                <option value="">쓰지 않음</option>
                {sessionOptions}
              </select>
            </label>
            <div className="mcp-setup-actions">
              <button type="button" className="mcp-setup-btn" disabled={isBusy} onClick={toggleAuthenticator}>
                <RiShieldKeyholeLine size={16} />{authenticator ? '인증 앱 QR 숨기기' : '인증 앱 QR 보기'}
              </button>
              <button type="button" className="mcp-setup-btn" disabled={isBusy || !status.isRunning} onClick={createLink}>
                <RiLinksLine size={16} />{link ? '연동 링크 새로 만들기' : '연동 링크 만들기'}
              </button>
            </div>
            {authenticator && (
              <div className="remote-access-card">
                <QrCode matrix={authenticator.qr} label="PC 연동 인증 앱 등록 QR" />
                <div className="remote-access-card-text">
                  <strong>인증 앱에서 QR 을 찍으세요</strong>
                  <span className="remote-access-address"><code>{authenticator.secret}</code></span>
                  <span className="remote-access-note">이 QR 과 키는 다른 사람에게 보여 주지 마세요.</span>
                </div>
              </div>
            )}
            {link && (
              <div className="pc-link-result">
                <code>{link}</code>
                <button type="button" className="mcp-setup-btn" onClick={() => copyText(link, '연동 링크')}>
                  <RiFileCopyLine size={16} />링크 복사
                </button>
                <span className="remote-access-note">이 링크는 연동할 PC 에만 전달하세요.</span>
              </div>
            )}
          </section>

          <section className="mcp-field settings-section mcp-settings-group">
            <h3 className="settings-section-title mcp-field-label">다른 PC 연동하기</h3>
            <label className="pc-link-field">
              <span>상대 PC 에서 만든 연동 링크</span>
              <textarea rows={3} value={pasted} spellCheck={false} placeholder="ezshell-link:…" onChange={event => setPasted(event.target.value)} />
            </label>
            <label className="pc-link-field">
              <span>연결 방식</span>
              <select value={via} onChange={event => setVia(event.target.value as PcLinkVia)}>
                {(Object.keys(VIA_LABELS) as PcLinkVia[]).map(kind => <option key={kind} value={kind}>{VIA_LABELS[kind]}</option>)}
              </select>
            </label>
            {via !== 'direct' && (
              <label className="pc-link-field">
                <span>{via === 'ssh' ? '상대 PC 의 저장 세션' : '중계 서버의 저장 세션'}</span>
                <select value={viaSessionId} onChange={event => setViaSessionId(event.target.value)}>
                  <option value="">고르세요</option>
                  {sessionOptions}
                </select>
              </label>
            )}
            <label className="pc-link-field">
              <span>상대 PC 의 인증 앱 코드 6자리</span>
              <input value={otp} inputMode="numeric" maxLength={6} autoComplete="one-time-code" onChange={event => setOtp(event.target.value.replace(/\D/g, ''))} />
            </label>
            <div className="mcp-setup-actions">
              <button type="button" className="mcp-setup-btn" disabled={isBusy || !canAdd || !status.isRunning} onClick={add}>
                <RiLinksLine size={16} />{isBusy ? '처리 중…' : '연동'}
              </button>
            </div>
          </section>

          <section className="mcp-field settings-section mcp-settings-group">
            <h3 className="settings-section-title mcp-field-label">연동한 PC</h3>
            {status.peers.length === 0 && <p className="mcp-transfer-empty">연동한 PC 가 없습니다.</p>}
            {failing.map(item => (
              <div key={item.sessionId} className="mcp-setup-result warning">
                <span role="alert">{sessionName(item.sessionId)} 에 길을 열지 못해 다시 시도하는 중입니다. {item.error}</span>
              </div>
            ))}
            <ul className="pc-link-peers">
              {status.peers.map(peer => (
                <li key={peer.id}>
                  <strong>{peer.name}</strong>
                  <span>
                    {KIND_LABELS[peer.kind]}{peer.viaSessionId ? ` · ${sessionName(peer.viaSessionId)}` : ''}
                    {peer.isConnectedHere ? ' · 이 PC 에 접속 중' : ''}
                  </span>
                  {confirmingId === peer.id ? (
                    <button type="button" className="mcp-setup-btn" disabled={isBusy} onClick={() => remove(peer.id)}>해제 확인</button>
                  ) : (
                    <button type="button" className="mcp-icon-btn" aria-label={`${peer.name} 연동 해제`} title="연동 해제" onClick={() => setConfirmingId(peer.id)}>
                      <RiDeleteBinLine size={16} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  )
}
