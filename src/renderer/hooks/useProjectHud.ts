import { useEffect, useState } from 'react'
import type { ProjectNode } from '../components/Sidebar/LocalProjectsTree'
import { useAgentMessagesStore } from '../components/Terminal/AgentMessages'
import { agentIdentityStatus, localAgentName, messagesUnreachable } from '../lib/agentIdentity'
import { localAgentPaneLocation } from '../lib/localPaneShells'
import { assignTabs, pathKey } from '../lib/localWorkspaceTree'
import { focusTabPane } from '../lib/paneFocus'
import { MAIN_PANE } from '../lib/splitTree'
import { useTerminalStore } from '../stores/terminalStore'
import { useUIStore } from '../stores/uiStore'
import { openRunPanel } from '../stores/workspacePanelStore'
import type { ProjectHudAgent, ProjectHudNavigation, ProjectHudPublication } from '../types/projectHud'

const TOKENS = ['--bg-primary', '--bg-secondary', '--bg-tertiary', '--bg-hover', '--bg-modifier-hover',
  '--border', '--border-strong', '--text-primary', '--text-secondary', '--text-muted', '--error', '--error-text',
  '--accent', '--warning', '--success', '--shadow-lg', '--radius-sm', '--radius-lg',
  ...Array.from({ length: 8 }, (_, index) => `--agent-identity-tone-${index + 1}`)]

function publication(projects: readonly ProjectNode[]): ProjectHudPublication {
  const { terminals } = useTerminalStore.getState()
  const { snapshot, panes } = useAgentMessagesStore.getState()
  const tabs = [...terminals].flatMap(([id, tab]) => tab.local ? [{ id, cwd: tab.local.cwd }] : [])
  const assigned = assignTabs(tabs, projects.flatMap(project => project.worktrees.map(tree => tree.path))).byWorktree
  const byTab = new Map<string, ProjectHudAgent[]>()
  for (const agent of snapshot.agents) {
    const tabId = panes[agent.shellId]
    if (!agent.active || !tabId || !terminals.get(tabId)?.local) continue
    const { label, status } = agentIdentityStatus(agent)
    const unreachable = messagesUnreachable(agent)
    const entry = { id: agent.id, kind: agent.kind, status, unreachable,
      label: [localAgentName(agent), label, unreachable && '메시지 연결 없음'].filter(Boolean).join(' · ') }
    const agents = byTab.get(tabId)
    if (agents) agents.push(entry)
    else byTab.set(tabId, [entry])
  }
  const root = document.documentElement
  const css = getComputedStyle(root)
  return {
    theme: {
      scheme: root.dataset.scheme === 'light' ? 'light' : 'dark',
      tokens: Object.fromEntries(TOKENS.map(name => [name, css.getPropertyValue(name).trim()]).filter(([, value]) => value))
    },
    projects: projects.map(project => {
      const paths = project.worktrees.map(tree => tree.path)
      return {
        key: pathKey(project.folder),
        name: project.name,
        worktrees: [...new Set([...paths, ...project.folders].map(pathKey))],
        agents: paths.flatMap(path => (assigned.get(path) ?? []).flatMap(tabId => byTab.get(tabId) ?? []))
      }
    })
  }
}

function navigate(target: ProjectHudNavigation) {
  if (target.kind === 'run') {
    if (useUIStore.getState().zenMode) useUIStore.getState().setZenMode(false)
    openRunPanel(target.folder, { presetId: target.presetId })
    return
  }
  const { snapshot, panes } = useAgentMessagesStore.getState()
  const agent = snapshot.agents.find(item => item.id === target.agentId && item.active)
  if (!agent) return
  const { terminals, focusTerminal } = useTerminalStore.getState()
  const tabId = panes[agent.shellId]
  const tab = terminals.get(tabId)
  if (tab?.local) focusTabPane(focusTerminal, tabId, localAgentPaneLocation(tab, agent)?.pane ?? MAIN_PANE)
}

export function useProjectHud(projects: readonly ProjectNode[], enabled: boolean) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!enabled) {
      setOpen(false)
      return
    }
    const api = window.electronAPI
    let listening = true
    let updated = false
    const off = api.onProjectHudOpenChanged?.(value => { updated = true; setOpen(value) })
    const offNavigation = api.onProjectHudNavigated?.(navigate)
    void api.projectHudIsOpen?.().then(value => { if (listening && !updated) setOpen(value) }).catch(() => {})
    return () => { listening = false; off?.(); offNavigation?.() }
  }, [enabled])

  useEffect(() => {
    if (!open || !enabled) return
    let pending = false
    let active = true
    let last = ''
    const publish = () => {
      if (pending) return
      pending = true
      // rAF stops when the main window is minimized, while the HUD is still visible on the desktop.
      queueMicrotask(() => {
        pending = false
        if (!active) return
        const state = publication(projects)
        const json = JSON.stringify(state)
        if (json === last) return
        last = json
        window.electronAPI.publishProjectHud(state)
      })
    }
    const offTabs = useTerminalStore.subscribe((next, previous) => {
      if (next.terminals !== previous.terminals) publish()
    })
    const offAgents = useAgentMessagesStore.subscribe((next, previous) => {
      if (next.panes !== previous.panes || next.snapshot.agents !== previous.snapshot.agents) publish()
    })
    const theme = new MutationObserver(publish)
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-scheme', 'style'] })
    publish()
    return () => {
      active = false
      offTabs()
      offAgents()
      theme.disconnect()
    }
  }, [projects, open, enabled])

  return enabled && open
}
