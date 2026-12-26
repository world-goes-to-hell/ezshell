// A linked PC's local work, drawn as this PC's: a card per work (its colour and branch), its worktrees,
// and the agents running in each. Pressing an agent continues its chat here.
import { useRef, useState, type CSSProperties } from 'react'
import { RiAddLine, RiArrowDownSLine, RiArrowRightSLine, RiChat1Line, RiComputerLine, RiFolder3Line, RiGitBranchLine, RiGitRepositoryLine, RiRefreshLine } from 'react-icons/ri'
import { SiGit } from 'react-icons/si'
import type { PcLinkPeer, PcLinkRemoteList, PcLinkWork } from '../../lib/pcLink'
import { PeerRuns } from './PeerRuns'
import { agentIdentityColor } from '../../lib/agentIdentity'
import { visibleTerminalId } from '../../lib/localTerminalPane'
import { useTerminalStore } from '../../stores/terminalStore'
import { LocalSectionHeader } from '../Sidebar/LocalSectionHeader'
import { LocalAgentStatusIcons } from '../ui/LocalAgentStatusIcons'
import { NewAgent, openAgentChat } from './peerAgents'
import '../Sidebar/LocalTerminalList.css'

type PeerAgent = PcLinkRemoteList['agents'][number]
type Worktree = PcLinkWork['worktrees'][number]

const STATUS_LABELS = {
  unknown: '상태 미확인', starting: '시작 중', idle: '대기', working: '작업 중', blocked: '응답 필요',
  reply: '답장 대기', error: '오류', ended: '종료', sleeping: '잠듦'
}
type Status = keyof typeof STATUS_LABELS
const statusOf = (agent: PeerAgent): Status => (agent.waitingApproval ? 'blocked' : agent.status in STATUS_LABELS ? agent.status as Status : 'unknown')

