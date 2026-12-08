import type { CSSProperties, ReactNode } from 'react'
import { RiFolder3Line, RiGitBranchLine } from 'react-icons/ri'
import { folderLabel } from '../../lib/localWorkspaceTree'
import type { WorkOverviewSection } from '../../types/workOverview'

export function WorkOverviewCards<Entry>({ sections, renderAgent }: {
  sections: WorkOverviewSection<Entry>[]; renderAgent: (entry: Entry) => ReactNode
}) {
  return <div className="work-overview-grid">
    {sections.length === 0 && <p className="work-overview-empty">표시할 로컬 작업이 없습니다.</p>}
    {sections.map(section => (
      <section key={section.key} className="work-overview-card work-overview-project">
        <h3 title={section.path || undefined}><RiFolder3Line aria-hidden />{section.name}</h3>
        {section.worktrees.map(tree => (
          <div key={tree.path} className="work-overview-worktree">
            {(tree.branch || section.worktrees.length > 1) && (
              <div className="work-overview-branch" title={tree.path}><RiGitBranchLine aria-hidden />{tree.branch ?? folderLabel(tree.path)}</div>
            )}
            {tree.entries.length
              ? <ul className="work-overview-agents">{tree.entries.map(renderAgent)}</ul>
              : <p className="work-overview-empty">실행 중인 에이전트 없음</p>}
          </div>
        ))}
      </section>
    ))}
  </div>
}

const PREVIEW_HEIGHT_SHARE = 0.8

export function positionPreview(anchor: HTMLElement): CSSProperties {
  const margin = 20
  const gap = 10
  const box = anchor.getBoundingClientRect()
  const left = box.left - margin - gap
  const right = innerWidth - box.right - margin - gap
  // Most of the screen's height: a conversation or log needs rows more than width (2026-11-24 user
  // request: 460px showed only a few tool lines)
  const maxHeight = Math.min(Math.max(460, Math.round(innerHeight * PREVIEW_HEIGHT_SHARE)), innerHeight - 2 * margin)
  if (Math.max(left, right) >= 360) {
    const width = Math.min(680, Math.max(left, right))
    return {
      width, height: maxHeight,
      left: right >= left ? box.right + gap : box.left - gap - width,
      top: Math.min(innerHeight - margin - maxHeight, Math.max(margin, box.top - 30))
    }
  }

  const above = box.top - margin - gap
  const below = innerHeight - box.bottom - margin - gap
  const width = Math.min(680, innerWidth - 2 * margin)
  const height = Math.min(maxHeight, Math.max(above, below, 180))
  return {
    width, height,
    left: Math.max(margin, Math.min(innerWidth - margin - width, box.left)),
    top: Math.max(margin, Math.min(innerHeight - margin - height, below >= above ? box.bottom + gap : box.top - gap - height))
  }
}
