import { useEffect, useRef, useState } from 'react'
import { RiRestartLine } from 'react-icons/ri'
import { create } from 'zustand'
import { swapPaneShell } from '../lib/agentSessionDrop'
import { queueChatView } from '../lib/pendingChatViews'
import type { PaneId } from '../lib/splitTree'
import { isChatShown } from '../stores/agentChatStore'
import { confirmDialog } from '../stores/confirmStore'
import { toast } from '../stores/toastStore'
import type { TerminalMenuItem } from '../components/Terminal/TerminalContextMenu'
import type { LocalAgentStatus } from '../types'

const TITLE = '세션 다시 시작'
const UNAVAILABLE = '재시작을 사용할 수 없습니다.'

// Shells whose agent is being restarted, read by the pane's cover (the menu that started it has closed)
export const useAgentRestartingStore = create<{ shells: ReadonlySet<string> }>(() => ({ shells: new Set() }))

function markRestarting(shellId: string, on: boolean) {
  useAgentRestartingStore.setState(({ shells }) => {
    if (shells.has(shellId) === on) return { shells }
    const next = new Set(shells)
    if (on) next.add(shellId)
    else next.delete(shellId)
    return { shells: next }
  })
}

export function useAgentSessionRestart({ tabId, pane, shellId, menuOpen, status, draftPending = false, sending = false }: {
  tabId: string; pane: PaneId; shellId: string; menuOpen: boolean; status?: LocalAgentStatus
  draftPending?: boolean; sending?: boolean
}): TerminalMenuItem {
  const [checked, setChecked] = useState<{ key: string; error: string | null }>()
  const [restarting, setRestarting] = useState(false)
  const restartPending = useRef(false)
  const key = `${shellId}:${status ?? ''}`
  const { agentChatRestart, agentChatRestartStatus } = window.electronAPI

  useEffect(() => {
    if (!menuOpen || !agentChatRestartStatus) return
    let current = true
    const show = (error: string | null) => { if (current) setChecked({ key, error }) }
    void agentChatRestartStatus(shellId).then(result => show(result.success ? null : result.error), () => show(UNAVAILABLE))
    return () => { current = false }
  }, [agentChatRestartStatus, key, menuOpen, shellId])

  const reason = !agentChatRestart || !agentChatRestartStatus ? UNAVAILABLE
    : restarting ? '다시 시작하는 중…'
      : sending ? '메시지를 보내는 중입니다.'
        : checked?.key === key ? checked.error : '확인 중…'
  const restart = async () => {
    if (!agentChatRestart || reason || restartPending.current) return
    restartPending.current = true
    setRestarting(true)
    try {
      if (draftPending && !await confirmDialog({
        title: TITLE,
        message: '작성 중인 메시지가 사라집니다. 이 대화를 다시 시작할까요?',
        confirmLabel: '다시 시작',
        danger: true
      })) return
      const chat = isChatShown(shellId)
      // The new CLI may take several seconds to show its input box: the pane says so meanwhile (AgentRestartCover)
      markRestarting(shellId, true)
      const result = await swapPaneShell(tabId, { pane, shellId }, () => agentChatRestart(shellId), '칸의 셸이 바뀌었습니다. 다시 시도해 주세요.')
      if (!result.ok) toast.error('세션을 다시 시작하지 못했습니다', result.error)
      else {
        if (chat) queueChatView(tabId, pane)
        toast.success('세션을 다시 시작했습니다', '같은 대화를 이어서 열고 MCP와 설정을 다시 읽었습니다.')
      }
    } catch {
      toast.error('세션을 다시 시작하지 못했습니다', UNAVAILABLE)
    } finally {
      markRestarting(shellId, false)
      restartPending.current = false
      setRestarting(false)
    }
  }
  return { label: reason ? `${TITLE} (${reason})` : TITLE, icon: RiRestartLine, disabled: Boolean(reason), onSelect: () => void restart() }
}
