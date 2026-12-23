import { useEffect, useRef } from 'react'
import { INITIAL_SCREEN_WATCH, readScreenWatch } from '../../lib/agentScreenWatch'
import { useAgentScreenReturnStore } from '../../stores/agentScreenReturnStore'
import { useAgentChatStore } from '../../stores/agentChatStore'

const POLL_MS = 1000

/**
 * While the chat shows, reads the agent's screen about once a second; when a screen of the CLI's own has
 * taken the composer's place (lib/agentScreenWatch.ts) the pane goes to the terminal with the 채팅으로 bar,
 * and comes back by itself once the composer returns (agentScreenReturnStore).
 */
export function useAgentScreenWatch(shellId: string, enabled: boolean, onShowTerminal: () => void) {
  const show = useRef(onShowTerminal)
  show.current = onShowTerminal
  useEffect(() => {
    const read = window.electronAPI.agentChatScreenState
    if (!enabled || !read) return
    let watch = INITIAL_SCREEN_WATCH
    let reading = false
    let active = true
    const poll = async () => {
      if (reading || useAgentScreenReturnStore.getState().returns.has(shellId)) return
      reading = true
      try {
        const screen = await read(shellId)
        if (!active) return
        const store = useAgentChatStore.getState()
        const manual = store.chats.get(shellId)?.manualReturn
        if (manual && screen && screen.composer !== null && !screen.approval && !screen.loginStage) store.composerSeen(shellId)
        const next = readScreenWatch(watch, screen, manual)
        watch = next.watch
        if (next.open && !useAgentScreenReturnStore.getState().returns.has(shellId)) {
          const login = Boolean(screen?.loginStage)
          useAgentScreenReturnStore.getState().begin(shellId, login)
          if (!login) show.current()
        }
      } catch {
        watch = INITIAL_SCREEN_WATCH
      } finally {
        reading = false
      }
    }
    void poll()
    const timer = window.setInterval(poll, POLL_MS)
    return () => { active = false; window.clearInterval(timer) }
  }, [shellId, enabled])
}
