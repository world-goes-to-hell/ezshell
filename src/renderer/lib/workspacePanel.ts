// The work panel ("작업 공간"): docked at the right of the main area, beside the terminals (not over
// them), so it stays in view while typing. Remembered: open or not and its width.

export const WORKSPACE_PANEL_KEY = 'workspacePanel'
export const WORKSPACE_MIN_WIDTH = 280
export const WORKSPACE_MAX_WIDTH = 720
export const WORKSPACE_DEFAULT_WIDTH = 380
export const SIDEBAR_WIDTH = 280
export const SIDEBAR_RAIL_WIDTH = 46
export const TERMINAL_MIN_DOCKED_WIDTH = 420

export const workspaceNeedsSidebarRail = (windowWidth: number): boolean =>
  windowWidth < SIDEBAR_WIDTH + WORKSPACE_MIN_WIDTH + TERMINAL_MIN_DOCKED_WIDTH

export type WorkspaceSection = 'history' | 'files' | 'changes' | 'git' | 'run' | 'rocketchat'

export interface WorkspacePanelPrefs {
  isOpen: boolean
  width: number
}

export const DEFAULT_WORKSPACE_PREFS: WorkspacePanelPrefs = { isOpen: false, width: WORKSPACE_DEFAULT_WIDTH }

/** Keeps the terminals usable: at most half the window, within the panel's own limits */
export function clampWorkspaceWidth(width: number, windowWidth: number, sidebarWidth?: number): number {
  const space = sidebarWidth === undefined ? windowWidth : windowWidth - sidebarWidth - TERMINAL_MIN_DOCKED_WIDTH
  const max = Math.max(WORKSPACE_MIN_WIDTH, Math.min(WORKSPACE_MAX_WIDTH, Math.floor(windowWidth / 2), Math.floor(space)))
  if (!Number.isFinite(width)) return Math.min(WORKSPACE_DEFAULT_WIDTH, max)
  return Math.round(Math.min(max, Math.max(WORKSPACE_MIN_WIDTH, width)))
}

export function parseWorkspacePrefs(raw: string | null): WorkspacePanelPrefs {
  try {
    const data: unknown = JSON.parse(raw ?? 'null')
    if (!data || typeof data !== 'object') return DEFAULT_WORKSPACE_PREFS
    const { isOpen, width } = data as Record<string, unknown>
    return {
      isOpen: isOpen === true,
      width: typeof width === 'number' && Number.isFinite(width)
        ? Math.min(WORKSPACE_MAX_WIDTH, Math.max(WORKSPACE_MIN_WIDTH, Math.round(width)))
        : WORKSPACE_DEFAULT_WIDTH
    }
  } catch {
    return DEFAULT_WORKSPACE_PREFS
  }
}
