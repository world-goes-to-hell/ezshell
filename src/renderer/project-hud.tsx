import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import { RiArrowDownSLine, RiCloseLine, RiContrast2Line, RiErrorWarningFill, RiFolder3Line, RiListSettingsLine, RiPlayFill, RiPushpinFill, RiPushpinLine, RiTimeLine } from 'react-icons/ri'
import { LocalAgentStatusIcons } from './components/ui/LocalAgentStatusIcons'
import type { ProjectHudAction, ProjectHudRunKind, ProjectHudState } from './types/projectHud'
import './styles/variables.css'
import './styles/fonts.css'
import './styles/app/base.css'
import './components/Sidebar/LocalTerminalList.css'
import './components/Sidebar/WorkOverview.css'
import './components/Sidebar/RunPresets.css'
import './styles/projectHud.css'

const RUNS = [
  { status: 'running', label: '실행', tone: 'port', Icon: RiPlayFill },
  { status: 'starting', label: '시작', tone: 'wait', Icon: RiTimeLine },
  { status: 'failed', label: '실패', tone: 'err', Icon: RiErrorWarningFill },
  { status: 'unresponsive', label: '응답 없음', tone: 'unresponsive', Icon: RiErrorWarningFill }
] as const satisfies readonly { status: ProjectHudRunKind; label: string; tone: string; Icon: typeof RiPlayFill }[]

