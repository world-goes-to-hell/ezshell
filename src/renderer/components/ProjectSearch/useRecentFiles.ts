import { useEffect, useState } from 'react'
import type { DiskIndexRecentHit } from '../../types'

const POLL_MS = 3000
const EMPTY: DiskIndexRecentHit[] = []
type Result = { query: string; hideAgentFiles: boolean; hits: DiskIndexRecentHit[]; error?: string; update?: boolean }

export function useRecentFiles(active: boolean, query: string, hideAgentFiles: boolean, refreshStatus: () => void) {
  const [result, setResult] = useState<Result | null>(null)
  const [searching, setSearching] = useState(false)
  useEffect(() => {
    if (!active) return
    let current = true
    let timer: number | undefined
    const criteria = { query, hideAgentFiles }
    setSearching(true)
    const load = async () => {
      try {
        const reply = await window.electronAPI.diskIndexRecent?.(query, hideAgentFiles)
        if (!current) return
        if (!reply) {
          setResult({ ...criteria, hits: EMPTY, error: '최근 파일을 읽지 못했습니다.' })
          return
        }
        if (reply.success) setResult({ ...criteria, hits: reply.results })
        else {
          setResult({ ...criteria, hits: EMPTY, error: reply.error, update: reply.state === 'update' })
          if (reply.state === 'update') return
          if (reply.state) refreshStatus()
        }
      } catch {
        if (current) setResult({ ...criteria, hits: EMPTY, error: '최근 파일을 읽지 못했습니다.' })
      } finally {
        if (current) setSearching(false)
      }
      if (current) timer = window.setTimeout(() => void load(), POLL_MS)
    }
    timer = window.setTimeout(() => void load(), 120)
    return () => { current = false; window.clearTimeout(timer) }
  }, [active, query, hideAgentFiles, refreshStatus])

  const shown = result?.query === query && result.hideAgentFiles === hideAgentFiles ? result : null
  return { hits: shown?.hits ?? EMPTY, error: shown?.error, update: shown?.update === true, searching: active && (searching || !shown) }
}
