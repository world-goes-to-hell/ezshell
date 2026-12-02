import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { RiSendPlaneLine } from 'react-icons/ri'
import { agentIdentityLabel } from '../../lib/agentIdentity'
import { toast } from '../../stores/toastStore'
import type { AgentMessageSession } from '../../types'
import { useAgentMessagesStore } from '../Terminal/AgentMessages'
import { AgentTargetPicker } from './AgentTargetPicker'

export const MAX_COPIED_TEXT_LENGTH = 8000

interface CopiedTextAgentDialogProps {
  copiedText: string
  onClose: () => void
  title?: string
  deliver?: typeof window.electronAPI.agentMessageSendCopiedText
  additionalFields?: ReactNode
  sendBlocked?: boolean
  availableAgents?: AgentMessageSession[]
}

export function CopiedTextAgentDialog({ copiedText, onClose, title = '복사한 내용 보내기', deliver, additionalFields, sendBlocked, availableAgents }: CopiedTextAgentDialogProps) {
  const allAgents = useAgentMessagesStore(state => state.snapshot.agents)
  const agents = (availableAgents ?? allAgents).filter(agent => agent.active && (agent.mcpConnected || agent.status === 'sleeping'))
  const [agentId, setAgentId] = useState('')
  // The picker's project of the chosen agent: remembered as the last place sent to
  const [folder, setFolder] = useState<string | null>(null)
  const [text, setText] = useState(copiedText)
  const [sending, setSending] = useState(false)
  const inFlight = useRef(false)
  const recipientSection = useRef<HTMLDivElement>(null)
  const [recipientRequired, setRecipientRequired] = useState(false)
  const [error, setError] = useState('')
  const recipientLabelId = useId()
  const recipientErrorId = useId()
  const textId = useId()
  const statusId = useId()
  const recipient = agents.find(agent => agent.id === agentId)
  const showRecipientError = recipientRequired && !recipient
  const tooLong = text.length > MAX_COPIED_TEXT_LENGTH

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlight.current || !text.trim() || tooLong || sendBlocked) return
    if (!recipient) {
      setError('')
      setRecipientRequired(true)
      const section = recipientSection.current
      const target = section?.querySelector<HTMLElement>('.agent-target-agent:enabled') ??
        section?.querySelector<HTMLElement>('.agent-target-search:enabled') ?? section
      target?.focus()
      return
    }

    inFlight.current = true
    setSending(true)
    setError('')
    try {
      const result = await (deliver ?? window.electronAPI.agentMessageSendCopiedText)(recipient.id, text, folder ?? undefined)
      if (result.success) {
        toast.success('에이전트에 보냈습니다', agentIdentityLabel(recipient))
        onClose()
      } else {
        setError(result.error)
      }
    } catch {
      setError('에이전트에 보내지 못했습니다.')
    } finally {
      inFlight.current = false
      setSending(false)
    }
  }

  return (
    <Dialog.Root open onOpenChange={open => { if (!open && !sending) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="modal-content copied-text-agent-dialog" aria-describedby={undefined}>
          <Dialog.Title className="modal-title"><RiSendPlaneLine aria-hidden />{title}</Dialog.Title>
          <form onSubmit={send}>
            <div className="form-group" ref={recipientSection} role="group" tabIndex={-1}
              aria-labelledby={recipientLabelId} aria-describedby={showRecipientError ? recipientErrorId : undefined}>
              <span className="form-label" id={recipientLabelId}>받을 에이전트</span>
              {showRecipientError && <p className="copied-text-agent-error" id={recipientErrorId} role="alert">
                {agents.length ? '받을 에이전트를 선택해 주세요.' : '에이전트를 연 뒤 다시 시도해 주세요.'}
              </p>}
              <AgentTargetPicker agents={agents} agentId={recipient?.id ?? null} disabled={sending}
                onChange={(id, place) => { setAgentId(id); setFolder(place); setRecipientRequired(false); setError('') }} />
            </div>
            <div className="form-group">
              <label htmlFor={textId}>보낼 내용</label>
              <textarea id={textId} value={text} rows={8} readOnly={sending} spellCheck={false}
                aria-describedby={tooLong ? statusId : undefined} aria-invalid={tooLong || undefined}
                onChange={event => { setText(event.target.value); setError('') }} />
              {tooLong && <p id={statusId} role="status">보낼 내용을 8,000자 이하로 줄여 주세요.</p>}
            </div>
            {additionalFields && <fieldset className="copied-text-extra-fields" disabled={sending}>{additionalFields}</fieldset>}
            {error && <p className="copied-text-agent-error" role="alert">{error}</p>}
            <div className="modal-actions">
              <Dialog.Close className="modal-btn btn-secondary" disabled={sending}>취소</Dialog.Close>
              <button type="submit" className="modal-btn btn-primary" disabled={!text.trim() || tooLong || sending || sendBlocked}>
                {sending ? '보내는 중…' : '보내기'}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
