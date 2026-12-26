// The linked PCs under the session list: open one to see its saved sessions and open SSH tabs.
import { useCallback, useEffect, useState } from 'react'
import { RiAddLine, RiArrowDownSLine, RiArrowRightSLine, RiComputerLine, RiRefreshLine, RiRobot2Line, RiServerLine, RiTerminalBoxLine } from 'react-icons/ri'
import { useSSH } from '../../hooks/useSSH'
import { linkedTabConfig, type PcLinkAgentKind, type PcLinkPeer, type PcLinkPlace, type PcLinkRemoteList } from '../../lib/pcLink'
import { useTerminalStore } from '../../stores/terminalStore'
import './PcLink.css'

type Loaded = PcLinkRemoteList | { error: string } | 'loading'
type RemoteAgent = Pick<PcLinkRemoteList['agents'][number], 'shellId' | 'name' | 'folder'>
const KIND_NAMES: Record<PcLinkAgentKind, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }

/** The tab that continues an agent of a linked PC: the one already open for it, or a new one */
function openAgentChat(peer: PcLinkPeer, agent: RemoteAgent) {
  const store = useTerminalStore.getState()
  const open = [...store.terminals].find(([, info]) => info.remoteAgent?.peerId === peer.id && info.remoteAgent.shellId === agent.shellId)
  if (open) return store.setActiveTerminal(open[0])
  const id = `peerchat:${crypto.randomUUID()}`
  store.addTerminal(id, {
    id,
    title: `${agent.folder ?? agent.name} · ${peer.name}`,
    host: peer.name,
    username: '',
    connected: true,
    remoteAgent: { peerId: peer.id, peerName: peer.name, shellId: agent.shellId, agentName: agent.name }
  })
}

/** The folders of the other PC where a new agent can start, one button per CLI used there */
function NewAgent({ peer, onStarted }: { peer: PcLinkPeer; onStarted: () => void }) {
  const api = window.electronAPI
  const [places, setPlaces] = useState<PcLinkPlace[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isStarting, setStarting] = useState(false)

  useEffect(() => {
    let isShown = true
    api.pcLinkPlaces!(peer.id)
      .then(result => { if (isShown) { if (result.success) setPlaces(result.places); else setError(result.error) } })
      .catch(() => { if (isShown) setError('폴더 목록을 가져오지 못했습니다') })
    return () => { isShown = false }
  }, [api, peer.id])

  const start = async (place: PcLinkPlace, kind: PcLinkAgentKind) => {
    setStarting(true)
    setError(null)
    const result = await api.pcLinkStart!(peer.id, kind, place.key).catch(() => ({ success: false as const, error: '시작하지 못했습니다' }))
    setStarting(false)
    if (!result.success) return setError(result.error)
    openAgentChat(peer, { shellId: result.shellId, name: KIND_NAMES[kind], folder: place.name })
    onStarted()
  }

  return (
    <div className="linked-pc-places" role="group" aria-label={`${peer.name} 에서 새 작업`}>
      {error && <p className="linked-pc-note" role="alert">{error}</p>}
      {!error && places === null && <p className="linked-pc-note">폴더를 불러오는 중…</p>}
      {places?.length === 0 && <p className="linked-pc-note">그 PC 에서 에이전트를 띄웠던 폴더가 없습니다.</p>}
      {places?.map(place => (
        <div key={place.key} className="linked-pc-place">
          <span title={place.name}>{place.name}</span>
          {place.kinds.map(kind => (
            <button type="button" key={kind} disabled={isStarting} aria-label={`${place.name} 에서 ${KIND_NAMES[kind]} 시작`} onClick={() => void start(place, kind)}>
              {KIND_NAMES[kind]}
            </button>
          ))}
        </div>
      ))}
      {isStarting && <p className="linked-pc-note" role="status">시작하는 중…</p>}
    </div>
  )
}

