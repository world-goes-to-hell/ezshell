import { useEffect, useMemo } from 'react'
import { useLocalProjects } from './useLocalProjects'
import { useProjectColors } from './useProjectColors'
import { buildProjectNodes } from '../components/Sidebar/LocalProjectsTree'
import { useNestedRepositories } from '../stores/nestedRepositoryStore'
import { assignProjectColors } from '../lib/localProjectColors'
import { projectKeyOf } from '../lib/localProjectServers'
import { readHiddenNestedRepositories } from '../lib/localProjectList'
import { pathKey } from '../lib/localWorkspaceTree'
import { workSnapshot } from '../lib/pcLinkWorks'

/** While a PC is linked, main is told the work tree this sidebar shows (with the same card colours) */
export function usePublishWorkTree(isLinked: boolean) {
  const { projects } = useLocalProjects(isLinked)
  const colorSettings = useProjectColors()
  const nestedGroups = useNestedRepositories(state => state.groups)
  const snapshot = useMemo(() => {
    if (!isLinked) return null
    const nodes = buildProjectNodes(projects)
    const projectKeys = nodes.map(projectKeyOf)
    const nestedKeys = nodes.flatMap(node => node.worktrees.flatMap(tree =>
      (nestedGroups[pathKey(tree.path)]?.repositories ?? []).map(repo => pathKey(repo.path))))
    const colors = assignProjectColors(projectKeys, colorSettings)
    // Nested cards are given their colours after the works', as the tree does
    const all = { ...assignProjectColors([...projectKeys, ...nestedKeys], colorSettings), ...colors }
    return JSON.stringify(workSnapshot(nodes, key => all[key], nestedGroups, readHiddenNestedRepositories()))
  }, [isLinked, projects, colorSettings, nestedGroups])

  // As text: a re-read that changed nothing sends nothing
  useEffect(() => {
    if (snapshot === null) return
    void window.electronAPI.pcLinkSetWorks?.(JSON.parse(snapshot))?.catch(() => {})
  }, [snapshot])
}
