import type { AgentMessageKind, LocalAgentStatus } from './index'

export interface ProjectHudAgent {
  id: string
  kind: AgentMessageKind
  status: LocalAgentStatus | 'reply'
  label: string
  unreachable: boolean
}

export type ProjectHudRunKind = 'running' | 'starting' | 'failed' | 'unresponsive'

export interface ProjectHudTheme {
  scheme: 'light' | 'dark'
  tokens: Record<string, string>
}

/** Data published by the main window. Folder keys are used only by the main process. */
export interface ProjectHudPublication {
  projects: {
    key: string
    worktrees: string[]
    name: string
    agents: ProjectHudAgent[]
  }[]
  theme: ProjectHudTheme
}

export interface ProjectHudState {
  projects: {
    id: string
    name: string
    visible: boolean
    agents: ProjectHudAgent[]
    runs: Partial<Record<ProjectHudRunKind, number>>
  }[]
  theme: ProjectHudTheme
  pinned: boolean
  transparentBackground: boolean
  layout: { panelWidth: number; menuBeside: boolean; maxHeight: number }
}

export type ProjectHudAction =
  | { kind: 'agent'; projectId: string; agentId: string }
  | { kind: 'run'; projectId: string; status: ProjectHudRunKind }

export type ProjectHudNavigation =
  | { kind: 'agent'; agentId: string }
  | { kind: 'run'; folder: string; presetId: string }

export interface ProjectHudApi {
  state: () => Promise<ProjectHudState | null>
  onState: (callback: (state: ProjectHudState) => void) => () => void
  resize: (height: number, menuOpen: boolean) => void
  setVisible: (id: string, visible: boolean) => Promise<boolean>
  setPinned: (pinned: boolean) => Promise<boolean>
  setTransparentBackground: (value: boolean) => Promise<boolean>
  navigate: (action: ProjectHudAction) => Promise<boolean>
  close: () => void
}

declare global {
  interface Window { projectHud: ProjectHudApi }
}
