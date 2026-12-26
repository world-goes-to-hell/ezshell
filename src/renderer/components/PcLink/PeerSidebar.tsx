// The sidebar while a linked PC is picked: its sessions and its work, in the places of this PC's.
import { useCallback, useEffect, useState } from 'react'
import type { PcLinkPeer, PcLinkRemoteList } from '../../lib/pcLink'
import { PeerSessionList } from './PeerSessionList'
import { PeerWorkList } from './PeerWorkList'
import './PcLink.css'

const RELOAD_MS = 10_000

/** The peer's list, read again while the window is in sight. A failed re-read keeps what was shown. */
function usePeerList(peerId: string) {
  const [list, setList] = useState<PcLinkRemoteList | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [turn, setTurn] = useState(0)

  useEffect(() => {
    let isShown = true
    let timer: number | undefined
    const load = async () => {
      if (!document.hidden) {
        const result = await window.electronAPI.pcLinkPeerList!(peerId)
          .catch(() => ({ success: false as const, error: '목록을 가져오지 못했습니다' }))
        if (!isShown) return
        if (result.success) setList(result)
        setError(result.success ? null : result.error)
      }
      timer = window.setTimeout(load, RELOAD_MS)
    }
    void load()
    return () => { isShown = false; window.clearTimeout(timer) }
  }, [peerId, turn])

  return { list, error, reload: useCallback(() => setTurn(current => current + 1), []) }
}

export function PeerSidebar({ peer, isLocalSection }: { peer: PcLinkPeer; isLocalSection: boolean }) {
  const { list, error, reload } = usePeerList(peer.id)

  return (
    <div className="peer-view" aria-label={`${peer.name} 의 세션과 작업`}>
      {error && (
        <div className="peer-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={reload}>다시 시도</button>
        </div>
      )}
      {!list && !error && <p className="peer-note" role="status">{peer.name} 에서 불러오는 중…</p>}
      {list && (
        <PeerSessionList peer={peer} list={list}>
          <PeerWorkList peer={peer} list={list} isFull={isLocalSection} onRefresh={reload} />
        </PeerSessionList>
      )}
    </div>
  )
}
