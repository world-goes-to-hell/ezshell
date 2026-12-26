// What this PC's sidebar shows as local work, as main takes it for linked PCs (src/pcLink/workTree.js).
// The folders stay on this PC: main sends names, colours, branches and opaque ids only.
import type { PcLinkWorkSnapshot } from './pcLink'
import { folderLabel, pathKey } from './localWorkspaceTree'
import { projectKeyOf } from './localProjectServers'

interface WorkNode {
  folder: string
  name: string
  worktrees: ReadonlyArray<{ path: string; branch: string | null; isMain?: boolean }>
  isFolder?: boolean
  note?: string
}

type NestedGroups = Readonly<Record<string, { repositories: ReadonlyArray<{ path: string; branch?: string | null }> } | undefined>>

export function workSnapshot(
  nodes: readonly WorkNode[],
  colorOf: (key: string) => { hue: number; css: string },
  nested: NestedGroups,
  hidden: ReadonlySet<string>
): PcLinkWorkSnapshot[] {
  return nodes.flatMap(node => {
    const { hue, css } = colorOf(projectKeyOf({ worktrees: node.worktrees.map(tree => ({ path: tree.path, isMain: tree.isMain === true })) }))
    const work = {
      name: node.name, hue, color: css, isRepo: !node.isFolder && !node.note, isNested: false,
      worktrees: node.worktrees.map(tree => ({ path: tree.path, branch: tree.branch }))
    }
    const repositories = node.worktrees.flatMap(tree => nested[pathKey(tree.path)]?.repositories ?? [])
      .filter(repo => !hidden.has(pathKey(repo.path)))
    return [work, ...repositories.map(repo => ({
      name: folderLabel(repo.path), ...pick(colorOf(pathKey(repo.path))), isRepo: true, isNested: true,
      worktrees: [{ path: repo.path, branch: repo.branch ?? null }]
    }))]
  })
}

const pick = ({ hue, css }: { hue: number; css: string }) => ({ hue, color: css })
