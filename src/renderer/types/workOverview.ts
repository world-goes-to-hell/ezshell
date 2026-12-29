import type { WindowTheme } from '../lib/windowTheme'
import type { AgentMessageKind, LocalAgentStatus } from './index'

export interface WorkOverviewAgent {
  id: string
  kind: AgentMessageKind
  status: LocalAgentStatus | 'reply'
  name: string
  label: string
  description: string
}

export interface WorkOverviewSection<Entry> {
  key: string
  name: string
  path?: string
  worktrees: { path: string; branch: string | null; entries: Entry[] }[]
}

export interface WorkOverviewState {
  sections: WorkOverviewSection<WorkOverviewAgent>[]
  theme: WindowTheme
}

export type WorkOverviewWindowState = WorkOverviewState & { id: number }

declare global {
  interface Window {
    workOverview: {
      state: () => Promise<WorkOverviewWindowState | null>
      onState: (callback: (state: WorkOverviewWindowState | null) => void) => () => void
      onPreview: (callback: (id: number, agentId: string, text: string) => void) => () => void
      painted: (id: number) => void
      dismiss: (id: number) => void
      jump: (id: number, agentId: string) => void
      preview: (id: number, agentId: string) => void
    }
  }
}
