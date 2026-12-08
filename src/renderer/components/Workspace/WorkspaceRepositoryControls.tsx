import { useState } from 'react'
import { folderName } from '../../lib/agentHistory'
import { pathKey } from '../../lib/localWorkspaceTree'
import { useNestedRepositories } from '../../stores/nestedRepositoryStore'
import { NestedRepositoryList } from '../Sidebar/NestedRepositories'
import { RunPresetDialog } from '../Sidebar/RunPresetDialog'

export function WorkspaceRepositoryControls({ root, onSelectRepository }: { root: string; onSelectRepository?: (path: string) => void }) {
  const group = useNestedRepositories(state => state.groups[pathKey(root)])
  const [preset, setPreset] = useState<{ root: string; project: string; relative: string } | null>(null)
  return <>
    {group && <NestedRepositoryList key={group.root} root={group.root}
      onSelectRepository={onSelectRepository}
      onAddPreset={relative => setPreset({ root: group.root, project: group.project, relative })} />}
    {preset && <RunPresetDialog folder={preset.root} projectName={folderName(preset.project)} roots={[preset.root]}
      preset={null} seed={{ relative: preset.relative }} onClose={() => setPreset(null)} />}
  </>
}
