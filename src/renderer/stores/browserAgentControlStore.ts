import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { useEffect, useReducer } from 'react'
import type { BrowserAgentControl, BrowserAgentGroup, BrowserReviewState } from '../types'

interface BrowserAgentTab {
  localFile: boolean
  control: BrowserAgentControl | null
  group?: BrowserAgentGroup
  opening?: boolean
}

export const useBrowserAgentTabs = create<ReadonlyMap<string, BrowserAgentTab>>(() => new Map())
const RECENT_WORK_MS = 2500

function sameControl(before: BrowserAgentControl | null | undefined, after: BrowserAgentControl | null) {
  return before === after || (after && before?.agentId === after.agentId && before.role === after.role &&
    before.busy === after.busy && before.paused === after.paused && before.lastActiveAt === after.lastActiveAt &&
    before.step === after.step && before.directInput === after.directInput && before.help?.id === after.help?.id)
}

function sameGroup(before: BrowserAgentGroup | undefined, after: BrowserAgentGroup | undefined) {
  return before === after || (before && after && before.activePageId === after.activePageId && before.pages.length === after.pages.length &&
    before.pages.every((page, index) => page.pageId === after.pages[index].pageId && sameControl(page.agentControl, after.pages[index].agentControl)))
}

/** The browser view receives main's state. The tab strip and menu display the same assignment. */
export function setBrowserAgentTab(tabId: string, state: BrowserReviewState | null) {
  const control = state?.agentControl ?? null
  const localFile = state?.localFile !== undefined
  useBrowserAgentTabs.setState(current => {
    const before = current.get(tabId)
    if (!state && !before) return current
    if (state && !before?.opening && before?.localFile === localFile && sameControl(before.control, control) &&
      sameGroup(before.group, state.group)) return current
    const next = new Map(current)
    if (state) next.set(tabId, { localFile, control, group: state.group })
    else next.delete(tabId)
    return next
  }, true)
}

function setOpening(tabId: string, control: BrowserAgentControl | null) {
  useBrowserAgentTabs.setState(current => {
    const before = current.get(tabId)
    if ((before && !before.opening) || (!before && !control)) return current
    const next = new Map(current)
    if (control) next.set(tabId, { localFile: false, control, opening: true })
    else next.delete(tabId)
    return next
  }, true)
}

export function useBrowserAgentOpeningUpdates() {
  useEffect(() => {
    const api = window.electronAPI
    const changed = new Set<string>()
    let loading = true
    let mounted = true
    const off = api.onBrowserAgentOpening(({ tabId, control }) => {
      if (loading) changed.add(tabId)
      setOpening(tabId, control)
    })
    void api.browserAgentOpenings().then(entries => {
      if (mounted) for (const { tabId, control } of entries) {
        if (!changed.has(tabId)) setOpening(tabId, control)
      }
    }).catch(() => {}).finally(() => { loading = false })
    return () => {
      mounted = false
      off()
      for (const [tabId, entry] of useBrowserAgentTabs.getState()) if (entry.opening) setOpening(tabId, null)
    }
  }, [])
}

/** Keep brief gaps between calls in the same stretch of work, with no main-process timer per tab. */
export function useRecentBrowserWork(control: BrowserAgentControl | null | undefined): boolean {
  const [, refresh] = useReducer((revision: number) => revision + 1, 0)
  const busy = control?.busy ?? false
  const paused = control?.paused ?? false
  const deadline = (control?.lastActiveAt ?? 0) + RECENT_WORK_MS
  useEffect(() => {
    const remaining = deadline - Date.now()
    if (busy || paused || remaining <= 0) return
    const timer = window.setTimeout(refresh, remaining)
    return () => window.clearTimeout(timer)
  }, [busy, paused, deadline])
  return !paused && (busy || deadline > Date.now())
}

interface BrowserWorkTarget {
  tabId: string
  pageId: string
  control: BrowserAgentControl
  opening: boolean
  active: boolean
}

export function useBrowserWorkTarget(agentId: string): BrowserWorkTarget | undefined {
  return useBrowserAgentTabs(useShallow(tabs => {
    let current: BrowserWorkTarget | undefined
    for (const [tabId, entry] of tabs) {
      const pages = entry.group?.pages ?? [{ pageId: tabId, agentControl: entry.control }]
      for (const { pageId, agentControl: control } of pages) {
        if (!control || control.agentId !== agentId) continue
        const active = !entry.group || entry.group.activePageId === pageId
        if (control.help) return { tabId, pageId, control, opening: !!entry.opening, active }
        if (control.paused) continue
        if (!current || (control.busy && !current.control.busy) ||
          (control.busy === current.control.busy && control.lastActiveAt > current.control.lastActiveAt)) {
          current = { tabId, pageId, control, opening: !!entry.opening, active }
        }
      }
    }
    return current
  }))
}

export function browserAgentControlText(control: BrowserAgentControl): string {
  const name = control.role || control.agentId
  if (control.paused) return `${name} 조작 일시 중지`
  return control.busy ? `${name} 조작 중` : `${name}에게 맡김`
}