export function PeerWorkList({ peer, list, isFull, onRefresh }: {
  peer: PcLinkPeer
  list: PcLinkRemoteList
  /** The sidebar shows local work only */
  isFull: boolean
  onRefresh: () => void
}) {
  const terminals = useTerminalStore(state => state.terminals)
  const visibleId = useTerminalStore(state => visibleTerminalId(state.layout, state.activeTerminalId))
  const visibleAgent = terminals.get(visibleId ?? '')?.remoteAgent
  const currentShell = visibleAgent?.peerId === peer.id ? visibleAgent.shellId : null
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set())
  /** Where the choice of a new agent is open: a worktree id, '' for every folder, null for none */
  const [startingIn, setStartingIn] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  const toggle = (key: string) => setFolded(current => {
    const next = new Set(current)
    if (!next.delete(key)) next.add(key)
    return next
  })
  const agentsIn = (treeId: string) => list.agents.filter(agent => agent.work === treeId)
  const treeIds = new Set(list.works.flatMap(work => work.worktrees.map(tree => tree.id)))
  const others = list.agents.filter(agent => !agent.work || !treeIds.has(agent.work))
  const open = (agent: PeerAgent) => openAgentChat(peer, agent)
  const started = () => { setStartingIn(null); onRefresh() }

  const chip = (agent: PeerAgent) => {
    const status = statusOf(agent)
    const description = `${agent.name} · ${STATUS_LABELS[status]}${agent.role ? ` · ${agent.role}` : ''}`
    return (
      <div className="local-agent-strip" role="group" aria-label="이 세션의 에이전트">
        <div className="local-agent-scroll">
          <button type="button" className="local-agent-chip" data-agent-kind={agent.kind} data-status={status}
            data-agent-work={status === 'working' ? 'working' : 'idle'} title={description} aria-label={description}
            style={{ '--agent-color': agentIdentityColor(`${peer.id}:${agent.shellId}`) } as CSSProperties} onClick={() => open(agent)}>
            <LocalAgentStatusIcons id={`${peer.id}:${agent.shellId}`} kind={agent.kind} status={status} compact />
          </button>
        </div>
      </div>
    )
  }

  const agentRow = (agent: PeerAgent) => (
    <li key={agent.shellId} className="local-terms-item" data-peer-shell-id={agent.shellId}>
      <div className={`local-terms-row ${agent.shellId === currentShell ? 'is-current' : ''}`}>
        <button type="button" className="local-terms-open" onClick={() => open(agent)} title={`${agent.name} 대화 이어 하기`}>
          <RiComputerLine size={15} className="local-terms-icon" />
          <span className="local-terms-name">{agent.name}</span>
          {agent.role && <span className="local-worktree-tag">{agent.role}</span>}
        </button>
      </div>
      {chip(agent)}
    </li>
  )

  const startHere = (tree: Worktree) => (
    <button type="button" className="local-terms-btn peer-start" aria-expanded={startingIn === tree.id}
      aria-label={`${peer.name} 의 ${tree.name} 에서 새 작업`} title="이 폴더에서 새 AI 작업"
      onClick={() => setStartingIn(current => current === tree.id ? null : tree.id)}>
      <RiAddLine size={14} />
    </button>
  )

  const worktreeRow = (work: PcLinkWork, tree: Worktree) => {
    const agents = agentsIn(tree.id)
    const isOnly = work.worktrees.length === 1
    // As in this PC's tree: a work with one worktree and one terminal in it is one row
    const lone = isOnly && agents.length === 1 ? agents[0] : undefined
    const isCurrent = lone !== undefined && lone.shellId === currentShell
    return (
      <li key={tree.id} className={`local-worktree${agents.length > 0 ? ' has-tabs' : ''}${isCurrent ? ' is-current' : ''}${lone ? ' is-lone' : ''}`}
        data-peer-worktree={tree.name} data-peer-shell-id={lone?.shellId}>
        <div className="local-worktree-row">
          <div className="local-worktree-heading">
            <button type="button" className="local-worktree-open" aria-current={isCurrent || undefined}
              title={agents.length ? `${tree.name} · 대화 이어 하기` : `${tree.name} 에서 새 AI 작업`}
              onClick={() => agents.length ? open(agents[0]) : setStartingIn(current => current === tree.id ? null : tree.id)}>
              <span className={`local-worktree-dot${lone ? ' has-icon' : ''}${agents.length ? ' is-on' : ''}`} aria-hidden="true">
                {lone && <RiComputerLine size={14} />}
              </span>
              <span className="local-worktree-label">
                <span className="local-worktree-name">{lone ? lone.name : tree.name}</span>
                {!isOnly && tree.id === work.worktrees[0].id && <span className="local-worktree-tag">기본</span>}
              </span>
              {!isOnly && tree.branch && (
                <span className="local-worktree-branch" title={tree.branch}>
                  <RiGitBranchLine size={11} aria-hidden="true" />
                  <span className="local-worktree-branch-name">{tree.branch}</span>
                </span>
              )}
            </button>
          </div>
          {startHere(tree)}
        </div>
        {startingIn === tree.id && <NewAgent peer={peer} folderKey={tree.id} onStarted={started} />}
        {lone && chip(lone)}
        {!lone && agents.length > 0 && (
          <div className="local-worktree-content">
            <ul className="local-terms-list is-nested">{agents.map(agentRow)}</ul>
          </div>
        )}
        {(tree.runs?.length ?? 0) > 0 && (
          <PeerRuns peer={peer} treeId={tree.id} runs={tree.runs!} expanded={!folded.has(`r:${tree.id}`)}
            onToggle={() => toggle(`r:${tree.id}`)} onChanged={onRefresh} />
        )}
      </li>
    )
  }

  const card = (work: PcLinkWork, nested: readonly PcLinkWork[] = []) => {
    const key = `p:${work.id}`
    const isOpen = !folded.has(key)
    const isWorking = !isOpen && work.worktrees.some(tree => agentsIn(tree.id).some(agent => statusOf(agent) === 'working'))
    const Chevron = isOpen ? RiArrowDownSLine : RiArrowRightSLine
    const branch = work.worktrees.length === 1 ? work.worktrees[0].branch : null
    const nestedKey = `ns:${work.id}`
    return (
      <li key={work.id} className={`local-project${work.isNested ? ' is-nested-work' : ''}`} data-peer-work={work.name}
        style={{ '--local-project-hue': work.hue, '--local-project-color': work.color } as CSSProperties}>
        <div className="local-project-head" data-agent-work={isWorking ? 'working' : undefined}>
          <div className="local-project-heading" onClick={() => toggle(key)}>
            <span className="local-project-title">
              <RiFolder3Line size={14} className="local-project-icon" aria-hidden="true" />
              <span className="local-project-name">{work.name}</span>
            </span>
            <span className="local-project-extras">
              {work.isRepo && (
                <span className="local-project-branch local-project-git" title={branch ? `Git 저장소 · ${branch} 브랜치` : 'Git 저장소'}>
                  <SiGit size={11} aria-hidden="true" />
                  {branch && <span className="local-worktree-branch-name">{branch}</span>}
                </span>
              )}
            </span>
          </div>
          <button type="button" className="local-project-row local-project-fold" aria-expanded={isOpen}
            aria-label={`${work.name} ${isOpen ? '접기' : '펼치기'}`} onClick={() => toggle(key)}>
            <Chevron size={14} className="local-project-chevron" aria-hidden="true" />
          </button>
        </div>
        {isOpen && (
          <ul className="local-worktrees">
            {work.worktrees.map(tree => worktreeRow(work, tree))}
            {nested.length > 0 && (
              <li className="local-worktree local-nested-works">
                <LocalSectionHeader label={`하위 저장소 ${nested.length}개`} icon={RiGitRepositoryLine} expanded={!folded.has(nestedKey)} onToggle={() => toggle(nestedKey)} />
                {!folded.has(nestedKey) && <ul className="local-projects is-nested">{nested.map(item => card(item))}</ul>}
              </li>
            )}
          </ul>
        )}
      </li>
    )
  }

  // Nested repositories come right after the work they are in
  const works = list.works.reduce<Array<{ work: PcLinkWork; nested: PcLinkWork[] }>>((found, work) => {
    const parent = work.isNested ? found[found.length - 1] : undefined
    return parent ? [...found.slice(0, -1), { ...parent, nested: [...parent.nested, work] }] : [...found, { work, nested: [] }]
  }, [])

  const reveal = (shellId: string) => {
    const target = scrollRef.current?.querySelector<HTMLElement>(`[data-peer-shell-id="${CSS.escape(shellId)}"] button`)
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'nearest' })
  }
  const waiting = list.agents.filter(agent => statusOf(agent) === 'blocked')
  const nameOfWork = (agent: PeerAgent) => list.works.find(work => work.worktrees.some(tree => tree.id === agent.work))?.name ?? agent.folder ?? '다른 로컬 터미널'

  return (
    <div className={`local-terms ${isFull ? 'is-full' : ''}`}>
      <div className="local-terms-header">
        {!isFull && <span className="local-terms-title"><RiComputerLine size={16} aria-hidden="true" />로컬 작업</span>}
        <button type="button" className="local-terms-btn peer-refresh" onClick={onRefresh} title="새로 고침" aria-label={`${peer.name} 목록 새로 고침`}>
          <RiRefreshLine size={15} />
        </button>
        <button type="button" className="local-terms-btn peer-new" aria-expanded={startingIn === ''} title="새 AI 작업"
          aria-label={`${peer.name} 에서 새 작업 시작`} onClick={() => setStartingIn(current => current === '' ? null : '')}>
          <RiAddLine size={16} />
        </button>
      </div>
      <div className="local-terms-scroll" ref={scrollRef}>
        {startingIn === '' && <NewAgent peer={peer} onStarted={started} />}
        {list.agents.length === 0 && list.works.length === 0 && (
          <div className="session-list-empty"><p>그 PC 에 열린 작업이 없습니다</p></div>
        )}
        {list.agents.length > 0 && (
          <section className="local-open-sessions" aria-label="열린 세션 요약">
            <details>
              <summary className="local-open-sessions-toggle">
                <RiComputerLine size={15} aria-hidden="true" />
                <span>열린 세션</span>
                <span className="local-open-sessions-count">{list.agents.length}세션</span>
                <RiArrowRightSLine size={14} className="local-open-sessions-chevron" aria-hidden="true" />
              </summary>
              <ul className="local-open-sessions-list">
                {list.agents.map(agent => (
                  <li key={agent.shellId}>
                    <button type="button" className="local-open-sessions-jump" onClick={() => reveal(agent.shellId)} title={`${nameOfWork(agent)} · ${agent.name}`}>
                      <RiFolder3Line size={14} aria-hidden="true" />
                      <span className="local-open-sessions-name">{nameOfWork(agent)}</span>
                      <span className="local-open-sessions-count">{agent.name}</span>
                      <RiArrowRightSLine size={14} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </details>
            {waiting.map(agent => (
              <button key={agent.shellId} type="button" className="local-open-sessions-attention" onClick={() => open(agent)}
                title={`${nameOfWork(agent)} · ${agent.name}`}>
                <RiChat1Line size={13} aria-hidden="true" />
                <span>응답 필요</span>
                <span className="local-open-sessions-name">{nameOfWork(agent)}</span>
                <RiArrowRightSLine size={14} aria-hidden="true" />
              </button>
            ))}
          </section>
        )}
        {works.length > 0 && <ul className="local-projects">{works.map(({ work, nested }) => card(work, nested))}</ul>}
        {others.length > 0 && (
          <>
            {works.length > 0 && <div className="local-terms-group">다른 로컬 터미널</div>}
            <ul className="local-terms-list is-unassigned">{others.map(agentRow)}</ul>
          </>
        )}
      </div>
    </div>
  )
}
