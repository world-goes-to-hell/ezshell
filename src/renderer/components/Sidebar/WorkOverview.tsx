import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { RiArrowLeftLine, RiArrowRightUpLine, RiCloseLine } from 'react-icons/ri'
import type { TabGroupView } from '../../hooks/useTabGroups'
import { assignTabs } from '../../lib/localWorkspaceTree'
import { focusTabPane, focusPaneInput } from '../../lib/paneFocus'
import { MAIN_PANE } from '../../lib/splitTree'
import { previewTabHost, tabHost } from '../../lib/tabHosts'
import { terminalWithin } from '../../lib/terminalPanes'
import { useTerminalStore } from '../../stores/terminalStore'
import { useShortcutsStore } from '../../stores/shortcutsStore'
import { QUICK_CAPTURE_SHORTCUTS, WORK_OVERVIEW_SHORTCUT } from '../../lib/shortcutCapture'
import { matchesBinding } from '../../lib/shortcutMatch'
import type { AgentMessageSession } from '../../types'
import type { WorkOverviewSection, WorkOverviewState } from '../../types/workOverview'
import { useAgentMessagesStore } from '../Terminal/AgentMessages'
import { localAgentAppearance } from './LocalSessionAgents'
import { positionPreview, WorkOverviewCards } from './WorkOverviewCards'
import './WorkOverview.css'

const PREVIEW_OPEN_MS = 300
const PREVIEW_CLOSE_MS = 420
const OPEN_DIALOG = '[role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"])'
type WorkView = Pick<TabGroupView, 'projectNodes' | 'groups'>
type AgentEntry = { agent: AgentMessageSession; tabId: string }
type PreviewRequest = { id: string; focus: boolean; anchor: HTMLButtonElement }

