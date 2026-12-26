import { RiComputerLine } from 'react-icons/ri'
import type { PcLinkPeer } from '../../lib/pcLink'
import './PcLink.css'

/** Whose sessions and work the sidebar shows: this PC's, or one linked PC's */
export function PcTabs({ peers, selectedId, onSelect }: {
  peers: readonly PcLinkPeer[]
  /** null: this PC */
  selectedId: string | null
  onSelect: (peerId: string | null) => void
}) {
  const tabs = [{ id: null as string | null, name: '이 PC' }, ...peers]
  return (
    <div className="pc-tabs" role="tablist" aria-label="보는 PC">
      {tabs.map(tab => (
        <button key={tab.id ?? 'this'} type="button" role="tab" className="pc-tab" aria-selected={tab.id === selectedId}
          title={tab.id === null ? '이 PC 의 세션과 작업' : `${tab.name} 의 세션과 작업`} onClick={() => onSelect(tab.id)}>
          <RiComputerLine size={13} aria-hidden="true" />
          <span>{tab.name}</span>
        </button>
      ))}
    </div>
  )
}
