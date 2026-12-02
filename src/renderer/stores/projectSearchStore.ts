import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { withSearch, withoutSearch } from '../lib/projectSearchHistory'

export type ProjectSearchMode = 'file' | 'content'
/** The tab an opening starts on: also 'disk' (이 PC, main window only), which keeps no history */
export type ProjectSearchOpenMode = ProjectSearchMode | 'disk'

/** 프로젝트 검색 (components/ProjectSearch): open in a mode, with text to start from */
interface ProjectSearchState {
  open: { mode: ProjectSearchOpenMode; query: string; regex: boolean; at: number } | null
  /** The text in the search box, kept after it closes: opening again shows the same search (2026-11-26 user request) */
  lastQuery: string
  lastRegex: boolean
  /** The searches whose result was opened, newest first (stored) */
  history: Record<ProjectSearchMode, string[]>
  regexHistory: Record<ProjectSearchMode, string[]>
  hideRecentAgentFiles: boolean
  setHideRecentAgentFiles: (hide: boolean) => void
  show: (mode: ProjectSearchOpenMode, query?: string) => void
  close: () => void
  keep: (query: string, regex?: boolean) => void
  record: (mode: ProjectSearchMode, text: string, regex?: boolean) => void
  forget: (mode: ProjectSearchMode, text: string, regex?: boolean) => void
}

const validList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string').reduceRight<string[]>((list, entry) => withSearch(list, entry), []) : []

const validHistory = (value?: Partial<Record<ProjectSearchMode, unknown>>) => ({ file: validList(value?.file), content: validList(value?.content) })

export const useProjectSearchStore = create<ProjectSearchState>()(
  persist(
    set => ({
      open: null,
      lastQuery: '',
      lastRegex: false,
      history: { file: [], content: [] },
      regexHistory: { file: [], content: [] },
      hideRecentAgentFiles: false,
      setHideRecentAgentFiles: hideRecentAgentFiles => set({ hideRecentAgentFiles }),
      show: (mode, query = '') => set(state => ({ open: { mode, query: query || state.lastQuery, regex: !query && state.lastRegex, at: Date.now() } })),
      close: () => set({ open: null }),
      keep: (query, regex = false) => set({ lastQuery: query, lastRegex: regex }),
      record: (mode, text, regex = false) => set(state => {
        const list = regex ? 'regexHistory' : 'history'
        return { [list]: { ...state[list], [mode]: withSearch(state[list][mode], text) } }
      }),
      forget: (mode, text, regex = false) => set(state => {
        const list = regex ? 'regexHistory' : 'history'
        return { [list]: { ...state[list], [mode]: withoutSearch(state[list][mode], text) } }
      })
    }),
    {
      name: 'ezshell.projectSearch',
      partialize: ({ history, regexHistory, hideRecentAgentFiles }) => ({
        history,
        ...(hideRecentAgentFiles ? { hideRecentAgentFiles } : {}),
        ...(regexHistory.file.length || regexHistory.content.length ? { regexHistory } : {})
      }),
      merge: (stored, current) => {
        const saved = stored as Partial<Pick<ProjectSearchState, 'history' | 'regexHistory' | 'hideRecentAgentFiles'>> | undefined
        return { ...current, history: validHistory(saved?.history), regexHistory: validHistory(saved?.regexHistory),
          hideRecentAgentFiles: saved?.hideRecentAgentFiles === true }
      }
    }
  )
)