export function WorkOverview({ groupView }: { groupView: WorkView }) {
  const [overview, setOverview] = useState(false)
  const [external, setExternal] = useState<number | null>(null)
  // Ctrl+Alt+Space unless changed in settings > 키보드 단축키 (Tab Tab until 2026-11-24)
  const overviewKeys = useShortcutsStore(state => state.getEffectiveKeys(WORK_OVERVIEW_SHORTCUT))
  const primaryCapture = useShortcutsStore(state => state.getEffectiveKeys(QUICK_CAPTURE_SHORTCUTS[0]))
  const secondaryCapture = useShortcutsStore(state => state.getEffectiveKeys(QUICK_CAPTURE_SHORTCUTS[1]))
  const returnFocus = useRef<HTMLElement | null>(null)
  const close = () => setOverview(false)

  // The helper that hears the shortcut while another program is in front gets the same binding
  useEffect(() => {
    window.electronAPI.setWorkOverviewKey?.(overviewKeys)
  }, [overviewKeys])

  useEffect(() => {
    if (/^Win/i.test(navigator.platform)) window.electronAPI.setQuickCaptureKeys?.([primaryCapture, secondaryCapture])
  }, [primaryCapture, secondaryCapture])

  useEffect(() => {
    if (overview) return
    // Capture phase: the shortcut works while a terminal or a text box has the keyboard (the app-wide handler
    // skips those), and the key does not reach the shell
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return
      if (event.isComposing || event.defaultPrevented || !matchesBinding(event, overviewKeys)) return
      // A dialog has the keys (settings records new shortcuts there)
      if (document.querySelector(OPEN_DIALOG)) return
      event.preventDefault()
      event.stopPropagation()
      returnFocus.current = event.target instanceof HTMLElement ? event.target : null
      setOverview(true)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [overview, overviewKeys])

  useEffect(() => {
    const api = window.electronAPI
    const offRequest = api.onWorkOverviewRequest(requestId => setExternal(requestId))
    const offClosed = api.onWorkOverviewClosed(requestId => setExternal(current => current === requestId ? null : current))
    const offJump = api.onWorkOverviewJump(agentId => {
      const { snapshot, panes } = useAgentMessagesStore.getState()
      const agent = snapshot.agents.find(item => item.id === agentId && item.active)
      const tabId = agent && panes[agent.shellId]
      if (agent && tabId && useTerminalStore.getState().terminals.get(tabId)?.local) focusAgent({ agent, tabId })
    })
    return () => { offRequest(); offClosed(); offJump() }
  }, [])

  return <>
    <Dialog.Root open={overview} onOpenChange={open => { if (!open) close() }}>
      {overview && <WorkOverviewDialog groupView={groupView} returnFocus={returnFocus} close={close} />}
    </Dialog.Root>
    {external !== null && <WorkOverviewPublication requestId={external} groupView={groupView} />}
  </>
}

function useWorkOverviewEntries({ projectNodes, groups }: WorkView) {
  const terminals = useTerminalStore(state => state.terminals)
  const agents = useAgentMessagesStore(state => state.snapshot.agents)
  const paneTabs = useAgentMessagesStore(state => state.panes)
  return useMemo(() => {
    const localTabs = [...terminals].flatMap(([id, terminal]) => terminal.local ? [{ id, cwd: terminal.local.cwd }] : [])
    const assignment = assignTabs(localTabs, projectNodes.flatMap(project => project.worktrees.map(tree => tree.path)))
    const unregistered = new Set(assignment.others)
    const entries = agents.flatMap(agent => {
      const tabId = paneTabs[agent.shellId]
      return agent.active && tabId && terminals.get(tabId)?.local ? [{ agent, tabId }] : []
    })
    const entriesByTab = new Map<string, AgentEntry[]>()
    for (const entry of entries) {
      const list = entriesByTab.get(entry.tabId)
      if (list) list.push(entry)
      else entriesByTab.set(entry.tabId, [entry])
    }
    const byTabs = (ids: readonly string[]) => ids.flatMap(id => entriesByTab.get(id) ?? [])
    const sections: WorkOverviewSection<AgentEntry>[] = projectNodes.map(project => ({
      key: project.folder, name: project.name, path: project.folder,
      worktrees: project.worktrees.map(tree => ({ ...tree, entries: byTabs(assignment.byWorktree.get(tree.path) ?? []) }))
    }))
    for (const group of groups) {
      const ids = group.tabIds.filter(id => unregistered.has(id))
      if (ids.length === 0) continue
      const path = terminals.get(ids[0])?.local?.cwd ?? ''
      sections.push({
        key: group.key, name: path ? group.label : '다른 로컬 터미널', path,
        worktrees: [{ path, branch: null, entries: byTabs(ids) }]
      })
    }
    return { entries, sections }
  }, [agents, groups, paneTabs, projectNodes, terminals])
}

function agentPane({ agent, tabId }: AgentEntry) {
  return tabHost(tabId).querySelector<HTMLElement>(`[data-local-shell-id="${CSS.escape(agent.shellId)}"]`)
}

function focusAgent(entry: AgentEntry) {
  focusTabPane(useTerminalStore.getState().focusTerminal, entry.tabId, agentPane(entry)?.dataset.pane ?? MAIN_PANE)
}

function WorkOverviewPublication({ requestId, groupView }: { requestId: number; groupView: WorkView }) {
  const { entries, sections } = useWorkOverviewEntries(groupView)
  useLayoutEffect(() => {
    const root = document.documentElement
    const state: WorkOverviewState = {
      sections: sections.map(section => ({ ...section, worktrees: section.worktrees.map(tree => ({
        ...tree, entries: tree.entries.map(({ agent }) => {
          const { name, label, description, status } = localAgentAppearance(agent)
          return { id: agent.id, kind: agent.kind, name, label, description, status }
        })
      })) })),
      theme: {
        id: root.dataset.theme ?? '', scheme: root.dataset.scheme ?? '',
        tokens: Object.fromEntries(Array.from(root.style).filter(key => key.startsWith('--'))
          .map(key => [key, root.style.getPropertyValue(key)]))
      }
    }
    window.electronAPI.publishWorkOverview(requestId, state)
  }, [requestId, sections])

  useEffect(() => window.electronAPI.onWorkOverviewPreview((id, agentId) => {
    if (id !== requestId) return
    const entry = entries.find(({ agent }) => agent.id === agentId)
    const pane = entry && agentPane(entry)
    const terminal = pane && terminalWithin(pane)
    const buffer = terminal?.buffer.active
    const lines = []
    if (buffer && terminal) {
      const end = Math.min(buffer.length, buffer.baseY + terminal.rows)
      for (let row = Math.max(0, end - 100); row < end; row++) lines.push(buffer.getLine(row)?.translateToString(true) ?? '')
    }
    window.electronAPI.publishWorkOverviewPreview(requestId, agentId, lines.join('\n').trimEnd())
  }), [entries, requestId])
  return null
}

function WorkOverviewDialog({ groupView, returnFocus, close }: {
  groupView: WorkView
  returnFocus: RefObject<HTMLElement | null>
  close: () => void
}) {
  const { entries, sections } = useWorkOverviewEntries(groupView)
  const [request, setRequest] = useState<PreviewRequest | null>(null)
  const [position, setPosition] = useState<CSSProperties>()
  const content = useRef<HTMLDivElement>(null)
  const previewPanel = useRef<HTMLElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const pressedTarget = useRef<EventTarget | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const jumping = useRef(false)
  const clearTimer = useCallback(() => window.clearTimeout(timer.current), [])
  const covered = useCallback(() => content.current?.getAttribute('aria-hidden') === 'true', [])
  useEffect(() => clearTimer, [clearTimer])
  useLayoutEffect(() => {
    if (!request) return
    const reposition = () => setPosition(positionPreview(request.anchor))
    reposition()
    window.addEventListener('resize', reposition)
    return () => window.removeEventListener('resize', reposition)
  }, [request])

  const preview = request && entries.find(entry => entry.agent.id === request.id)
  useEffect(() => {
    if (request && !preview) setRequest(null)
  }, [request, preview])

  const dismissPreview = (restoreFocus = false) => {
    clearTimer()
    setRequest(null)
    if (restoreFocus && preview) document.querySelector<HTMLElement>(`.work-overview-agent[data-agent-id="${CSS.escape(preview.agent.id)}"]`)?.focus({ preventScroll: true })
  }
  const leavePreview = useCallback(() => {
    clearTimer()
    // A modal on top takes the pointer and focus. Keep the preview in place until it closes.
    if (covered()) return
    timer.current = window.setTimeout(() => {
      if (covered()) return
      const panel = previewPanel.current
      if (panel && (panel.matches(':hover') || panel.contains(document.activeElement))) return
      setRequest(null)
    }, PREVIEW_CLOSE_MS)
  }, [clearTimer, covered])

  const previewOpen = Boolean(preview)
  useLayoutEffect(() => {
    const panel = previewPanel.current
    if (!previewOpen || !panel) return
    // The tab is physically inside the preview and belongs to another React portal.
    // Native pointer events follow the DOM boundary shared by the header and the tab.
    const onEnter = (event: PointerEvent) => { if (event.pointerType !== 'touch') clearTimer() }
    const onLeave = (event: PointerEvent) => { if (event.pointerType !== 'touch') leavePreview() }
    panel.addEventListener('pointerenter', onEnter)
    panel.addEventListener('pointerleave', onLeave)
    return () => {
      panel.removeEventListener('pointerenter', onEnter)
      panel.removeEventListener('pointerleave', onLeave)
    }
  }, [previewOpen, clearTimer, leavePreview])

  const jump = (entry: AgentEntry) => {
    jumping.current = true
    close()
    focusAgent(entry)
  }

  const renderAgent = (entry: AgentEntry) => {
    const { agent } = entry
    const { name, label, description, icons, status } = localAgentAppearance(agent)
    return (
      <li key={agent.id}>
        <button type="button" className="work-overview-agent" data-agent-id={agent.id} data-status={status}
          data-previewing={preview?.agent.id === agent.id || undefined}
          aria-label={description} aria-keyshortcuts="ArrowRight"
          onPointerEnter={event => {
            if (event.pointerType === 'touch') return
            clearTimer()
            if (previewPanel.current?.contains(document.activeElement)) return
            const anchor = event.currentTarget
            timer.current = window.setTimeout(() => {
              if (!covered()) setRequest({ id: agent.id, focus: false, anchor })
            }, PREVIEW_OPEN_MS)
          }}
          onPointerLeave={event => { if (event.pointerType !== 'touch') leavePreview() }}
          onKeyDown={event => {
            if (event.key !== 'ArrowRight') return
            event.preventDefault()
            clearTimer()
            setRequest({ id: agent.id, focus: true, anchor: event.currentTarget })
          }}
          onClick={() => jump(entry)}>
          {icons}
          <span className="work-overview-agent-name">{name}</span>
          <span className="work-overview-status">{label}</span>
          <RiArrowRightUpLine className="work-overview-jump" aria-hidden />
        </button>
      </li>
    )
  }

  return (
    <Dialog.Portal>
      <Dialog.Overlay className="work-overview-backdrop" />
      <Dialog.Content ref={content} className="work-overview" aria-describedby={undefined}
        onPointerDownCapture={event => { pressedTarget.current = event.target }}
        onClick={event => {
          const target = event.target
          if (target !== pressedTarget.current || event.ctrlKey) return
          if (target === event.currentTarget || (target instanceof HTMLElement &&
            target.matches('.work-overview-board, .work-overview-heading, .work-overview-grid'))) close()
        }}
        onOpenAutoFocus={event => { event.preventDefault(); title.current?.focus({ preventScroll: true }) }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          if (!jumping.current && returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true })
        }}
        onEscapeKeyDown={event => {
          if (!preview) return
          event.preventDefault()
          event.stopPropagation()
          dismissPreview(true)
        }}>
        <div className="work-overview-board">
          <header className="work-overview-heading">
            <Dialog.Title ref={title} tabIndex={-1}>로컬 작업 현황</Dialog.Title>
            <span className="work-overview-help">마우스를 올려 미리보기 · 클릭해 이동</span>
            <Dialog.Close type="button" className="work-overview-icon" aria-label="로컬 작업 현황 닫기" title="닫기 (Esc)"><RiCloseLine size={20} /></Dialog.Close>
          </header>
          <WorkOverviewCards sections={sections} renderAgent={renderAgent} />
        </div>
        {preview && (
          <section className="work-overview-card work-overview-preview" ref={previewPanel} style={position} aria-label="에이전트 미리보기">
            <header className="work-overview-header">
              <button type="button" className="work-overview-icon" aria-label="작업 목록으로 돌아가기" title="작업 목록으로 돌아가기 (Esc)" onClick={() => dismissPreview(true)}>
                <RiArrowLeftLine size={18} />
              </button>
              <h3>{localAgentAppearance(preview.agent).description}</h3>
              <button type="button" className="work-overview-icon" aria-label="에이전트 창으로 이동" title="에이전트 창으로 이동" onClick={() => jump(preview)}>
                <RiArrowRightUpLine size={18} />
              </button>
            </header>
            <AgentPreview key={`${preview.tabId}:${preview.agent.shellId}`} entry={preview} focus={request?.focus ?? false} />
          </section>
        )}
      </Dialog.Content>
    </Dialog.Portal>
  )
}

function AgentPreview({ entry: { tabId, agent }, focus }: { entry: AgentEntry; focus: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const paneSelector = `[data-local-shell-id="${CSS.escape(agent.shellId)}"]`
  useLayoutEffect(() => {
    if (ref.current) return previewTabHost(tabId, ref.current)
  }, [tabId])
  useEffect(() => {
    if (!focus) return
    const frame = requestAnimationFrame(() => {
      const pane = ref.current?.querySelector<HTMLElement>(paneSelector)
      if (pane) focusPaneInput(pane)
    })
    return () => cancelAnimationFrame(frame)
  }, [focus, paneSelector])

  return (
    <div className="work-overview-preview-host" ref={ref}>
      <style>{`.work-overview-preview-host .local-terminal-tab > .local-terminal-pane:not(${paneSelector}) { display: none; }`}</style>
    </div>
  )
}