export function LinkedPcList() {
  const api = window.electronAPI
  const { connect } = useSSH()
  const [peers, setPeers] = useState<PcLinkPeer[]>([])
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set())
  const [lists, setLists] = useState<Readonly<Record<string, Loaded>>>({})
  /** The PC whose "새 작업" folders are open */
  const [startingAt, setStartingAt] = useState<string | null>(null)

  useEffect(() => {
    if (typeof api?.pcLinkStatus !== 'function') return
    const reload = () => { api.pcLinkStatus!().then(result => setPeers(result.success && result.enabled ? result.peers : [])).catch(() => setPeers([])) }
    reload()
    return api.onPcLinkChanged?.(reload)
  }, [api])

  const load = useCallback((peerId: string) => {
    setLists(current => ({ ...current, [peerId]: 'loading' }))
    api.pcLinkPeerList!(peerId)
      .then(result => setLists(current => ({ ...current, [peerId]: result.success ? result : { error: result.error } })))
      .catch(() => setLists(current => ({ ...current, [peerId]: { error: '목록을 가져오지 못했습니다' } })))
  }, [api])

  const toggle = (peerId: string) => {
    const next = new Set(openIds)
    if (!next.delete(peerId)) {
      next.add(peerId)
      load(peerId)
    }
    setOpenIds(next)
  }

  if (peers.length === 0) return null

  return (
    <section className="linked-pcs" aria-label="연동한 PC">
      {peers.map(peer => {
        const isOpen = openIds.has(peer.id)
        const list = lists[peer.id]
        return (
          <div key={peer.id} className="linked-pc">
            <div className="linked-pc-head">
              <button type="button" className="linked-pc-name" aria-expanded={isOpen} onClick={() => toggle(peer.id)}>
                {isOpen ? <RiArrowDownSLine size={16} /> : <RiArrowRightSLine size={16} />}
                <RiComputerLine size={16} />
                <span>{peer.name}</span>
              </button>
              {isOpen && (
                <button type="button" className="linked-pc-refresh" aria-label={`${peer.name} 목록 새로 고침`} title="새로 고침" onClick={() => load(peer.id)}>
                  <RiRefreshLine size={14} />
                </button>
              )}
            </div>
            {isOpen && list === 'loading' && <p className="linked-pc-note">불러오는 중…</p>}
            {isOpen && list && list !== 'loading' && 'error' in list && <p className="linked-pc-note" role="alert">{list.error}</p>}
            {isOpen && list && list !== 'loading' && !('error' in list) && (
              <ul className="linked-pc-entries">
                <li className="linked-pc-label linked-pc-agents">
                  <span>AI 작업</span>
                  <button type="button" aria-expanded={startingAt === peer.id} aria-label={`${peer.name} 에서 새 작업 시작`} title="새 작업 시작"
                    onClick={() => setStartingAt(current => current === peer.id ? null : peer.id)}>
                    <RiAddLine size={14} />
                  </button>
                </li>
                {startingAt === peer.id && (
                  <li>
                    <NewAgent peer={peer} onStarted={() => { setStartingAt(null); load(peer.id) }} />
                  </li>
                )}
                {list.agents.map(agent => (
                  <li key={agent.shellId}>
                    <button type="button" title={agent.role ?? '대화 이어 하기'} onClick={() => openAgentChat(peer, agent)}>
                      <RiRobot2Line size={14} />
                      <span>{agent.folder ? `${agent.folder} · ${agent.name}` : agent.name}</span>
                      <small>{agent.waitingApproval ? '확인 필요' : agent.status === 'working' ? '작업 중' : ''}</small>
                    </button>
                  </li>
                ))}
                {list.tabs.length > 0 && <li className="linked-pc-label">켜 둔 탭</li>}
                {list.tabs.map(tab => (
                  <li key={tab.id}>
                    <button type="button" disabled={!tab.connected} title={tab.connected ? '이어 쓰기' : '끊긴 탭'} onClick={() => void connect(linkedTabConfig(peer, 'tab', tab))}>
                      <RiTerminalBoxLine size={14} style={{ color: tab.color ?? undefined }} />
                      <span>{tab.name}</span>
                    </button>
                  </li>
                ))}
                <li className="linked-pc-label">저장 세션</li>
                {list.sessions.map(session => (
                  <li key={session.id}>
                    <button type="button" title="접속" onClick={() => void connect(linkedTabConfig(peer, 'session', session))}>
                      <RiServerLine size={14} style={{ color: session.color ?? undefined }} />
                      <span>{session.name}</span>
                      {session.folder && <small>{session.folder}</small>}
                    </button>
                  </li>
                ))}
                {list.sessions.length === 0 && <li className="linked-pc-note">저장 세션이 없습니다.</li>}
              </ul>
            )}
          </div>
        )
      })}
    </section>
  )
}
