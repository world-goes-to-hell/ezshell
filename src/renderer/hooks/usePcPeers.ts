import { useEffect, useState } from 'react'
import type { PcLinkPeer } from '../lib/pcLink'

const NONE: PcLinkPeer[] = []

/** The linked PCs, while PC linking is on */
export function usePcPeers(): PcLinkPeer[] {
  const [peers, setPeers] = useState<PcLinkPeer[]>(NONE)

  useEffect(() => {
    const api = window.electronAPI
    if (typeof api?.pcLinkStatus !== 'function') return
    let isShown = true
    const reload = () => {
      api.pcLinkStatus!()
        .then(result => { if (isShown) setPeers(result.success && result.enabled ? result.peers : NONE) })
        .catch(() => { if (isShown) setPeers(NONE) })
    }
    reload()
    const stop = api.onPcLinkChanged?.(reload)
    return () => { isShown = false; stop?.() }
  }, [])

  return peers
}
