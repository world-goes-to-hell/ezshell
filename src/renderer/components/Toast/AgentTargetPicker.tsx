// The recipient of 복사한 내용 보내기, chosen like the capture's 바로작업 (2026-11-30 user request): projects on the
// left (search, agent count, star), the chosen project's agents on the right, the last place sent to on top.
// main groups the agents and keeps the favorites and the last place with the capture picker's (agent-send-targets).
import { useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { RiLayout2Line, RiListUnordered, RiStarFill, RiStarLine } from 'react-icons/ri'
import { agentIdentityLabel } from '../../lib/agentIdentity'
import type { AgentMessageSession, AgentSendTargets, AgentSendTargetTerminal, AgentSendTargetView } from '../../types'

interface Project {
  folder: string
  name: string
  favorite: boolean
  agents: AgentMessageSession[]
  terminals: AgentSendTargetTerminal[]
}

const STATUS: Record<string, string> = { working: '작업 중', sleeping: '잠듦', blocked: '확인 필요' }

function paneTracks(panes: AgentSendTargetTerminal['panes'], start: 'x' | 'y', size: 'w' | 'h') {
  const edge = (fraction: number) => Math.min(10000, Math.round(fraction * 10000))
  const ranges = panes.map(pane => [edge(pane[start]), edge(pane[start] + pane[size])])
  const lines = [...new Set([0, 10000, ...ranges.flat()])].sort((a, b) => a - b)
  return {
    fractions: lines.slice(1).map((line, index) => (line - lines[index]) / 10000),
    spans: ranges.map(([from, to]) => from < to ? `${lines.indexOf(from) + 1} / ${lines.indexOf(to) + 1}` : null)
  }
}

/** ↑↓ move between the buttons of one list (the project list chooses as the focus moves) */
function moveFocus(event: KeyboardEvent<HTMLElement>, selector: string) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(selector)]
  const at = items.indexOf(document.activeElement as HTMLButtonElement)
  const next = items[Math.min(items.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)))]
  if (!next) return
  event.preventDefault()
  next.focus()
  next.click()
}

