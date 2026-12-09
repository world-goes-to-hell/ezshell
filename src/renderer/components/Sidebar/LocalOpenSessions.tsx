import { useMemo } from 'react'
import { RiArrowRightSLine, RiChat1Line, RiComputerLine, RiFolder3Line } from 'react-icons/ri'
import { paneIds } from '../../lib/splitTree'
import type { TerminalInfo } from '../../stores/terminalStore'
import { useAgentMessagesStore } from '../Terminal/AgentMessages'
import type { ProjectNode } from './LocalProjectsTree'

export function LocalOpenSessions({ locals, projects, projectByTab, onReveal }: {
  locals: readonly [string, TerminalInfo][]
  projects: readonly ProjectNode[]
  projectByTab: ReadonlyMap<string, ProjectNode>
  onReveal: (folder: string | null) => void
}) {
  const agents = useAgentMessagesStore(state => state.snapshot.agents)
  const paneTabs = useAgentMessagesStore(state => state.panes)
  const { localIds, groups, total } = useMemo(() => {
    const localIds = new Set<string>()
    const counts = new Map<ProjectNode | null, number>()
    let total = 0
    for (const [id, terminal] of locals) {
      const project = projectByTab.get(id) ?? null
      const count = terminal.splitTree ? paneIds(terminal.splitTree).length : 1
      localIds.add(id)
      counts.set(project, (counts.get(project) ?? 0) + count)
      total += count
    }
    const groups = [...projects, null].flatMap(project => {
      const count = counts.get(project)
      return count ? [{ project, count, name: project?.name ?? '다른 로컬 터미널' }] : []
    })
    return { localIds, groups, total }
  }, [locals, projects, projectByTab])

  if (!total) return null
  const attention = new Map<ProjectNode | null, number>()
  for (const agent of agents) {
    if (!agent.active || agent.status !== 'blocked') continue
    const tabId = paneTabs[agent.shellId]
    if (!localIds.has(tabId)) continue
    const project = projectByTab.get(tabId) ?? null
    attention.set(project, (attention.get(project) ?? 0) + 1)
  }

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
          {groups.map(({ project, name, count }) => (
            <li key={project?.folder ?? 'other'}>
              <button type="button" className="local-open-sessions-jump" onClick={() => onReveal(project?.folder ?? null)}
                aria-label={`${name} · 열린 세션 ${count}개 · 목록에서 보기`} title={`${name} · 열린 세션 ${count}개`}>
                {project ? <RiFolder3Line size={14} aria-hidden="true" /> : <RiComputerLine size={14} aria-hidden="true" />}
                <span className="local-open-sessions-name">{name}</span>
                <span className="local-open-sessions-count">{count}세션</span>
                <RiArrowRightSLine size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      </details>
      {groups.map(({ project, name }) => {
        const count = attention.get(project)
        return count ? (
          <button key={project?.folder ?? 'other'} type="button" className="local-open-sessions-attention"
            onClick={() => onReveal(project?.folder ?? null)} aria-label={`${name} · 응답 필요 ${count}개 · 목록에서 보기`} title={name}>
            <RiChat1Line size={13} aria-hidden="true" />
            <span>응답 필요 {count}</span>
            <span className="local-open-sessions-name">{name}</span>
            <RiArrowRightSLine size={14} aria-hidden="true" />
          </button>
        ) : null
      })}
    </section>
  )
}
