import type { ReactNode } from 'react'
import { agentIdentityStatus, agentIdentityTooltip, localAgentName, messagesUnreachable } from '../../lib/agentIdentity'
import { localAgentPaneLocation } from '../../lib/localPaneShells'
import { focusTabPane } from '../../lib/paneFocus'
import { MAIN_PANE } from '../../lib/splitTree'
import { tabHost } from '../../lib/tabHosts'
import { useTerminalStore } from '../../stores/terminalStore'
import type { AgentMessageSession, LocalAgentStatus } from '../../types'
import { isAgentWorking, useAgentMessagesStore } from '../Terminal/AgentMessages'
import { LocalAgentStatusIcons } from '../ui/LocalAgentStatusIcons'

const presentation = {
  unknown: '상태 미확인', starting: '시작 중', idle: '대기', working: '작업 중', blocked: '응답 필요',
  reply: '답장 대기', error: '오류', ended: '종료', sleeping: '잠듦'
} satisfies Record<LocalAgentStatus | 'reply', string>

export function localAgentAppearance(agent: AgentMessageSession, { compact = false } = {}) {
  const { status } = agentIdentityStatus(agent)
  const label = presentation[status]
  // With the role the user or agent gave it (에이전트 메시지 · 채팅 머리줄에서 바꿈)
  const name = localAgentName(agent)
  const statusDescription = `${label}${status === 'error' && agent.exitCode ? ` (종료 코드 ${agent.exitCode})` : ''}`
  const description = `${name} · ${statusDescription}`
  const icons = <LocalAgentStatusIcons id={agent.id} kind={agent.kind} status={status} compact={compact} />
  return { status, name, label, description, icons }
}

/** `trailing`: the split tab's fixed session count, alongside the scrollable agent chips. */
export function LocalSessionAgents({ tabId, trailing }: { tabId: string; trailing?: ReactNode }) {
  const agents = useAgentMessagesStore(state => state.snapshot.agents)
  const paneTabs = useAgentMessagesStore(state => state.panes)
  const tab = useTerminalStore(state => state.terminals.get(tabId))
  const focusTerminal = useTerminalStore(state => state.focusTerminal)
  const sessionAgents = agents.filter(agent => paneTabs[agent.shellId] === tabId)
  if (sessionAgents.length === 0 && !trailing) return null

  return (
    <div className="local-agent-strip" role="group" aria-label="이 세션의 에이전트">
      <div className="local-agent-scroll">
        {sessionAgents.map(agent => {
          const { status, icons } = localAgentAppearance(agent, { compact: true })
          const tooltip = agentIdentityTooltip(agent, localAgentPaneLocation(tab, agent))
          return (
            <button
              key={agent.id}
              type="button"
              className="local-agent-chip"
              data-agent-id={agent.id}
              data-agent-kind={agent.kind}
              data-agent-work={isAgentWorking(agent) ? 'working' : 'idle'}
              data-status={status}
              data-messages={messagesUnreachable(agent) ? 'unreachable' : undefined}
              {...tooltip}
              aria-label={tooltip.title.replace(/\n/g, ', ')}
              onClick={() => {
                const pane = tabHost(tabId).querySelector<HTMLElement>(`[data-local-shell-id="${CSS.escape(agent.shellId)}"]`)
                focusTabPane(focusTerminal, tabId, pane?.dataset.pane ?? MAIN_PANE)
              }}
            >
              {icons}
            </button>
          )
        })}
      </div>
      {trailing}
    </div>
  )
}
