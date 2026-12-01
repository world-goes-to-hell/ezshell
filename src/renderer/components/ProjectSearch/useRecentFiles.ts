import { useEffect, useState } from 'react'
import type { DiskIndexRecentHit } from '../../types'

const POLL_MS = 3000
const EMPTY: DiskIndexRecentHit[] = []
type Result = { query: string; hits: DiskIndexRecentHit[]; error?: string; update?: boolean }

export function useRecentFiles(active: boolean, query: string, refreshStatus: () => void) {
  const [result, setResult] = useState<Result | null>(null)
  const [searching, setSearching] = useState(false)
  useEffect(() => {
    if (!active) return
    let current = true
    let timer: number | undefined
    setSearching(true)
    const load = async () => {
      try {
        const reply = await window.electronAPI.diskIndexRecent?.(query)
        if (!current) return
        if (!reply) {
          setResult({ query, hits: EMPTY, error: '최근 파일을 읽지 못했습니다.' })
          return
        }
        if (reply.success) setResult({ query, hits: reply.results })
        else {
          setResult({ query, hits: EMPTY, error: reply.error, update: reply.state === 'update' })
          if (reply.state === 'update') return
          if (reply.state) refreshStatus()
        }
      } catch {
        if (current) setResult({ query, hits: EMPTY, error: '최근 파일을 읽지 못했습니다.' })
      } finally {
        if (current) setSearching(false)
      }
      if (current) timer = window.setTimeout(() => void load(), POLL_MS)
    }
    timer = window.setTimeout(() => void load(), 120)
    return () => { current = false; window.clearTimeout(timer) }
  }, [active, query, refreshStatus])

  const shown = result?.query === query ? result : null
  return { hits: shown?.hits ?? EMPTY, error: shown?.error, update: shown?.update === true, searching: active && (searching || !shown) }
}
