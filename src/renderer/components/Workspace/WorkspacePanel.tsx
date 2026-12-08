import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { RiChat3Line, RiChatHistoryLine, RiCloseLine, RiFileEditLine, RiFolder3Line, RiGitBranchLine, RiPlayCircleLine } from 'react-icons/ri'
import { useWorkspacePanelStore } from '../../stores/workspacePanelStore'
import { SIDEBAR_RAIL_WIDTH, WORKSPACE_DEFAULT_WIDTH, WORKSPACE_MAX_WIDTH, WORKSPACE_MIN_WIDTH, clampWorkspaceWidth, type WorkspaceSection } from '../../lib/workspacePanel'
import { moveTabFocus } from '../../lib/tabListKeys'
import { AgentHistoryPanel } from '../AgentHistory/AgentHistoryPanel'
import { RocketChatWorkspace, useRocketChatUnread } from '../RocketChat/RocketChatWorkspace'
import { useWorkspaceDirectory } from '../../hooks/useWorkspaceDirectory'
import { WorkspaceFiles, WorkspaceGit, WorkspaceNote } from './WorkspaceBrowser'
import { WorkspaceChanges } from './WorkspaceChanges'
import { WorkspaceRuns } from './WorkspaceRuns'
import { relativeInside } from '../../lib/workspaceDetails'
import { prefetchWorkspaceGit } from '../../lib/workspaceGitReads'
import { useGitTarget } from './useGitTarget'
import './Workspace.css'

const SECTIONS: ReadonlyArray<{ id: WorkspaceSection; label: string; Icon: typeof RiChatHistoryLine }> = [
  { id: 'history', label: '대화 기록', Icon: RiChatHistoryLine },
  { id: 'files', label: '파일', Icon: RiFolder3Line },
  { id: 'changes', label: '변경', Icon: RiFileEditLine },
  { id: 'git', label: 'Git 기록', Icon: RiGitBranchLine },
  { id: 'run', label: '실행', Icon: RiPlayCircleLine },
  { id: 'rocketchat', label: '로켓챗', Icon: RiChat3Line }
]
const KEY_STEP = 24
const REVEAL_WAIT_MS = 3000
const PREFETCH_DELAY_MS = 250

/**
 * "작업 공간": docked right of the main area for work in local shells. It sits beside the terminals
 * instead of over them, so it stays in view while typing.
 */
