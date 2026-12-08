import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { RiFolderLine } from 'react-icons/ri'
import type { WorkspaceGitRepository } from '../../types'
import { folderName } from '../../lib/agentHistory'
import { gitLogKey, gitReads } from '../../lib/gitReadCache'
import { isInsidePath, pathKey, worktreeOf } from '../../lib/localWorkspaceTree'
import { useNestedRepositories } from '../../stores/nestedRepositoryStore'
import { SelectMenu } from '../ui/SelectMenu'
import { loadGitLog, type GitLogAnswer } from '../../lib/workspaceGitReads'
import { useCachedGitRead } from './useCachedGitRead'

const ALL_BRANCHES = 'all-branches'
type TargetChoice = { origin: string; folder: string; value: string }

/**
 * A folder's history: what was read last time shows at once (also during a refresh, so the tab below it
 * stays mounted and reads in parallel) while it is read again
 */
function useFolderData(folder: string | null, allBranches: boolean, revision: number) {
  const read = useCachedGitRead<GitLogAnswer | null>(folder === null ? null : gitLogKey(folder, allBranches),
    () => loadGitLog(folder as string, allBranches), revision)
  return {
    result: read.value === undefined ? null : { data: read.value },
    latest: read.value ?? undefined,
    refreshing: read.value !== undefined && !read.fresh
  }
}

export interface GitTarget {
  /** Changes on refresh (and after a commit): everything shown is read again */
  revision: number
  refresh: () => void
  /** null until anything is known (the last answer shows while reading again) */
  result: { data: GitLogAnswer | null } | null
  /** An earlier answer shows while a new read runs */
  refreshing: boolean
  repo: WorkspaceGitRepository | null
  displayPath: string
  displayBranch?: string
  filesFolder: string
  /** The repository picker for the header, when there is more than one to pick */
  picker?: ReactNode
  selectPath: (path: string) => void
  clearSelection: () => void
  /** The management lists whose repositories are also available in the picker */
  groupRoots: string[]
}

