// Drawn over an agent pane while `세션 다시 시작` waits for the new CLI (up to 15 s in main's restartAgent):
// without it the pane looks unchanged until the shells are swapped. The swap gives the pane a new shell ID,
// so the cover goes away with the old shell; on failure it is cleared and a toast says why.
import { RiLoader4Line } from 'react-icons/ri'
import { useAgentRestartingStore } from '../../hooks/useAgentSessionRestart'
import './AgentSleepCover.css'

export function AgentRestartCover({ shellId }: { shellId: string }) {
  const restarting = useAgentRestartingStore(state => state.shells.has(shellId))
  if (!restarting) return null
  return (
    <div className="agent-sleep-cover agent-restart-cover" role="status" onMouseDown={event => event.stopPropagation()}>
      <RiLoader4Line className="agent-sleep-icon agent-sleep-spin" aria-hidden />
      <p className="agent-sleep-title">세션을 다시 시작하는 중…</p>
      <p className="agent-sleep-desc">새 CLI를 띄워 같은 대화를 이어서 엽니다. 준비되면 이 칸이 새 세션으로 바뀝니다.</p>
    </div>
  )
}
