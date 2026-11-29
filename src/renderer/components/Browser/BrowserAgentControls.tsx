import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { RiErrorWarningLine, RiGlobalLine, RiRobot2Line, RiShieldKeyholeLine } from 'react-icons/ri'
import type { BrowserAgentControl, BrowserAgentDecision, BrowserAgentHelpDecision, BrowserAgentHelpRequest, BrowserAgentPermission } from '../../types'
import { browserAgentControlText, useBrowserAgentOpeningUpdates, useBrowserAgentTabs, useBrowserWorkTarget, useRecentBrowserWork } from '../../stores/browserAgentControlStore'
import { useTerminalStore } from '../../stores/terminalStore'
import { toast, useToastStore } from '../../stores/toastStore'
import './BrowserAgentControls.css'

export function BrowserTabWorkIndicator({ tabId }: { tabId: string }) {
  const indicator = useBrowserAgentTabs(tabs => {
    const tab = tabs.get(tabId)
    const controls = tab?.group?.pages.map(page => page.agentControl) ?? [tab?.control]
    if (controls.some(control => control?.help)) return 'help'
    return controls.some(control => control?.busy) ? 'working' : null
  })
  if (indicator === 'help') return <span className="browser-tab-help-indicator" title="사용자 도움 요청">
    <RiErrorWarningLine aria-hidden="true" />도움 요청
  </span>
  if (!indicator) return null
  return <span className="browser-tab-work-indicator browser-work-effect" data-agent-work="working" role="img" aria-label="AI 작업 중" />
}

export async function focusBrowserPage(tabId: string, pageId: string, active: boolean) {
  try {
    if (!active) {
      const result = await window.electronAPI.browserAgentGroupSelect({ tabId, pageId })
      if (!result.success) return toast.error(result.error)
    }
    useTerminalStore.getState().focusTerminal(tabId)
  } catch {
    toast.error('브라우저 탭을 표시하지 못했습니다.')
  }
}

export function BrowserAgentHelpBar({ help, agentName, pageId, otherPage = false, onShowBrowser }: {
  help: BrowserAgentHelpRequest
  agentName: string
  pageId: string
  otherPage?: boolean
  onShowBrowser?: () => void
}) {
  const [pending, setPending] = useState(false)
  const start = `${agentName}가 ‘${help.task}’ 작업 중 `
  const end = '에서 막혔습니다'
  async function respond(decision: BrowserAgentHelpDecision) {
    setPending(true)
    try {
      const result = await window.electronAPI.browserAgentHelpRespond({ tabId: pageId, helpId: help.id, decision })
      if (result.success) toast.success(decision === 'resume' ? '브라우저 작업을 다시 맡겼습니다' : '브라우저 작업을 취소했습니다')
      else toast.error(result.error)
    } catch {
      toast.error('브라우저 도움 요청을 처리하지 못했습니다.')
    } finally {
      setPending(false)
    }
  }
  return <div className="browser-agent-help-bar">
    <div className="browser-agent-help-copy" role="status">
      <div className="browser-agent-help-source">
        <span className="browser-agent-help-label">
          <RiErrorWarningLine aria-hidden="true" />{otherPage ? '다른 페이지에서 도움 요청' : '도움 요청'}
        </span>
        <span className="browser-agent-help-origin" title={help.origin}>요청 사이트 <bdi dir="ltr">{help.origin}</bdi></span>
      </div>
      <span className="browser-agent-help-context" title={`${start}${help.blockedAt}${end}`}>
        {start}<strong>{help.blockedAt}</strong>{end}
      </span>
      <span className="browser-agent-help-request" title={help.request}>{help.request}</span>
    </div>
    <div className="browser-agent-help-actions">
      {onShowBrowser && <button type="button" className="btn-secondary" onClick={onShowBrowser}>브라우저 보기</button>}
      <button type="button" className="btn-primary" disabled={pending} onClick={() => void respond('resume')}>다 됐어요, 다시 맡기기</button>
      <button type="button" className="btn-secondary" disabled={pending} onClick={() => void respond('cancel')}>작업 취소</button>
    </div>
  </div>
}

export function BrowserAgentStrip({ pageId, control, onResume, onDirectInput }: {
  pageId: string
  control: BrowserAgentControl
  onResume: () => Promise<void>
  onDirectInput: (enabled: boolean) => Promise<void>
}) {
  const [pending, setPending] = useState(false)
  async function run(action: () => Promise<void>) {
    setPending(true)
    try { await action() } finally { setPending(false) }
  }
  return <>
    <div className="browser-agent-strip">
      <div className="browser-agent-strip-status" role="status">
        <RiRobot2Line aria-hidden="true" />
        <span className="browser-agent-strip-name" title={control.agentId}>{browserAgentControlText(control)}</span>
        {control.step && <span className="browser-agent-step" title={control.step}>{control.step}</span>}
      </div>
      {control.paused && <button type="button" className="btn-secondary" disabled={pending} onClick={() => void run(onResume)}>다시 맡기기</button>}
      {control.busy && <div className="browser-agent-strip-actions">
        <button type="button" className={`browser-agent-direct-toggle ${control.directInput ? 'btn-secondary' : 'btn-primary'}`}
          disabled={pending} onClick={() => void run(() => onDirectInput(!control.directInput))}>
          {control.directInput ? '다시 막기' : '직접 조작하기'}
        </button>
        <StopBrowserWork pageId={pageId} control={control} />
      </div>}
    </div>
    {control.busy && control.directInput && <div className="browser-agent-view-warning" role="status">
      <RiErrorWarningLine aria-hidden="true" />[주의] 조작 중인 화면을 직접 조작하면 오동작이 발생할 수 있습니다. 클릭·입력하면 에이전트 조작이 잠시 멈춥니다.
    </div>}
  </>
}

