import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { RiErrorWarningLine, RiGlobalLine, RiRobot2Line, RiShieldKeyholeLine } from 'react-icons/ri'
import type { BrowserAgentControl, BrowserAgentDecision, BrowserAgentPermission } from '../../types'
import { browserAgentControlText, useBrowserAgentOpeningUpdates, useBrowserAgentTabs, useBrowserWorkTarget, useRecentBrowserWork } from '../../stores/browserAgentControlStore'
import { useTerminalStore } from '../../stores/terminalStore'
import { toast } from '../../stores/toastStore'
import './BrowserAgentControls.css'

export function BrowserAgentTabStatus({ tabId }: { tabId: string }) {
  const control = useBrowserAgentTabs(tabs => tabs.get(tabId)?.control)
  if (!control) return null
  const label = browserAgentControlText(control)
  return <span className="browser-agent-tab-status" data-paused={control.paused} title={label}>
    <RiRobot2Line aria-hidden="true" />
    <span>{label}</span>
  </span>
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
  if (!target || !recent) return null
  const { tabId, pageId, control, opening, active } = target
  async function showBrowser() {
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
  return <div className="browser-agent-pane-bar">
    <span role="status"><RiGlobalLine aria-hidden="true" />브라우저 조작 중…</span>
    <button type="button" className="btn-secondary" disabled={opening} title={opening ? '브라우저 탭을 여는 중입니다.' : undefined}
      onClick={() => void showBrowser()}>브라우저 보기</button>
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
    // Fetch pending requests after subscribing so a reload and incoming requests can overlap safely.
    void api.browserAgentPermissions().then(pending => {
      if (mounted) setRequests(current => Array.from(new Map(
        [...pending, ...current].filter(item => !closed.has(item.id)).map(item => [item.id, item])
      ).values()))
    }).catch(() => {}).finally(() => { loading = false })
    return () => { mounted = false; onRequest(); onClosed() }
  }, [])
  const next = requests[0]
  return next ? <SitePermission key={next.id} request={next}
    onDecided={() => setRequests(current => current.filter(item => item.id !== next.id))} /> : null
}
