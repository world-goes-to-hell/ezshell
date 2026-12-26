// A linked PC's run configurations under its worktree, as this PC's `실행 구성`: they run there.
import { useState } from 'react'
import { RiPlayCircleLine, RiPlayFill, RiRefreshLine, RiStopFill, RiTerminalLine } from 'react-icons/ri'
import type { PcLinkPeer, PcLinkRun, PcLinkRunAction } from '../../lib/pcLink'
import { toast } from '../../stores/toastStore'
import { LocalSectionHeader } from '../Sidebar/LocalSectionHeader'
import '../Sidebar/RunPresets.css'

const ACTIVE = new Set<PcLinkRun['status']>(['preparing', 'starting', 'running'])
const STATE_LABELS: Record<PcLinkRun['status'], string> = {
  idle: '', preparing: '준비 중', starting: '시작 중', running: '실행 중', stopped: '중지됨', crashed: '비정상 종료'
}
const BUTTONS = {
  start: { label: '실행', Icon: RiPlayFill },
  restart: { label: '재기동', Icon: RiRefreshLine },
  stop: { label: '중지', Icon: RiStopFill }
}

export function PeerRuns({ peer, treeId, runs, expanded, onToggle, onChanged }: {
  peer: PcLinkPeer
  treeId: string
  runs: readonly PcLinkRun[]
  expanded: boolean
  onToggle: () => void
  /** Reads the peer's list again, for the new states */
  onChanged: () => void
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const running = runs.filter(run => run.status === 'running').length

  const act = async (run: PcLinkRun, action: PcLinkRunAction) => {
    setBusy(run.id)
    const result = await window.electronAPI.pcLinkRun!(peer.id, treeId, run.id, action)
      .catch(() => ({ success: false as const, error: '요청을 보내지 못했습니다' }))
    setBusy(null)
    if (!result.success) toast.error(`${run.name} · ${BUTTONS[action].label}하지 못했습니다`, result.error)
    onChanged()
  }

  return (
    <div className="local-worktree run-presets">
      <LocalSectionHeader label="실행 구성" icon={RiPlayCircleLine} expanded={expanded} onToggle={onToggle}
        status={running > 0 ? `${running}개 실행 중` : undefined} />
      {expanded && (
        <div className="local-worktree-content run-presets-content">
          <ul className="run-presets-list">
            {runs.map(run => (
              <li key={run.id} className="run-preset" data-peer-run={run.name} data-status={run.status}>
                <div className="run-preset-main">
                  <span className="run-preset-kind" aria-hidden="true"><RiTerminalLine size={11} /></span>
                  <span className="run-preset-name">{run.name}</span>
                  {(ACTIVE.has(run.status) ? ['restart', 'stop'] as const : ['start'] as const).map(action => {
                    const { label, Icon } = BUTTONS[action]
                    return (
                      <button key={action} type="button" className="run-preset-btn" data-action={action} disabled={busy !== null}
                        title={`${peer.name} 에서 ${label}`} aria-label={`${run.name} ${label}`} onClick={() => void act(run, action)}>
                        <Icon size={13} aria-hidden="true" />
                      </button>
                    )
                  })}
                </div>
                {STATE_LABELS[run.status] && (
                  <div className="run-preset-details"><span className="run-preset-state"><span className="run-preset-pill">{STATE_LABELS[run.status]}</span></span></div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
