import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { RiArrowLeftLine, RiArrowRightUpLine, RiCloseLine } from 'react-icons/ri'
import { positionPreview, WorkOverviewCards } from './components/Sidebar/WorkOverviewCards'
import { LocalAgentStatusIcons } from './components/ui/LocalAgentStatusIcons'
import type { WorkOverviewWindowState } from './types/workOverview'
import './styles/variables.css'
import './styles/fonts.css'
import './styles/app/base.css'
import './components/Sidebar/LocalTerminalList.css'
import './components/Sidebar/WorkOverview.css'

const api = window.workOverview

function Overview({ id, sections, theme }: WorkOverviewWindowState) {
  const [preview, setPreview] = useState<{ agentId: string; anchor: HTMLButtonElement } | null>(null)
  const [output, setOutput] = useState<{ agentId: string; text: string } | null>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const panel = useRef<HTMLElement>(null)
  const outputView = useRef<HTMLPreElement>(null)
  const followOutput = useRef(true)
  const timer = useRef<number | undefined>(undefined)
  const agent = preview && sections.flatMap(section => section.worktrees.flatMap(tree => tree.entries))
    .find(agent => agent.id === preview.agentId)

  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.theme = theme.id
    root.dataset.scheme = theme.scheme
    for (const [name, value] of Object.entries(theme.tokens)) root.style.setProperty(name, value)
    return () => { for (const name of Object.keys(theme.tokens)) root.style.removeProperty(name) }
  }, [theme])

  useLayoutEffect(() => {
    title.current?.focus({ preventScroll: true })
    api.painted(id)
  }, [id])

  useEffect(() => () => window.clearTimeout(timer.current), [])
  const agentId = agent?.id
  useEffect(() => {
    if (!agentId) return
    const off = api.onPreview((requestId, receivedAgent, text) => {
      if (requestId === id && receivedAgent === agentId) {
        setOutput(current => current?.agentId === agentId && current.text === text ? current : { agentId, text })
      }
    })
    const read = () => api.preview(id, agentId)
    read()
    const interval = window.setInterval(read, 500)
    return () => { off(); window.clearInterval(interval) }
  }, [agentId, id])

  useLayoutEffect(() => {
    const view = outputView.current
    if (view && followOutput.current) view.scrollTop = view.scrollHeight
  }, [agentId, output])

  function closePreview(restoreFocus = false) {
    window.clearTimeout(timer.current)
    if (restoreFocus && preview?.anchor.isConnected) preview.anchor.focus({ preventScroll: true })
    setPreview(null)
  }

  function openPreview(agentId: string, anchor: HTMLButtonElement) {
    if (preview?.agentId !== agentId) {
      followOutput.current = true
      setOutput(null)
    }
    setPreview({ agentId, anchor })
  }

  function leavePreview() {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      if (!panel.current?.matches(':hover, :focus-within')) closePreview()
    }, 420)
  }

  return <main className="work-overview-window" aria-labelledby="work-overview-title" onKeyDown={event => {
    if (event.key !== 'Escape') return
    if (agent) closePreview(true)
    else api.dismiss(id)
  }}>
    <div className="work-overview-backdrop" aria-hidden="true" onClick={() => api.dismiss(id)} />
    <div className="work-overview">
      <div className="work-overview-board">
        <header className="work-overview-heading">
          <h2 id="work-overview-title" ref={title} tabIndex={-1}>로컬 작업 현황</h2>
          <span className="work-overview-help">마우스를 올려 미리보기 · 클릭해 이동</span>
          <button type="button" className="work-overview-icon" aria-label="로컬 작업 현황 닫기" title="닫기 (Esc)"
            onClick={() => api.dismiss(id)}><RiCloseLine size={20} /></button>
        </header>
        <WorkOverviewCards sections={sections} renderAgent={item => <li key={item.id}>
          <button type="button" className="work-overview-agent" data-agent-id={item.id} data-status={item.status}
            data-previewing={agentId === item.id || undefined} aria-label={item.description} aria-keyshortcuts="ArrowRight"
            onPointerEnter={event => {
              if (event.pointerType === 'touch') return
              const anchor = event.currentTarget
              window.clearTimeout(timer.current)
              timer.current = window.setTimeout(() => openPreview(item.id, anchor), 300)
            }}
            onPointerLeave={event => { if (event.pointerType !== 'touch') leavePreview() }}
            onKeyDown={event => {
              if (event.key !== 'ArrowRight') return
              event.preventDefault()
              window.clearTimeout(timer.current)
              openPreview(item.id, event.currentTarget)
            }}
            onClick={() => api.jump(id, item.id)}>
            <LocalAgentStatusIcons {...item} /><span className="work-overview-agent-name">{item.name}</span>
            <span className="work-overview-status">{item.label}</span>
            <RiArrowRightUpLine className="work-overview-jump" aria-hidden />
          </button>
        </li>} />
      </div>
      {agent && preview?.anchor.isConnected && <section ref={panel} className="work-overview-card work-overview-preview"
        style={positionPreview(preview.anchor)} aria-label="에이전트 미리보기"
        onPointerEnter={() => window.clearTimeout(timer.current)} onPointerLeave={leavePreview}>
        <header className="work-overview-header">
          <button type="button" className="work-overview-icon" aria-label="작업 목록으로 돌아가기" onClick={() => closePreview(true)}>
            <RiArrowLeftLine size={18} />
          </button>
          <h3>{agent.description}</h3>
          <button type="button" className="work-overview-icon" aria-label="에이전트 창으로 이동" onClick={() => api.jump(id, agent.id)}>
            <RiArrowRightUpLine size={18} />
          </button>
        </header>
        <pre ref={outputView} className="work-overview-output" tabIndex={0} aria-label="터미널 출력" onScroll={event => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
          followOutput.current = scrollHeight - scrollTop - clientHeight < 4
        }}>{output?.agentId === agent.id ? output.text || '표시할 터미널 출력이 없습니다.' : '불러오는 중…'}</pre>
      </section>}
    </div>
  </main>
}

function App() {
  const [state, setState] = useState<WorkOverviewWindowState | null>(null)
  useEffect(() => {
    let received = false
    const off = api.onState(state => { received = true; setState(state) })
    void api.state().then(state => { if (!received) setState(state) }).catch(() => {})
    return () => { received = true; off() }
  }, [])
  return state && <Overview key={state.id} {...state} />
}

document.body.classList.add('work-overview-window-body')
createRoot(document.getElementById('root')!).render(<App />)
