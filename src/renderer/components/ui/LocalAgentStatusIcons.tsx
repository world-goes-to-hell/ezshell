import { FaExclamation } from 'react-icons/fa'
import { RiChat1Line, RiCircleLine, RiErrorWarningLine, RiHourglassLine, RiMoonLine, RiPlayCircleLine,
  RiPlayFill, RiRecordCircleLine, RiStopCircleLine, RiTimeLine } from 'react-icons/ri'
import type { AgentMessageKind, LocalAgentStatus } from '../../types'
import { agentIdentityColor } from '../../lib/agentIdentity'
import { AGENT_PROVIDER_ICONS } from './agentProviderIcons'

type Status = LocalAgentStatus | 'reply'
const icons = {
  unknown: RiCircleLine, starting: RiHourglassLine, idle: RiRecordCircleLine, working: RiPlayCircleLine,
  blocked: RiChat1Line, reply: RiTimeLine, error: RiErrorWarningLine, ended: RiStopCircleLine, sleeping: RiMoonLine
} satisfies Record<Status, typeof RiCircleLine>

const compactIcons: Partial<Record<Status, typeof RiCircleLine>> = { working: RiPlayFill, blocked: FaExclamation }

export function LocalAgentStatusIcons({ id, kind, status, compact = false }: {
  id: string; kind: AgentMessageKind; status: Status; compact?: boolean
}) {
  const StatusIcon = (compact && compactIcons[status]) || icons[status]
  const ProviderIcon = AGENT_PROVIDER_ICONS[kind]
  const color = compact ? { color: agentIdentityColor(id) } : undefined
  const mark = compact && status === 'idle'
    ? <span className="local-agent-status local-agent-status-dot" style={color} />
    : <StatusIcon className="local-agent-status" size={12} style={color} />
  const provider = <ProviderIcon className="local-agent-provider" size={14} />
  return <span className="local-agent-icons" data-status={status} data-agent-kind={kind} aria-hidden>
    {compact ? <>{provider}{mark}</> : <>{mark}{provider}</>}
  </span>
}