function StopBrowserWork({ pageId, control }: { pageId: string; control: BrowserAgentControl }) {
  const [pending, setPending] = useState(false)
  async function stop() {
    setPending(true)
    try {
      const result = await window.electronAPI.browserAgentStopWork({ tabId: pageId, agentId: control.agentId })
      if (result.success) toast.success(`${control.role || control.agentId}의 브라우저 작업을 중지했습니다`)
      else toast.error(result.error)
    } catch {
      toast.error('브라우저 작업을 중지하지 못했습니다.')
    } finally {
      setPending(false)
    }
  }
  return <button type="button" className="btn-secondary" disabled={pending} onClick={() => void stop()}>작업 중지</button>
}

export function AgentBrowserPaneBar({ agentId }: { agentId: string }) {
  const target = useBrowserWorkTarget(agentId)
  const recent = useRecentBrowserWork(target?.control)
  if (!target) return null
  const { tabId, pageId, control, opening, active } = target
  const showBrowser = () => void focusBrowserPage(tabId, pageId, active)
  if (control.help) return <BrowserAgentHelpBar key={control.help.id} help={control.help} agentName={control.role || control.agentId}
    pageId={pageId} onShowBrowser={showBrowser} />
  if (!recent) return null
  return <div className="browser-agent-pane-bar">
    <span role="status"><RiGlobalLine aria-hidden="true" />브라우저 조작 중…</span>
    <button type="button" className="btn-secondary" disabled={opening} title={opening ? '브라우저 탭을 여는 중입니다.' : undefined}
      onClick={showBrowser}>브라우저 보기</button>
    <StopBrowserWork pageId={pageId} control={control} />
  </div>
}

function SitePermission({ request, onDecided }: { request: BrowserAgentPermission; onDecided: () => void }) {
  const deny = useRef<HTMLButtonElement>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  async function decide(decision: BrowserAgentDecision) {
    if (pending) return
    setPending(true)
    setError('')
    try {
      const result = await window.electronAPI.browserAgentPermissionDecide({ id: request.id, decision })
      if (result.success) onDecided()
      else setError(result.error)
    } catch {
      setError('사이트 접근 허락을 처리하지 못했습니다.')
    } finally {
      setPending(false)
    }
  }

  return <Dialog.Root open>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-overlay browser-agent-permission-overlay" />
      <Dialog.Content role="alertdialog" className="modal-content browser-agent-permission"
        onOpenAutoFocus={event => { event.preventDefault(); deny.current?.focus() }}
        onPointerDownOutside={event => event.preventDefault()}
        onEscapeKeyDown={event => { event.preventDefault(); void decide('deny') }}>
        <Dialog.Title className="modal-title"><RiShieldKeyholeLine size={20} aria-hidden="true" />브라우저 사이트 사용 허락</Dialog.Title>
        <Dialog.Description asChild>
          <div>
            <strong>{request.role ? `${request.role} (${request.agentId})` : request.agentId}</strong> 에이전트가 다음 사이트를 브라우저로 쓰려고 합니다.
            <code className="browser-agent-permission-origin" dir="ltr">{request.origin}</code>
          </div>
        </Dialog.Description>
        {error && <p className="browser-agent-permission-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" ref={deny} className="btn-secondary modal-btn" disabled={pending} onClick={() => void decide('deny')}>거부</button>
          <button type="button" className="btn-secondary modal-btn" disabled={pending} onClick={() => void decide('always')}>늘 허락</button>
          <button type="button" className="btn-primary modal-btn" disabled={pending} onClick={() => void decide('once')}>이번만</button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

export function BrowserAgentPermissions() {
  useBrowserAgentOpeningUpdates()
  const [requests, setRequests] = useState<BrowserAgentPermission[]>([])
  useEffect(() => {
    const api = window.electronAPI
    const closed = new Set<string>()
    let loading = true
    let mounted = true
    const onRequest = api.onBrowserAgentPermission(request => {
      setRequests(current => current.some(item => item.id === request.id) ? current : [...current, request])
    })
    const onClosed = api.onBrowserAgentPermissionClosed(id => {
      if (loading) closed.add(id)
      setRequests(current => current.filter(item => item.id !== id))
    })
    const offDownload = api.onBrowserAgentDownloadBlocked(({ filename }) => {
      useToastStore.getState().addToast({ type: 'warning', title: '브라우저 다운로드가 차단되었습니다',
        message: filename, browserOverlay: true })
    })
    // Fetch pending requests after subscribing so a reload and incoming requests can overlap safely.
    void api.browserAgentPermissions().then(pending => {
      if (mounted) setRequests(current => Array.from(new Map(
        [...pending, ...current].filter(item => !closed.has(item.id)).map(item => [item.id, item])
      ).values()))
    }).catch(() => {}).finally(() => { loading = false })
    return () => { mounted = false; onRequest(); onClosed(); offDownload() }
  }, [])
  const next = requests[0]
  return next ? <SitePermission key={next.id} request={next}
    onDecided={() => setRequests(current => current.filter(item => item.id !== next.id))} /> : null
}