function ProjectHud() {
  const [state, setState] = useState<ProjectHudState | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [visibilityError, setVisibilityError] = useState(false)
  const layoutRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLElement>(null)
  const menuButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const api = window.projectHud
    if (!api) return
    let active = true
    let updated = false
    const off = api.onState(value => { updated = true; setState(value) })
    void api.state().then(value => { if (active && !updated) setState(value) }).catch(() => {})
    return () => { active = false; off() }
  }, [])

  const theme = state?.theme
  useLayoutEffect(() => {
    if (!theme) return
    const root = document.documentElement
    root.style.colorScheme = theme.scheme
    for (const [token, value] of Object.entries(theme.tokens)) root.style.setProperty(token, value)
    return () => { for (const token of Object.keys(theme.tokens)) root.style.removeProperty(token) }
  }, [theme])

  const ready = Boolean(state)
  useLayoutEffect(() => {
    const element = layoutRef.current
    if (!ready || !element) return
    let previous = 0
    const measure = () => {
      const height = Math.ceil(element.getBoundingClientRect().height)
      if (height === previous) return
      previous = height
      window.projectHud.resize(height, menuOpen)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    return () => observer.disconnect()
  }, [ready, menuOpen])

  useLayoutEffect(() => {
    if (!menuOpen) return
    menuRef.current?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true })
  }, [menuOpen])

  useEffect(() => {
    if (!menuOpen) return
    const dismiss = () => setMenuOpen(false)
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      dismiss()
      menuButton.current?.focus({ preventScroll: true })
    }
    window.addEventListener('blur', dismiss)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('keydown', escape)
    }
  }, [menuOpen])

  if (!state) return null
  const visible = state.projects.filter(project => project.visible)
  const PinIcon = state.pinned ? RiPushpinFill : RiPushpinLine
  const setVisible = async (id: string, shown: boolean) => {
    const saved = await window.projectHud.setVisible(id, shown).catch(() => false)
    setVisibilityError(!saved)
  }
  const navigate = (action: ProjectHudAction) => { void window.projectHud.navigate(action).catch(() => {}) }
  return (
    <main ref={layoutRef} className="project-hud-window" data-menu-beside={state.layout.menuBeside || undefined}
      data-menu-open={menuOpen || undefined} style={{
        '--hud-panel-width': `${state.layout.panelWidth}px`,
        '--hud-max-height': `${state.layout.maxHeight}px`
      } as CSSProperties}>
      <section className="project-hud-panel work-overview-card" aria-label="ezShell 작업 HUD"
        data-transparent-background={state.transparentBackground || undefined}>
        <header className="work-overview-header" data-movable={!state.pinned && !menuOpen || undefined}>
          <h1>ezShell HUD</h1>
          <button type="button" ref={menuButton} className="project-hud-menu" aria-expanded={menuOpen}
            aria-controls="project-hud-visibility" disabled={!state.projects.length}
            onClick={() => { setVisibilityError(false); setMenuOpen(!menuOpen) }}>
            <RiListSettingsLine size={14} aria-hidden />프로젝트 표시<RiArrowDownSLine size={13} aria-hidden />
          </button>
          <button type="button" className="work-overview-icon project-hud-transparency" aria-label="HUD 반투명 배경"
            aria-pressed={state.transparentBackground} title={state.transparentBackground ? '기본 배경으로 복원' : 'HUD 배경 반투명하게'}
            onClick={() => void window.projectHud.setTransparentBackground(!state.transparentBackground).catch(() => {})}>
            <RiContrast2Line size={15} aria-hidden />
          </button>
          <button type="button" className="work-overview-icon project-hud-pin" aria-label="HUD 위치 고정"
            aria-pressed={state.pinned} title={state.pinned ? '위치 고정 해제' : 'HUD 위치 고정'}
            onClick={() => void window.projectHud.setPinned(!state.pinned).catch(() => {})}>
            <PinIcon size={15} aria-hidden />
          </button>
          <button type="button" className="work-overview-icon project-hud-close" aria-label="작업 HUD 닫기" title="작업 HUD 닫기"
            onClick={() => window.projectHud.close()}><RiCloseLine size={15} aria-hidden /></button>
        </header>
        {visible.length ? <ul className="project-hud-projects" aria-label="프로젝트 상태">
          {visible.map(project => {
            const hasRuns = Object.keys(project.runs).length > 0
            return <li key={project.id} className="project-hud-project" data-project-id={project.id}>
              <span className="project-hud-name" title={project.name}>
                <RiFolder3Line size={14} aria-hidden /><span>{project.name}</span>
              </span>
              <div className="project-hud-agents">
                {project.agents.map(agent => <button type="button" key={agent.id} className="local-agent-chip"
                  data-agent-id={agent.id} data-status={agent.status}
                  data-messages={agent.unreachable ? 'unreachable' : undefined} aria-label={agent.label} title={agent.label}
                  onClick={() => navigate({ kind: 'agent', projectId: project.id, agentId: agent.id })}>
                  <LocalAgentStatusIcons {...agent} compact />
                </button>)}
                {!project.agents.length && !hasRuns && <span className="project-hud-idle">열린 작업 없음</span>}
              </div>
              <div className="project-hud-runs">
                {RUNS.map(({ status, label, tone, Icon }) => {
                  const count = project.runs[status]
                  if (!count) return null
                  return <button key={status} type="button" className="run-preset-pill"
                    data-kind={tone} title={`${project.name} · ${label} ${count}`}
                    onClick={() => navigate({ kind: 'run', projectId: project.id, status })}>
                    <Icon size={10} aria-hidden /><span>{label} {count}</span>
                  </button>
                })}
              </div>
            </li>
          })}
        </ul> : <p className="project-hud-idle project-hud-empty">
          {state.projects.length ? '표시할 프로젝트가 없습니다.' : '등록된 프로젝트가 없습니다.'}
        </p>}
      </section>
      {menuOpen && <section id="project-hud-visibility" ref={menuRef}
        className="project-hud-visibility work-overview-card" aria-label="HUD에 표시할 프로젝트">
        <header className="work-overview-header"><h2>프로젝트 표시</h2></header>
        <ul className="project-hud-choices">
          {state.projects.map(project => <li key={project.id}>
            <label className="project-hud-choice" title={project.name}>
              <input type="checkbox" checked={project.visible}
                onChange={event => void setVisible(project.id, event.currentTarget.checked)} />
              <span>{project.name}</span>
            </label>
          </li>)}
        </ul>
        {visibilityError && <p className="project-hud-error" role="alert">표시 설정을 저장하지 못했습니다.</p>}
      </section>}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<ProjectHud />)
