// The main window's side of the disk search window (src/ipc/diskSearchWindow.js)
import { useEffect, useState } from 'react'
import { documentTheme } from '../../lib/windowTheme'
import { useProjectSearchStore } from '../../stores/projectSearchStore'
import { useShortcutsStore } from '../../stores/shortcutsStore'
import { CopiedTextAgentDialog } from '../Toast/CopiedTextAgentDialog'

export function DiskSearchHost() {
  const [handoff, setHandoff] = useState<{ text: string; at: number } | null>(null)

  useEffect(() => {
    const offs = [
      window.electronAPI.onDiskSearchRequest?.(id => {
        const { lastQuery, lastRegex, hideRecentAgentFiles } = useProjectSearchStore.getState()
        window.electronAPI.publishDiskSearch?.(id, {
          // A regular expression is a project search: file names on the PC are not searched with one
          query: lastRegex ? '' : lastQuery,
          hideAgentFiles: hideRecentAgentFiles,
          keys: useShortcutsStore.getState().getEffectiveKeys('project-disk-search'),
          theme: documentTheme()
        })
      }),
      window.electronAPI.onDiskSearchClosed?.(({ query, hideAgentFiles }) => {
        const search = useProjectSearchStore.getState()
        if (!search.open) search.keep(query)
        search.setHideRecentAgentFiles(hideAgentFiles)
      }),
      window.electronAPI.onDiskSearchHandoff?.(text => setHandoff({ text, at: Date.now() }))
    ]
    return () => { for (const off of offs) off?.() }
  }, [])

  return handoff && <CopiedTextAgentDialog key={handoff.at} title="파일을 에이전트에게 전달" copiedText={handoff.text}
    onClose={() => setHandoff(null)} />
}
