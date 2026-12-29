import type { WindowTheme } from '../lib/windowTheme'

/** What the disk search window takes over from the main window, and gives back when it closes */
export interface DiskSearchKept {
  query: string
  hideAgentFiles: boolean
}

export interface DiskSearchState extends DiskSearchKept {
  /** The shortcut, for the tab's label */
  keys: string[]
  theme: WindowTheme
}

export type DiskSearchWindowState = DiskSearchState & { id: number }

declare global {
  interface Window {
    diskSearch: {
      state: () => Promise<DiskSearchWindowState | null>
      onState: (callback: (state: DiskSearchWindowState | null) => void) => () => void
      painted: (id: number) => void
      keep: (id: number, kept: DiskSearchKept) => void
      dismiss: (id: number) => void
      handoff: (id: number, text: string) => void
    }
  }
}
