import type { ReactNode } from 'react'
import type { IconType } from 'react-icons'
import { RiArrowDownSLine, RiArrowRightSLine } from 'react-icons/ri'

export function LocalSectionHeader({ label, icon: Icon, expanded, onToggle, status, actions }: {
  label: string
  icon?: IconType
  expanded: boolean
  onToggle: () => void
  status?: string
  actions?: ReactNode
}) {
  const Chevron = expanded ? RiArrowDownSLine : RiArrowRightSLine
  return (
    <div className="local-section-row">
      <button type="button" className="local-section-toggle" aria-expanded={expanded} onClick={onToggle}>
        {Icon ? <Icon size={14} className="local-section-icon" data-active={Boolean(status) || undefined} aria-hidden="true" />
          : <span className={`local-worktree-dot${status ? ' is-on' : ''}`} aria-hidden="true" />}
        <span className="local-worktree-label">
          <span className="local-worktree-name">{label}</span>
          {!expanded && status && <span className="local-worktree-tag">{status}</span>}
        </span>
        <span className="local-section-chevron" aria-hidden="true"><Chevron size={14} /></span>
      </button>
      {expanded && actions}
    </div>
  )
}