export function AgentTargetPicker({ agents, agentId, disabled, onChange }: {
  agents: readonly AgentMessageSession[]
  agentId: string | null
  disabled?: boolean
  onChange: (agentId: string, folder: string | null) => void
}) {
  const [targets, setTargets] = useState<AgentSendTargets | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [query, setQuery] = useState('')
  const [chosen, setChosen] = useState<string | null>(null)
  const [viewChoice, setViewChoice] = useState<AgentSendTargetView | null>(null)

  const load = async () => {
    const result = await window.electronAPI.agentSendTargets?.().catch(() => null)
    setTargets(result && result.success ? result : null)
    setLoaded(true)
  }
  useEffect(() => { void load() }, [])

  // The listed projects with the agents that can receive now; agents main could not place go in one group
  const projects = useMemo<Project[]>(() => {
    const byId = new Map(agents.map(agent => [agent.id, agent]))
    const listed = (targets?.projects ?? []).map(project => ({
      ...project, agents: project.agents.flatMap(id => byId.get(id) ?? [])
    })).filter(project => project.agents.length > 0)
    const placed = new Set(listed.flatMap(project => project.agents.map(agent => agent.id)))
    const loose = agents.filter(agent => !placed.has(agent.id))
    const all = loose.length ? [...listed, {
      folder: '', name: listed.length ? '그 밖의 에이전트' : '에이전트', favorite: false, agents: loose, terminals: []
    }] : listed
    return [...all.filter(project => project.favorite), ...all.filter(project => !project.favorite)]
  }, [agents, targets])

  const words = query.trim().toLowerCase().split(/ +/).filter(Boolean)
  const shown = projects.filter(project => words.every(word => `${project.name} ${project.folder}`.toLowerCase().includes(word)))
  const recentProject = projects.find(project => project.folder === targets?.recent?.folder)
  const recentAgent = recentProject?.agents.find(agent => agent.id === targets?.recent?.agentId)

  // The project shown first: the chosen agent's, the last place sent to, the first favorite, else the first
  const ownerOf = (id: string | null) => id ? projects.find(project => project.agents.some(agent => agent.id === id))?.folder : undefined
  const fallback = ownerOf(agentId) ?? (recentAgent ? targets?.recent?.folder : undefined) ?? projects[0]?.folder ?? null
  const current = shown.find(project => project.folder === (chosen ?? fallback)) ?? shown[0]
  const view = viewChoice ?? targets?.view ?? 'list'

  const toggleFavorite = async (project: Project) => {
    const result = await window.electronAPI.agentSendTargetFavorite?.(project.folder, !project.favorite).catch(() => null)
    if (result?.success) await load()
  }

  function changeView(next: AgentSendTargetView) {
    setViewChoice(next)
    void window.electronAPI.agentSendTargetView?.(next).catch(() => {})
  }

  function agentButton(project: Project, agent: AgentMessageSession, style?: CSSProperties) {
    const otherProject = project !== current
    return <button key={agent.id} type="button" className="agent-target-agent" data-agent-id={agent.id}
      data-status={agent.status} aria-pressed={agent.id === agentId} disabled={disabled} style={style}
      title={agent.cwd ?? undefined} onClick={() => onChange(agent.id, project.folder || null)}>
      <span className="agent-target-agent-name">{agentIdentityLabel(agent)}</span>
      <span className="agent-target-agent-meta">
        {agent.kind === 'claude' ? 'Claude Code' : agent.kind === 'codex' ? 'Codex' : agent.kind}
        {STATUS[agent.status ?? ''] ? ` · ${STATUS[agent.status ?? '']}` : ''}
        {otherProject && ` · ${project.name}`}
      </span>
    </button>
  }

  function terminalLayout(project: Project) {
    const byId = new Map(projects.flatMap(owner => owner.agents.map(agent => [agent.id, { owner, agent }] as const)))
    const placed = new Set<string>()
    const tabs = project.terminals.map(({ title, panes }, tabIndex) => {
      const columns = paneTracks(panes, 'x', 'w')
      const rows = paneTracks(panes, 'y', 'h')
      return <div className="agent-target-terminal" key={tabIndex}>
        <strong title={title}>{title || '터미널'}</strong>
        <div className="agent-target-panes" style={{
          gridTemplateColumns: columns.fractions.map(fraction => `minmax(min-content, ${fraction}fr)`).join(' '),
          gridTemplateRows: rows.fractions.map(fraction => `minmax(${fraction * 96}px, auto)`).join(' ')
        }}>
          {panes.map((pane, index) => {
            const gridColumn = columns.spans[index]
            const gridRow = rows.spans[index]
            if (!gridColumn || !gridRow) return null
            const style = { gridColumn, gridRow }
            const target = pane.agentId ? byId.get(pane.agentId) : undefined
            if (!target) return <span className="agent-target-pane-empty" key={index} style={style}>
              {pane.agentId ? '전송 불가' : '셸'}
            </span>
            placed.add(target.agent.id)
            return agentButton(target.owner, target.agent, style)
          })}
        </div>
      </div>
    })
    const remaining = project.agents.filter(agent => !placed.has(agent.id))
    return <>
      {tabs}
      {remaining.length > 0 && <div className="agent-target-layout-rest">
        <small>{tabs.length ? '칸 배치 밖의 에이전트' : '칸 배치를 확인할 수 없는 에이전트'}</small>
        {remaining.map(agent => agentButton(project, agent))}
      </div>}
    </>
  }

  if (!agents.length) return <p className="agent-target-empty">받을 수 있는 에이전트가 없습니다.</p>
  return (
    <div className="agent-target-picker">
      {recentAgent && recentProject && (
        <div className="agent-target-recent">
          <span className="agent-target-recent-label">최근</span>
          <span className="agent-target-recent-name">
            {recentProject.name} · {agentIdentityLabel(recentAgent)}
          </span>
          <button type="button" className="btn-secondary" disabled={disabled}
            onClick={() => { setChosen(recentProject.folder); onChange(recentAgent.id, recentProject.folder) }}>선택</button>
        </div>
      )}
      <div className="agent-target-cols">
        <div className="agent-target-projects">
          <input type="search" className="agent-target-search" placeholder="프로젝트 찾기" aria-label="프로젝트 찾기"
            value={query} onChange={event => setQuery(event.target.value)} disabled={disabled} spellCheck={false} />
          <div className="agent-target-project-list" role="group" aria-label="프로젝트" onKeyDown={event => moveFocus(event, '.agent-target-project')}>
            {shown.map(project => {
              const working = project.agents.filter(agent => agent.status === 'working').length
              return (
                <div key={project.folder || '-'} className="agent-target-project-row">
                  <button type="button" className="agent-target-project" data-folder={project.folder} title={project.folder || undefined}
                    aria-pressed={project === current} disabled={disabled} onClick={() => setChosen(project.folder)}>
                    <span className="agent-target-project-name">{project.name}</span>
                    {project.folder && <small className="agent-target-project-path">{project.folder}</small>}
                    <span className="agent-target-project-count">{project.agents.length}{working ? ` · 작업 중 ${working}` : ''}</span>
                  </button>
                  {project.folder && (
                    <button type="button" className="agent-target-star" aria-pressed={project.favorite} disabled={disabled}
                      title={project.favorite ? '즐겨찾기에서 빼기' : '즐겨찾기 (목록 맨 위에 둡니다)'}
                      aria-label={`${project.name} ${project.favorite ? '즐겨찾기에서 빼기' : '즐겨찾기'}`}
                      onClick={() => void toggleFavorite(project)}>
                      {project.favorite ? <RiStarFill size={14} /> : <RiStarLine size={14} />}
                    </button>
                  )}
                </div>
              )
            })}
            {!shown.length && <p className="agent-target-empty">{loaded ? '찾는 프로젝트가 없습니다.' : '프로젝트를 읽는 중…'}</p>}
          </div>
        </div>
        <div className="agent-target-agents">
          <div className="agent-target-agent-bar">
            {current?.folder && <small className="agent-target-current-path" title={current.folder}>{current.folder}</small>}
            <div className="agent-target-view" role="group" aria-label="에이전트 보기 방식">
              <button type="button" className="btn-secondary" aria-pressed={view === 'list'} disabled={disabled} onClick={() => changeView('list')}>
                <RiListUnordered size={14} aria-hidden="true" />목록
              </button>
              <button type="button" className="btn-secondary" aria-pressed={view === 'layout'} disabled={disabled}
                title="터미널 칸 배치로 보기" onClick={() => changeView('layout')}>
                <RiLayout2Line size={14} aria-hidden="true" />레이아웃
              </button>
            </div>
          </div>
          <div className="agent-target-agent-list" role="group" aria-label="에이전트" onKeyDown={event => moveFocus(event, '.agent-target-agent')}>
            {current && (view === 'layout' ? terminalLayout(current) : current.agents.map(agent => agentButton(current, agent)))}
          </div>
        </div>
      </div>
    </div>
  )
}
