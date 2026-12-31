import { useMemo, useState } from 'react'
import { RiArrowRightSLine, RiChat1Line, RiComputerLine, RiFolder3Line } from 'react-icons/ri'
import { getLocalPaneShellId } from '../../lib/localPaneShells'
import { focusTabPane } from '../../lib/paneFocus'
import { MAIN_PANE, paneIds, type PaneId } from '../../lib/splitTree'
import { useTerminalStore, type TerminalInfo } from '../../stores/terminalStore'
import type { AgentMessageSession } from '../../types'
import { useAgentMessagesStore } from '../Terminal/AgentMessages'
import type { ProjectNode } from './LocalProjectsTree'
import { localAgentAppearance } from './LocalSessionAgents'

interface OpenSession { tabId: string; pane: PaneId; tabName: string; agent?: AgentMessageSession }

/** Every open local session: a project's row opens its sessions in place, a session's row goes to its pane. */
export function LocalOpenSessions({ locals, projects, projectByTab, tabNameOf }: {
  locals: readonly [string, TerminalInfo][]
  projects: readonly ProjectNode[]
  projectByTab: ReadonlyMap<string, ProjectNode>
  tabNameOf: (terminal: TerminalInfo) => string
}) {
  const agents = useAgentMessagesStore(state => state.snapshot.agents)
  const focusTerminal = useTerminalStore(state => state.focusTerminal)
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const groups = useMemo(() => {
    const agentByShell = new Map(agents.filter(agent => agent.active).map(agent => [agent.shellId, agent]))
    const byProject = new Map<ProjectNode | null, OpenSession[]>()
    for (const [tabId, terminal] of locals) {
      const project = projectByTab.get(tabId) ?? null
      const panes = terminal.splitTree ? paneIds(terminal.splitTree) : [MAIN_PANE]
      const sessions = panes.map(pane => ({
        tabId, pane, tabName: tabNameOf(terminal), agent: agentByShell.get(getLocalPaneShellId(tabId, pane) ?? '')
      }))
      byProject.set(project, [...(byProject.get(project) ?? []), ...sessions])
    }
    return [...projects, null].flatMap(project => {
      const sessions = byProject.get(project)
      return sessions ? [{ key: project?.folder ?? 'other', project, sessions, name: project?.name ?? '다른 로컬 터미널' }] : []
    })
  }, [agents, locals, projects, projectByTab, tabNameOf])

  const total = groups.reduce((sum, group) => sum + group.sessions.length, 0)
  if (!total) return null
  const goTo = ({ tabId, pane }: OpenSession) => focusTabPane(focusTerminal, tabId, pane)
  const toggle = (key: string) => setOpened(current => {
    const next = new Set(current)
    if (!next.delete(key)) next.add(key)
    return next
  })

  return (
    <section className="local-open-sessions" aria-label="열린 세션 요약">
      <details>
        <summary className="local-open-sessions-toggle">
          <RiComputerLine size={15} aria-hidden="true" />
          <span>열린 세션</span>
          <span className="local-open-sessions-count">{total}세션</span>
          <RiArrowRightSLine size={14} className="local-open-sessions-chevron" aria-hidden="true" />
        </summary>
        <ul className="local-open-sessions-list">
          {groups.map(({ key, project, name, sessions }) => {
            const expanded = opened.has(key)
            return (
              <li key={key}>
                <button type="button" className="local-open-sessions-jump" aria-expanded={expanded} onClick={() => toggle(key)} title={name}>
                  {project ? <RiFolder3Line size={14} aria-hidden="true" /> : <RiComputerLine size={14} aria-hidden="true" />}
                  <span className="local-open-sessions-name">{name}</span>
                  <span className="local-open-sessions-count">{sessions.length}세션</span>
                  <RiArrowRightSLine size={14} className="local-open-sessions-chevron" aria-hidden="true" />
                </button>
                {expanded && (
                  <ul className="local-open-sessions-list" aria-label={`${name} 의 열린 세션`}>
                    {sessions.map(session => {
                      const agent = session.agent && localAgentAppearance(session.agent, { compact: true })
                      return (
                        <li key={`${session.tabId}:${session.pane}`}>
                          <button type="button" className="local-open-sessions-session" onClick={() => goTo(session)}
                            title={`${session.tabName}${agent ? ` · ${agent.description}` : ''}`}>
                            {agent?.icons ?? <RiComputerLine size={14} aria-hidden="true" />}
                            <span className="local-open-sessions-name">{agent?.name ?? session.tabName}</span>
                            <span className="local-open-sessions-count">{agent?.label ?? '터미널'}</span>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      </details>
      {groups.map(({ key, name, sessions }) => {
        const waiting = sessions.filter(session => session.agent?.status === 'blocked')
        return waiting.length ? (
          <button key={key} type="button" className="local-open-sessions-attention" onClick={() => goTo(waiting[0])}
            aria-label={`${name} · 응답 필요 ${waiting.length}개 · 세션으로 이동`} title={name}>
            <RiChat1Line size={13} aria-hidden="true" />
            <span>응답 필요 {waiting.length}</span>
            <span className="local-open-sessions-name">{name}</span>
            <RiArrowRightSLine size={14} aria-hidden="true" />
          </button>
        ) : null
      })}
    </section>
  )
}
