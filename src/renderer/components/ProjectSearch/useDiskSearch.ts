// "이 PC" tab of the search panel (docs/plan/2026-12-01-disk-index-service.md): the disk index service's state,
// name searches while the tab is in front, and turning the service on. Status is read again every second only
// while the tab is in front and the service is starting or reading drives; nothing runs while it is closed.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DiskIndexHit, DiskIndexMode, DiskIndexStatus } from '../../types'

const SEARCH_DELAY_MS = 120
const POLL_MS = 1000
// After turning it on, the service may need a moment before the bridge sees it running
const START_POLLS = 15

export interface DiskSearch {
  status: DiskIndexStatus | null
  hits: DiskIndexHit[]
  total: number
  truncated: boolean
  searching: boolean
  error: string | null
  /** The UAC prompt is open (turning on, updating or off) */
  busy: boolean
  notice: string | null
  enable: () => void
  disable: () => void
  reveal: (path: string) => void
  refresh: () => Promise<void>
  /** Opens a result; resolves true when it opened in ezShell (the panel may close) */
  open: (path: string, how: 'auto' | 'ezshell' | 'explorer', mode?: DiskIndexMode) => Promise<boolean>
  /** A note after an action (a file ezShell does not show was opened in Explorer) */
  info: string | null
}

const searchable = (status: DiskIndexStatus | null) => status?.state === 'ready' || status?.state === 'indexing'

export function useDiskSearch(active: boolean, query: string, folders: boolean, searchNames = active): DiskSearch {
  const [status, setStatus] = useState<DiskIndexStatus | null>(null)
  const [hits, setHits] = useState<DiskIndexHit[]>([])
  const [total, setTotal] = useState(0)
  const [truncated, setTruncated] = useState(false)
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [starting, setStarting] = useState(0)
  const request = useRef(0)

  const refresh = useCallback(async () => {
    try {
      const result = await window.electronAPI.diskIndexStatus?.()
      if (!result) return
      if (result.success) setStatus(result)
      else setNotice(result.error)
    } catch {
      setNotice('색인기 상태를 읽지 못했습니다.')
    }
  }, [])

  useEffect(() => {
    if (!active) return
    void refresh()
  }, [active, refresh])

  // Again each second while the drives are being read, or for a while after turning on
  useEffect(() => {
    if (!active || busy) return
    const waiting = status?.state === 'indexing' || (starting > 0 && status?.state !== 'ready')
    if (!waiting) return
    const timer = window.setTimeout(() => {
      if (starting > 0) setStarting(left => left - 1)
      void refresh()
    }, POLL_MS)
    return () => window.clearTimeout(timer)
  }, [active, busy, status, starting, refresh])

  const ready = searchable(status)
  useEffect(() => {
    const id = ++request.current
    setHits([])
    setTotal(0)
    setTruncated(false)
    setError(null)
    const text = query.trim()
    if (!searchNames || !ready || !text) { setSearching(false); return }
    setSearching(true)
    const timer = window.setTimeout(async () => {
      try {
        const result = await window.electronAPI.diskIndexSearch?.(text, folders)
        if (id !== request.current || !result) return
        if (!result.success) {
          setError(result.error)
          // The service stopped or went away since the last status
          if (result.state) void refresh()
          return
        }
        setHits(result.results)
        setTotal(result.total)
        setTruncated(result.truncated)
      } catch {
        if (id === request.current) setError('검색하지 못했습니다.')
      } finally {
        if (id === request.current) setSearching(false)
      }
    }, SEARCH_DELAY_MS)
    return () => { window.clearTimeout(timer); request.current++ }
  }, [searchNames, ready, query, folders, refresh])

  const run = useCallback(async (action: 'enable' | 'disable') => {
    setBusy(true)
    setNotice(null)
    try {
      const result = await (action === 'enable' ? window.electronAPI.diskIndexEnable?.() : window.electronAPI.diskIndexDisable?.())
      if (result && !result.success) setNotice(result.error)
      if (action === 'enable' && result?.success) setStarting(START_POLLS)
    } catch {
      setNotice('색인기 설정을 바꾸지 못했습니다.')
    } finally {
      setBusy(false)
      void refresh()
    }
  }, [refresh])

  const reveal = useCallback((path: string) => {
    void window.electronAPI.diskIndexReveal?.(path).then(result => {
      if (result && !result.success) setError(result.error)
    }).catch(() => setError('탐색기에서 열지 못했습니다.'))
  }, [])

  const open = useCallback(async (path: string, how: 'auto' | 'ezshell' | 'explorer', mode: DiskIndexMode = 'search') => {
    setInfo(null)
    try {
      const result = await window.electronAPI.diskIndexOpen?.(path, how, mode)
      if (!result) return false
      if (!result.success) { setError(result.error); return false }
      if (result.unsupported) setInfo('ezShell 에서 열 수 없는 파일이라 파일 탐색기에서 위치를 열었습니다.')
      return result.opened === 'ezshell'
    } catch {
      setError('열지 못했습니다.')
      return false
    }
  }, [])

  return {
    status, hits, total, truncated, searching, error, busy, notice, info, open, refresh,
    enable: () => void run('enable'),
    disable: () => void run('disable'),
    reveal
  }
}