export function useGitTarget(folder: string | null, section: 'files' | 'changes' | 'git' | null): GitTarget {
  // Keep the list anchored to the same project as the terminal moves among its checkouts.
  const [anchoredFolder, setAnchoredFolder] = useState<string | null>(null)
  const [view, setView] = useState({ section, revision: 0 })
  if (view.section !== section) setView({ section, revision: view.revision + 1 })
  const { revision } = view
  const [selection, setSelection] = useState<TargetChoice | null>(null)
  const clearSelection = useCallback(() => setSelection(null), [])
  const groups = useNestedRepositories(state => state.groups)
  const anchor = anchoredFolder ?? folder ?? ''
  const terminal = useFolderData(section && folder ? anchor : null, false, revision)
  const answer = terminal.latest
  const current = answer?.success ? answer.repo : null
  const worktrees = current?.worktrees ?? []
  const base = worktrees[0]?.path ?? anchor
  const named = (path: string) => pathKey(path) !== pathKey(base) && isInsidePath(path, base)
    ? path.slice(base.length).replace(/^[\\/]+/, '').replace(/\\/g, '/') : folderName(path)
  const groupRoots = current ? worktrees.map(tree => pathKey(tree.path)) : [pathKey(anchor)]
  const nested = new Map<string, { path: string; branch?: string | null }>()
  const discovered = answer?.success ? (answer.repo ? answer.repo.nestedRepositories : answer.nestedRepositories) : undefined
  for (const path of discovered ?? []) nested.set(pathKey(path), { path })
  for (const root of groupRoots) {
    for (const repo of groups[root]?.repositories ?? []) {
      nested.set(pathKey(repo.path), { path: repo.path, branch: repo.error === undefined ? repo.branch : undefined })
    }
  }
  for (const root of groupRoots) nested.delete(root)
  const choices = [
    ...(worktrees.length ? worktrees.map(tree => ({ ...tree, label: named(tree.path), kind: '워크트리' }))
      : [{ path: anchor, branch: undefined, label: `작업 폴더 · ${folderName(anchor)}`, kind: '작업 폴더' }]),
    ...[...nested.values()].map(tree => ({ ...tree, label: named(tree.path), kind: '하위 저장소' }))
  ]
  const closest = worktreeOf(folder ?? undefined, choices.map(tree => tree.path))
  const inScope = Boolean(folder && (closest || pathKey(folder) === pathKey(anchor)))
  const defaultPath = inScope ? closest ?? current?.root ?? anchor : folder ?? ''
  const folderKey = pathKey(folder ?? '')
  // A choice belongs to the terminal's checkout. When the chosen path was that checkout itself,
  // following a new shell folder in the same checkout restores the file browser's default.
  const followsSelection = selection?.origin === pathKey(defaultPath) &&
    (pathKey(selection.value) !== selection.origin || selection.folder === folderKey)
  useEffect(() => {
    if (!section || !folder) return
    if (!anchoredFolder || !inScope) setAnchoredFolder(folder)
    if (selection && !followsSelection) setSelection(null)
  }, [section, folder, anchoredFolder, inScope, selection, followsSelection])

  const choice = followsSelection ? selection.value : null
  const offerAllBranches = section === 'git' && worktrees.length > 1 && worktrees.some(tree => pathKey(tree.path) === pathKey(defaultPath))
  const allBranches = offerAllBranches && choice === ALL_BRANCHES
  const chosen = inScope && choice && choice !== ALL_BRANCHES
    ? choices.find(tree => pathKey(tree.path) === pathKey(choice)) : undefined
  const displayPath = chosen?.path ?? defaultPath
  const filesFolder = chosen?.path ?? folder ?? ''
  const otherFolder = inScope && (section === 'changes' || section === 'git')
    && (allBranches || pathKey(displayPath) !== pathKey(current?.root ?? anchor)) ? displayPath : null
  const alternate = useFolderData(otherFolder, allBranches, revision)
  const result = inScope ? otherFolder ? alternate.result : terminal.result : null
  const refreshing = otherFolder ? alternate.refreshing : terminal.refreshing
  const data = result?.data
  const repo = data?.success ? data.repo : null
  const targetBranch = choices.find(tree => tree.path === displayPath)?.branch
  const displayBranch = repo ? repo.branch ?? (repo.head ? '분리된 HEAD' : undefined)
    : targetBranch === null ? '분리된 HEAD' : targetBranch ?? undefined
  const selectPath = (value: string) => setSelection(
    section === 'files' && pathKey(value) === folderKey ? null : { origin: pathKey(defaultPath), folder: folderKey, value }
  )
  const options = choices.map(tree => {
    const duplicate = choices.some(other => tree !== other && tree.label === other.label)
    return { value: tree.path, label: duplicate ? `${tree.label} · ${tree.kind}` : tree.label }
  })
  if (offerAllBranches) options.push({ value: ALL_BRANCHES, label: '전체 브랜치' })
  if (section === 'files' && folder && !options.some(option => pathKey(option.value) === folderKey)) {
    options.unshift({ value: folder, label: `현재 폴더 · ${folderName(folder)}` })
  }
  const shownPath = section === 'files' ? filesFolder : displayPath
  const shownValue = options.find(option => pathKey(option.value) === pathKey(shownPath))?.value ?? shownPath
  const picker = inScope && choices.length > 1 ? (
    <div className="workspace-git-picker" title={shownPath}>
      <SelectMenu size="compact" ariaLabel="작업 공간 저장소" icon={<RiFolderLine size={15} aria-hidden="true" />}
        value={allBranches ? ALL_BRANCHES : shownValue} onChange={selectPath} options={options} />
    </div>
  ) : undefined
  const refresh = () => {
    // New reads, not ones already running (they may have begun before a commit)
    gitReads.invalidate()
    setView(previous => ({ ...previous, revision: previous.revision + 1 }))
  }
  return { revision, refresh, result, refreshing, repo, displayPath, displayBranch, filesFolder, picker,
    selectPath, clearSelection, groupRoots }
}
