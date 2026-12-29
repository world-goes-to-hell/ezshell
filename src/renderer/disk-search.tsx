// "이 PC" search over the program in front (src/ipc/diskSearchWindow.js): the main window's search panel alone,
// with its 이 PC and 최근 tabs
import { useEffect, useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ProjectSearch } from './components/ProjectSearch/ProjectSearch'
import { ToastContainer } from './components/Toast/ToastContainer'
import { applyDocumentTheme } from './lib/windowTheme'
import { matchesBinding } from './lib/shortcutMatch'
import { useProjectSearchStore } from './stores/projectSearchStore'
import { useShortcutsStore } from './stores/shortcutsStore'
import type { DiskSearchWindowState } from './types/diskSearch'
import './styles/globals.css'

const api = window.diskSearch

function DiskSearch({ id, theme, keys }: DiskSearchWindowState) {
  useLayoutEffect(() => applyDocumentTheme(theme), [theme])
  useLayoutEffect(() => { api.painted(id) }, [id])

  useEffect(() => {
    const off = useProjectSearchStore.subscribe((state, before) => {
      if (state.lastQuery !== before.lastQuery || state.hideRecentAgentFiles !== before.hideRecentAgentFiles) {
        api.keep(id, { query: state.lastQuery, hideAgentFiles: state.hideRecentAgentFiles })
      }
      if (before.open && !state.open) api.dismiss(id)
    })
    // The shortcut again: the text is selected for a new search, as in the main window
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || !matchesBinding(event, keys)) return
      event.preventDefault()
      event.stopPropagation()
      useProjectSearchStore.getState().show('disk')
    }
    window.addEventListener('keydown', onKey, true)
    return () => { off(); window.removeEventListener('keydown', onKey, true) }
  }, [id, keys])

  return <>
    <ProjectSearch onHandoff={text => api.handoff(id, text)} />
    <ToastContainer />
  </>
}

function App() {
  const [state, setState] = useState<DiskSearchWindowState | null>(null)
  useEffect(() => {
    let received = false
    const show = (next: DiskSearchWindowState | null) => {
      useProjectSearchStore.setState({ open: null })
      if (next) {
        useShortcutsStore.setState({ customBindings: { 'project-disk-search': next.keys } })
        useProjectSearchStore.setState({ lastQuery: next.query, lastRegex: false, hideRecentAgentFiles: next.hideAgentFiles })
        useProjectSearchStore.getState().show('disk')
      }
      setState(next)
    }
    const off = api.onState(next => { received = true; show(next) })
    void api.state().then(next => { if (!received && next) show(next) }).catch(() => {})
    return () => { received = true; off() }
  }, [])
  return state && <DiskSearch key={state.id} {...state} />
}

document.documentElement.classList.add('disk-search-window')
createRoot(document.getElementById('root')!).render(<App />)
