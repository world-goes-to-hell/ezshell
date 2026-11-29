// The agent-message panel's older messages: this run's pages behind the snapshot, then earlier runs' history
// (docs/plan/2026-11-29-agent-message-storage.md). Kept while the dialog is open.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { AgentMessage, AgentMessagePage, AgentMessagesSnapshot } from '../types'
import { cursorOf, firstLiveCursor, mergeMessagePages, MESSAGE_PAGE, type MessageCursor } from '../lib/agentMessagePages'

// Pages read in one go when they add nothing new (repeats of the snapshot) or nothing that is shown
const MAX_PAGES = 10

interface HistoryState {
  search: string
  messages: AgentMessage[]
  cursor: MessageCursor | null
  more: boolean
}

const freshHistory = (search: string): HistoryState => ({ search, messages: [], cursor: null, more: true })

/**
 * `messages`: the snapshot with this run's older pages. `history`: earlier runs' messages read so far (newest last).
 * `loadOlder(withHistory, shown)`: the next page back; history only when asked and this run has nothing older.
 * `shown` tells which history messages the caller will show, so pages that show nothing are read on through.
 */
export function useAgentMessagePages(snapshot: AgentMessagesSnapshot, search: string) {
  const [older, setOlder] = useState<AgentMessage[]>([])
  const [live, setLive] = useState<{ cursor?: MessageCursor | null; done: boolean }>({ done: false })
  const [history, setHistory] = useState<HistoryState>(() => freshHistory(search))
  const [loading, setLoading] = useState(false)
  // Bumped when the search changes: a history page read for the old search is dropped
  const generation = useRef(0)
  const shownRef = useRef<(message: AgentMessage) => boolean>(() => true)
  const busy = useRef<'live' | 'history' | null>(null)
  // Once the user has paged into the history, a new search reads it again by itself
  const historyOpened = useRef(false)
  const api = window.electronAPI

  const messages = useMemo(() => mergeMessagePages(snapshot.messages, older), [snapshot.messages, older])
  const total = snapshot.messageCount ?? snapshot.messages.length
  const liveMore = typeof api.agentMessagesBefore === 'function' && !live.done && total > messages.length
  const historyMore = typeof api.agentMessagesHistory === 'function' && history.more

  async function readHistory(state: HistoryState) {
    const current = generation.current
    let { cursor, more } = state
    const found: AgentMessage[] = []
    for (let page = 0; page < MAX_PAGES && more; page++) {
      const result: AgentMessagePage | null = await api.agentMessagesHistory!(cursor, MESSAGE_PAGE, state.search || undefined)
      if (current !== generation.current) return
      if (!result) break
      found.push(...result.messages)
      cursor = cursorOf(result.messages) ?? cursor
      more = result.more && result.messages.length > 0
      if (result.messages.some(message => shownRef.current(message))) break
    }
    setHistory(previous => previous.search !== state.search ? previous
      : { ...previous, messages: mergeMessagePages(found, previous.messages), cursor, more })
  }

  async function readLive() {
    const known = new Set(messages.map(message => message.id))
    let cursor = live.cursor === undefined ? firstLiveCursor(snapshot.messages) : live.cursor
    let done = false
    const found: AgentMessage[] = []
    for (let page = 0; page < MAX_PAGES; page++) {
      const result: AgentMessagePage | null = await api.agentMessagesBefore!(cursor, MESSAGE_PAGE)
      if (!result) break
      cursor = cursorOf(result.messages) ?? cursor
      const added = result.messages.filter(message => !known.has(message.id))
      found.push(...added)
      if (!result.more || result.messages.length === 0) { done = true; break }
      if (added.length > 0) break
    }
    setOlder(previous => mergeMessagePages(found, previous))
    setLive({ cursor, done })
  }

  async function run(kind: 'live' | 'history', read: () => Promise<void>) {
    busy.current = kind
    setLoading(true)
    const current = generation.current
    try {
      await read()
    } catch {
      // Locked or gone: the button stays for another try
    } finally {
      // A history read the search replaced: the newer read owns the flags now
      if (kind === 'live' || current === generation.current) {
        busy.current = null
        setLoading(false)
      }
    }
  }

  const loadOlder = (withHistory: boolean, shown: (message: AgentMessage) => boolean) => {
    if (busy.current) return
    shownRef.current = shown
    if (liveMore) void run('live', readLive)
    else if (withHistory && historyMore) {
      historyOpened.current = true
      void run('history', () => readHistory(history))
    }
  }

  // A new search starts the history over: read again by itself when it was open, after the typing settles
  useEffect(() => {
    if (search === history.search) return
    generation.current++
    if (busy.current === 'history') {
      busy.current = null
      setLoading(false)
    }
    const next = freshHistory(search)
    setHistory(next)
    if (!historyOpened.current || typeof api.agentMessagesHistory !== 'function') return
    const timer = window.setTimeout(() => { if (!busy.current) void run('history', () => readHistory(next)) }, 300)
    return () => window.clearTimeout(timer)
    // Only the search drives this; the history it compares with is the one of the same render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search])

  return { messages, history: history.messages, liveMore, historyMore, loading, loadOlder }
}
