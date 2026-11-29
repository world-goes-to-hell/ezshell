// Where each local shell sits in the window's tabs, for the quick work picker's layout view (2026-11-29 user
// request: choose the agent by its place in the split terminal). Main asks when the picker opens; only the
// window knows the panes. Shell ids, tab titles and pane rectangles (fractions of the tab), nothing else.

import type { TerminalInfo } from '../stores/terminalStore'
import { MAIN_PANE, layoutOf, type PaneId } from './splitTree'

export interface PaneMapTab {
  title: string
  panes: { shellId: string; x: number; y: number; w: number; h: number }[]
}

const round = (value: number) => Math.round(value * 10000) / 10000

export function localPaneMap(
  terminals: ReadonlyMap<string, TerminalInfo>,
  paneShellOf: (tabId: string, pane: PaneId) => string | undefined
): PaneMapTab[] {
  const tabs: PaneMapTab[] = []
  for (const [tabId, info] of terminals) {
    const local = info.local
    if (!local) continue
    const mainShellId = local.shellId ?? tabId
    const tree = info.splitTree?.kind === 'split' ? info.splitTree : undefined
    const leaves = tree ? layoutOf(tree).panes : [{ pane: MAIN_PANE, rect: { x: 0, y: 0, w: 1, h: 1 } }]
    const panes = leaves.flatMap(({ pane, rect }) => {
      const shellId = pane === MAIN_PANE ? mainShellId : paneShellOf(tabId, pane)
      return shellId ? [{ shellId, x: round(rect.x), y: round(rect.y), w: round(rect.w), h: round(rect.h) }] : []
    })
    if (panes.length) tabs.push({ title: info.title ?? '', panes })
  }
  return tabs
}
