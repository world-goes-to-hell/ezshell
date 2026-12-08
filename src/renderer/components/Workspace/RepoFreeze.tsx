// Freezing a repository from the "변경" tab (docs/plan/2026-11-28-agent-file-owners.md, 알리기): nothing is blocked;
// main sends the other agents of the repository an urgent request to stop, and a notice when it is lifted.
import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { RiNotification3Line } from 'react-icons/ri'
import { agentsInRepo, FREEZE_REASON_MAX, freezeLine, freezeReason } from '../../lib/fileOwners'
import { useAgentMessagesStore } from '../Terminal/AgentMessages'
import { toast } from '../../stores/toastStore'
import type { WorkspaceFreeze } from '../../types'

export function RepoFreeze({ top, freeze, onChanged, children }: {
  /** The repository (repo.top, as the commit takes) */
  top: string
  freeze: WorkspaceFreeze | null
  onChanged: () => void
  children?: ReactNode
}) {
  const agents = useAgentMessagesStore(state => state.snapshot.agents)
  const [open, setOpen] = useState(false)
  const [except, setExcept] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const scopeId = useId()
  const errorId = useId()
  const freezeApi = window.electronAPI.workspaceFileFreeze
  const canFreeze = typeof freezeApi === 'function'
  const showButton = canFreeze && !freeze && !open
  const status = freeze ? freezeLine(freeze) : ''

  const change = async (frozen: boolean, options: { except?: string; reason?: string } = {}) => {
    if (!canFreeze || busy) return false
    const failure = frozen ? '작업 중지를 요청하지 못했습니다.' : '작업 중지 요청을 해제하지 못했습니다.'
    setError(null)
    setBusy(true)
    try {
      const result = await freezeApi(top, frozen, options.except, options.reason)
      if (!result?.success) {
        setError(result?.error ? `${failure} ${result.error}` : failure)
        return false
      }
      toast.success(frozen ? '작업 중지 요청을 보냈습니다' : '작업 중지 요청을 해제했습니다')
      onChanged()
      return true
    } catch {
      setError(failure)
      return false
    } finally {
      setBusy(false)
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const checked = freezeReason(reason)
    if ('error' in checked) { setError(checked.error); return }
    if (await change(true, { except: except || undefined, reason: checked.reason })) {
      setOpen(false)
      setReason('')
    }
  }

  return (
    <>
      {canFreeze && freeze && (
        <div className="workspace-freeze-band">
          <RiNotification3Line size={14} aria-hidden="true" />
          <span className="workspace-freeze-line" role="status" title={status}>{status}</span>
          <button type="button" className="workspace-freeze-thaw" disabled={busy}
            aria-describedby={error ? errorId : undefined} onClick={() => void change(false)}>
            {busy ? '해제 중…' : error ? '해제 다시 시도' : '요청 해제'}
          </button>
          {error && <p id={errorId} className="workspace-freeze-error" role="alert">{error}</p>}
        </div>
      )}
      {(children || showButton) && (
        <div className="workspace-change-actions">
          {children}
          {showButton && (
            <button type="button" className="workspace-freeze-open" onClick={() => { setError(null); setOpen(true) }}
              title="이 저장소의 다른 에이전트에게 작업 중지를 요청합니다">
              <RiNotification3Line size={14} aria-hidden="true" /> 작업 중지 요청
            </button>
          )}
        </div>
      )}
      {canFreeze && !freeze && open && (
        <form className="workspace-freeze-form" onSubmit={submit} aria-label="작업 중지 요청" aria-describedby={scopeId}>
          <p className="workspace-freeze-note" id={scopeId}>
            이 저장소에서 일하는 Claude·Codex 에이전트에게 긴급 메시지를 보냅니다. 파일은 계속 편집할 수 있습니다.
          </p>
          <label className="workspace-freeze-field">
            <span>계속 작업할 에이전트</span>
            <select value={except} onChange={event => setExcept(event.target.value)} disabled={busy}>
              <option value="">없음 (모두에게 요청)</option>
              {agentsInRepo(agents, top).map(agent => <option key={agent.id} value={agent.id}>{agent.role ? `${agent.id} · ${agent.role}` : agent.id}</option>)}
            </select>
          </label>
          <label className="workspace-freeze-field">
            <span>이유</span>
            <input value={reason} maxLength={FREEZE_REASON_MAX} placeholder="예: origin/main 병합 중" disabled={busy}
              onChange={event => setReason(event.target.value)} spellCheck={false} autoComplete="off" />
          </label>
          {error && <p className="workspace-freeze-error" role="alert">{error}</p>}
          <div className="workspace-freeze-actions">
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => setOpen(false)}>취소</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? '보내는 중…' : '요청 보내기'}</button>
          </div>
        </form>
      )}
    </>
  )
}