export function WorkspacePanel({ windowWidth, sidebarWidth }: { windowWidth: number; sidebarWidth: number }) {
  const isOpen = useWorkspacePanelStore(state => state.isOpen)
  const width = useWorkspacePanelStore(state => state.width)
  const selectedSection = useWorkspacePanelStore(state => state.section)
  const close = useWorkspacePanelStore(state => state.close)
  const open = useWorkspacePanelStore(state => state.open)
  const setWidth = useWorkspacePanelStore(state => state.setWidth)
  const setSection = useWorkspacePanelStore(state => state.setSection)
  const rocketChat = useRocketChatUnread()
  const section = selectedSection === 'rocketchat' && !rocketChat.enabled ? 'history' : selectedSection
  // Read on every tab (also the history): the other tabs then open on a folder already known
  const { folder, shellId, isLoading, settled } = useWorkspaceDirectory(isOpen)
  const target = useGitTarget(folder, isOpen && (section === 'files' || section === 'changes' || section === 'git') ? section : null)
  const { clearSelection, filesFolder } = target
  // What the Git tabs show first is read ahead, a moment after the folder is known (not competing with
  // what the panel draws when it opens)
  useEffect(() => {
    if (!isOpen || !folder) return
    const timer = window.setTimeout(() => void prefetchWorkspaceGit(folder).catch(() => undefined), PREFETCH_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [isOpen, folder])
  const reveal = useWorkspacePanelStore(state => state.reveal)
  const finishReveal = useWorkspacePanelStore(state => state.finishReveal)
  // A chat link uses its shell's folder when the selected repository does not contain the link.
  const ready = Boolean(reveal && folder && settled && shellId === reveal.shellId)
  const shellRelative = ready && reveal && folder ? relativeInside(folder, reveal.folder) : null
  const filesRelative = shellRelative !== null && reveal ? relativeInside(filesFolder, reveal.folder) : null
  const showShellFolder = shellRelative !== null && filesRelative === null
  const revealRelative = showShellFolder ? shellRelative : filesRelative
  useEffect(() => {
    if (!reveal) return
    if (ready) {
      // Outside the panel's folder: the file manager, as before
      if (shellRelative === null) {
        finishReveal(reveal.seq)
        reveal.fallback()
      } else if (showShellFolder) {
        clearSelection()
      }
      return
    }
    // The chat's shell never became the panel's (or its folder was not read): the file manager
    const timer = window.setTimeout(() => {
      if (useWorkspacePanelStore.getState().reveal?.seq !== reveal.seq) return
      finishReveal(reveal.seq)
      reveal.fallback()
    }, Math.max(0, REVEAL_WAIT_MS - (Date.now() - reveal.at)))
    return () => window.clearTimeout(timer)
  }, [reveal, ready, shellRelative, showShellFolder, clearSelection, finishReveal])
  // The latest dragged width: the pointer-up handler may still belong to the render before it
  const drag = useRef<{ startX: number; startWidth: number; width?: number } | null>(null)
  const headerRef = useRef<HTMLElement>(null)
  const focusRailOnClose = useRef(false)
  useLayoutEffect(() => {
    if (isOpen || !focusRailOnClose.current) return
    focusRailOnClose.current = false
    headerRef.current?.querySelector<HTMLButtonElement>(`#workspace-rail-${section}`)?.focus({ preventScroll: true })
  }, [isOpen, section])

  const clampWidth = (next: number) => clampWorkspaceWidth(next, windowWidth, sidebarWidth)
  const shown = isOpen ? clampWidth(width) : SIDEBAR_RAIL_WIDTH

  // The moves are heard on the window: the pointer soon leaves the thin edge (over a terminal, which
  // keeps its own pointer handling), and pointer capture did not hold for it
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    drag.current = { startX: event.clientX, startWidth: shown }
    const onMove = (move: globalThis.PointerEvent) => {
      if (!drag.current) return
      // Dragging the left edge to the left makes the panel wider
      const next = clampWidth(drag.current.startWidth - (move.clientX - drag.current.startX))
      drag.current.width = next
      setWidth(next, false)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      const dragged = drag.current?.width
      drag.current = null
      if (dragged !== undefined) setWidth(dragged, true)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const next = clampWidth(shown + (event.key === 'ArrowLeft' ? KEY_STEP : -KEY_STEP))
    if (next !== shown) setWidth(next, true)
  }

  return (
    <aside className={isOpen ? 'workspace-panel' : 'workspace-rail'} style={{ width: shown }} aria-label="작업 공간">
      {isOpen && <div
        className="workspace-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="작업 공간 폭"
        aria-valuenow={shown}
        aria-valuemin={WORKSPACE_MIN_WIDTH}
        aria-valuemax={clampWidth(WORKSPACE_MAX_WIDTH)}
        tabIndex={0}
        title="끌어서 폭 조절 · 두 번 누르면 기본 폭"
        onPointerDown={onPointerDown}
        onDoubleClick={() => setWidth(WORKSPACE_DEFAULT_WIDTH, true)}
        onKeyDown={onKeyDown}
      />}
      <header ref={headerRef} className="workspace-header">
        <div className="workspace-sections" role={isOpen ? 'tablist' : 'group'} aria-label="작업 공간 구역">
          {SECTIONS.map(({ id, label, Icon }) => {
            if (id === 'rocketchat' && !rocketChat.enabled) return null
            const unread = id === 'rocketchat' ? rocketChat.unread : 0
            const description = unread > 0 ? `${label} · 안 읽음 ${unread}` : label
            return (
              <button
                key={id}
                type="button"
                role={isOpen ? 'tab' : undefined}
                id={`workspace-${isOpen ? 'tab' : 'rail'}-${id}`}
                aria-label={description}
                title={description}
                aria-selected={isOpen ? section === id : undefined}
                aria-controls={isOpen ? 'workspace-content' : undefined}
                aria-expanded={isOpen ? undefined : false}
                tabIndex={isOpen && section !== id ? -1 : 0}
                className={`workspace-section${isOpen && section === id ? ' is-active' : ''}`}
                onKeyDown={isOpen ? event => moveTabFocus(event, true) : undefined}
                onClick={() => isOpen ? setSection(id) : open(id)}
              >
                <Icon size={15} aria-hidden="true" />
                <span className="workspace-section-label" aria-hidden="true">{id === 'history' ? '대화' : label}</span>
                {unread > 0 && <span className="rocketchat-count rocketchat-tab-count" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
              </button>
            )
          })}
        </div>
        {isOpen && <button type="button" className="workspace-close" onClick={() => {
          focusRailOnClose.current = true
          close()
        }} aria-label="작업 공간 닫기" title="닫기">
          <RiCloseLine size={16} />
        </button>}
      </header>
      {isOpen && <div className="workspace-content" id="workspace-content" role="tabpanel" aria-labelledby={`workspace-tab-${section}`}>
        {section === 'history' ? <AgentHistoryPanel />
          : section === 'run' ? <WorkspaceRuns folder={folder} />
          : section === 'rocketchat' ? <RocketChatWorkspace snapshot={rocketChat} />
          : folder ? (section === 'files' ? <WorkspaceFiles folder={showShellFolder ? folder : filesFolder}
              picker={showShellFolder ? undefined : target.picker} onRefreshRepositories={target.refresh} onRevealed={finishReveal}
              reveal={reveal && revealRelative !== null ? { relative: revealRelative, seq: reveal.seq } : null} />
            : section === 'changes' ? <WorkspaceChanges target={target} /> : <WorkspaceGit target={target} />)
          : <WorkspaceNote>{isLoading ? '작업 폴더를 확인하는 중…' : shellId
            ? '현재 작업 폴더를 읽지 못했습니다.'
            : '로컬 터미널을 선택하면 작업 폴더를 볼 수 있습니다.'}</WorkspaceNote>}
      </div>}
    </aside>
  )
}
