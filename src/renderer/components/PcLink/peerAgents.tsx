// The agents of a linked PC: opening one's chat as a tab, and starting a new one there.
import { useEffect, useState } from 'react'
import type { PcLinkAgentKind, PcLinkPeer, PcLinkPlace, PcLinkRemoteList } from '../../lib/pcLink'
import { useTerminalStore } from '../../stores/terminalStore'

export type RemoteAgent = Pick<PcLinkRemoteList['agents'][number], 'shellId' | 'name' | 'folder'>
const KIND_NAMES: Record<PcLinkAgentKind, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }

/** The tab that continues an agent of a linked PC: the one already open for it, or a new one */
export function openAgentChat(peer: PcLinkPeer, agent: RemoteAgent) {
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

/**
 * The folders of the other PC where a new agent can start, one button per CLI used there.
 * `folderKey` narrows it to one folder of its work tree.
 */
export function NewAgent({ peer, folderKey, onStarted }: { peer: PcLinkPeer; folderKey?: string; onStarted: () => void }) {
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

  const shown = places && folderKey ? places.filter(place => place.key === folderKey) : places
  return (
    <div className="peer-places" role="group" aria-label={`${peer.name} 에서 새 작업`}>
      {error && <p className="peer-note" role="alert">{error}</p>}
      {!error && shown === null && <p className="peer-note">폴더를 불러오는 중…</p>}
      {shown?.length === 0 && (
        <p className="peer-note">{folderKey ? '그 PC 에서 이 폴더에 에이전트를 띄운 적이 없습니다. 그 PC 에서 한 번 띄우면 여기서 시작할 수 있습니다.' : '그 PC 에서 에이전트를 띄웠던 폴더가 없습니다.'}</p>
      )}
      {shown?.map(place => (
        <div key={place.key} className="peer-place">
          <span title={place.name}>{place.name}</span>
          {place.kinds.map(kind => (
            <button type="button" key={kind} disabled={isStarting} aria-label={`${place.name} 에서 ${KIND_NAMES[kind]} 시작`} onClick={() => void start(place, kind)}>
              {KIND_NAMES[kind]}
            </button>
          ))}
        </div>
      ))}
      {isStarting && <p className="peer-note" role="status">시작하는 중…</p>}
    </div>
  )
}
