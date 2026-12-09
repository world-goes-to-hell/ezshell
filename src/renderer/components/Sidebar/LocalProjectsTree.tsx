import { Fragment, useMemo, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent, type ReactNode } from 'react'
import { RiAddLine, RiArrowDownSLine, RiArrowRightSLine, RiCloseLine, RiComputerLine, RiDeleteBinLine, RiEyeLine, RiEyeOffLine, RiFolder3Line, RiFolderOpenLine, RiGitBranchLine, RiGitRepositoryLine, RiPaletteLine, RiPlayLine, RiTerminalBoxLine } from 'react-icons/ri'
import { SiGit, SiNodedotjs, SiSpringboot, SiVuedotjs } from 'react-icons/si'
import type { IconType } from 'react-icons'
import type { LocalProjectState } from '../../hooks/useLocalProjects'
import type { LocalDevelopmentTask, NestedRepositoryStatus } from '../../types'
import { folderLabel, pathKey } from '../../lib/localWorkspaceTree'
import { readHiddenNestedRepositories, writeHiddenNestedRepositories } from '../../lib/localProjectList'
import { projectKeyOf } from '../../lib/localProjectServers'
import { developmentTaskLabel, developmentTaskMenu } from '../../lib/developmentTaskMenu'
import { presetOfTask, presetSeedOfTask } from '../../lib/runPresets'
import { useDevelopmentRuns } from '../../lib/developmentRun'
import { runPresetAction, worktreeRuns } from '../../stores/runPresetStore'
import { confirmDialog } from '../../stores/confirmStore'
import { toast } from '../../stores/toastStore'
import { menuSections, TerminalContextMenu, type TerminalMenuAction, type TerminalMenuEntry, type TerminalMenuItem } from '../Terminal/TerminalContextMenu'
import { RunPresetAddButton, RunPresetsSection, requestAddRunPreset } from './RunPresetsSection'
import { NestedRepositorySummary } from './NestedRepositories'
import { LocalSectionHeader } from './LocalSectionHeader'
import { useNestedRepositories, useNestedRepositoryProjects } from '../../stores/nestedRepositoryStore'
import { assignProjectColors, projectColor } from '../../lib/localProjectColors'
import { useProjectColors } from '../../hooks/useProjectColors'
import { ProjectColorDialog } from './ProjectColorDialog'
import { RepositoryBranchDialog } from './RepositoryBranchDialog'

const TASK_ICONS: Record<string, IconType> = { 'Spring Boot': SiSpringboot, Vue: SiVuedotjs, Node: SiNodedotjs }
const taskIcon = (task: LocalDevelopmentTask) => TASK_ICONS[task.name] ?? RiPlayLine

export interface WorktreeNode {
  path: string
  branch: string | null
  /** The repository's main checkout */
  isMain: boolean
}

export interface ProjectNode {
  folder: string
  /** Every registered folder this node stands for (other folders of the same repository add none of their own) */
  folders: string[]
  name: string
  worktrees: WorktreeNode[]
  isFolder?: boolean
  /** Shown under the name when Git could not be read */
  note?: string
}

/**
 * Projects with their worktrees, one entry per repository: a second registered folder of a repository
 * already shown adds nothing. A folder that is not a Git checkout is its own single "worktree".
 */
export function buildProjectNodes(projects: readonly LocalProjectState[]): ProjectNode[] {
  const byRoot = new Map<string, ProjectNode>()
  const nodes: ProjectNode[] = []
  for (const { folder, info, error } of projects) {
    const repo = info?.repo
    if (repo) {
      // The main checkout (git lists it first): a registered linked worktree's own top level is not the
      // repository's, so keying by `repo.root` showed one repository twice, with that worktree as "기본"
      const mainPath = repo.worktrees[0]?.path ?? repo.root
      const root = pathKey(mainPath)
      const shown = byRoot.get(root)
      if (shown) {
        shown.folders.push(folder)
        continue
      }
      const node: ProjectNode = {
        folder,
        folders: [folder],
        name: folderLabel(mainPath),
        worktrees: repo.worktrees.map(tree => ({ path: tree.path, branch: tree.branch, isMain: pathKey(tree.path) === root }))
      }
      byRoot.set(root, node)
      nodes.push(node)
      continue
    }
    nodes.push({
      folder,
      folders: [folder],
      name: folderLabel(folder),
      worktrees: [{ path: folder, branch: null, isMain: true }],
      isFolder: !!info,
      note: error ?? (info ? undefined : '읽는 중…')
    })
  }
  return nodes
}

interface LocalProjectsTreeProps {
  nodes: ProjectNode[]
  folded: ReadonlySet<string>
  onToggleFold: (key: string) => void
  /** The tabs of a worktree: its local terminals, and the browser / SSH / DB tabs of its work (strip order) */
  tabsOf: (path: string) => WorktreeTab[]
  currentTabId: string | null
  currentProjectFolder?: string
  renderTab: (tabId: string) => ReactNode
  renderTabActions: (tabId: string, name: string, showCloseButton?: boolean) => ReactNode
  onCloseTab: (tabId: string, name: string) => void
  /** The line under a local tab's row: its agents and, for a split tab, the session count */
  renderTabStrip: (tabId: string, name: string) => ReactNode
  onOpenWorktree: (project: ProjectNode, worktree: WorktreeNode) => void
  /** A new local terminal in the worktree, even when one is open there (the row's click goes to that one) */
  onOpenTerminal?: (project: ProjectNode, worktree: WorktreeNode) => void
  onStartDevelopmentTask?: (folder: string, task: LocalDevelopmentTask) => void
  /** The saved SSH sessions linked to the project, drawn above its worktrees */
  renderServers?: (project: ProjectNode) => ReactNode
  /** A sidebar session or a tab dropped on the project (the drag's text/plain) */
  onDropOnProject?: (project: ProjectNode, text: string) => void
  /** Takes the project off the list (its folders, terminals and linked servers stay) */
  onRemoveProject?: (project: ProjectNode) => void
}

export interface WorktreeTab {
  id: string
  name: string
  kind: 'local' | 'browser' | 'ssh' | 'db'
  connected: boolean
  working: boolean
}

export const projectFoldKey = (folder: string) => `p:${pathKey(folder)}`
export const worktreeFoldKey = (path: string) => `w:${pathKey(path)}`
/** A nested repository card starts folded: its key in the folded set marks it open */
export const nestedFoldKey = (path: string) => `n:${pathKey(path)}`

/**
 * The Git mark on a work's line (2026-11-30 user request): a Git repository's branch, or, for a folder that
 * is not one, a red mark with its nested repositories' count. Their branches were read as the folder's own.
 */
function GitMark({ branch = null, nested }: { branch?: string | null; nested?: number }) {
  if (nested !== undefined) {
    return (
      <span className="local-project-branch local-project-git is-not-repo" title={`Git 저장소가 아님 · 하위 Git 저장소 ${nested}개`}>
        <SiGit size={11} aria-hidden="true" />
        <span className="local-worktree-branch-name">하위 {nested}개</span>
      </span>
    )
  }
  return (
    <span className="local-project-branch local-project-git" title={branch ? `Git 저장소 · ${branch} 브랜치` : 'Git 저장소'}>
      <SiGit size={11} aria-hidden="true" />
      {branch && <span className="local-worktree-branch-name">{branch}</span>}
    </span>
  )
}

function BranchButton({ name, branch, projectHeading, onClick }: {
  name: string
  branch: string | null
  projectHeading?: boolean
  onClick: () => void
}) {
  const Icon = projectHeading ? SiGit : RiGitBranchLine
  const label = branch ?? '분리된 HEAD'
  return (
    <button type="button" className={`local-branch-switch ${projectHeading ? 'local-project-branch local-project-git' : 'local-worktree-branch'}`}
      aria-label={`${name} 브랜치 변경`} title={`${label} · 브랜치 변경`} onClick={event => {
        event.stopPropagation()
        onClick()
      }}>
      <Icon size={11} aria-hidden="true" />
      <span className="local-worktree-branch-name">{label}</span>
    </button>
  )
}

/** A nested repository as a work of its own: its terminal opens in its folder under its own name */
const nestedWorkOf = (repo: NestedRepositoryStatus): ProjectNode => ({
  folder: repo.path,
  folders: [repo.path],
  name: folderLabel(repo.path),
  worktrees: [{ path: repo.path, branch: repo.error === undefined ? repo.branch : null, isMain: true }]
})


type TaskMenu = {
  position: { x: number; y: number }
  worktree: WorktreeNode
  tabToClose?: WorktreeTab
  result?: Awaited<ReturnType<Window['electronAPI']['localProjectDevelopmentTasks']>>
}

type BranchTarget = { project: string; root: string; folder: string }

type FolderMenu = {
  position: { x: number; y: number }
  folder: string
  name: string
  nested?: BranchTarget
}

/** Registered folders → worktrees → the local terminals open in each (with their agents) */
// Past agent sessions are not listed here: the agent history of the right panel shows them (user's choice)
export function LocalProjectsTree({
  nodes, folded, onToggleFold, tabsOf, currentTabId, currentProjectFolder, renderTab, renderTabActions, onCloseTab, renderTabStrip,
  onOpenWorktree, onOpenTerminal, onStartDevelopmentTask, renderServers, onDropOnProject, onRemoveProject
}: LocalProjectsTreeProps) {
  useNestedRepositoryProjects(nodes.filter(node => !node.note))
  const nestedSummaries = useNestedRepositories(state => state.summaries)
  const nestedGroups = useNestedRepositories(state => state.groups)
  const [hiddenRepositories, setHiddenRepositories] = useState(readHiddenNestedRepositories)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [taskMenu, setTaskMenu] = useState<TaskMenu | null>(null)
  const [branchTarget, setBranchTarget] = useState<BranchTarget | null>(null)
  const canSwitchBranch = typeof window.electronAPI.localNestedRepositoryBranches === 'function' &&
    typeof window.electronAPI.localNestedRepositorySwitchBranch === 'function'
  // The project row's menu works before its Git and nested repository information is loaded.
  const [folderMenu, setFolderMenu] = useState<FolderMenu | null>(null)
  // Card colours: picked per project, the rest shared out by count and order (lib/localProjectColors.ts)
  const colorSettings = useProjectColors()
  const projectKeys = useMemo(() => nodes.map(projectKeyOf), [nodes])
  const projectColors = useMemo(() => assignProjectColors(projectKeys, colorSettings), [projectKeys, colorSettings])
  // Nested repository cards get colours of their own, shared out after the works' so those stay as they were
  // (2026-11-30 user report: every nested card of a work showed that work's hue, all red)
  const nestedKeys = useMemo(() => nodes.flatMap(node => node.worktrees.flatMap(tree =>
    (nestedGroups[pathKey(tree.path)]?.repositories ?? []).map(repo => pathKey(repo.path)))), [nodes, nestedGroups])
  const nestedColors = useMemo(() => nestedKeys.length
    ? assignProjectColors([...projectKeys, ...nestedKeys], colorSettings) : {}, [projectKeys, nestedKeys, colorSettings])
  const treeRef = useRef<HTMLUListElement>(null)
  const [colorTarget, setColorTarget] = useState<ProjectNode | null>(null)
  const canOpenFolder = typeof window.electronAPI.localProjectOpenFolder === 'function'
  const openInExplorer = async (folder: string) => {
    const result = await window.electronAPI.localProjectOpenFolder?.(folder).catch(() => null)
    if (!result?.success) toast.error('파일 탐색기로 열지 못했습니다', result && !result.success ? result.error : undefined)
  }
  const openFolderMenu = (event: MouseEvent<HTMLElement>, folder: string, name: string, nested?: FolderMenu['nested']) => {
    event.preventDefault()
    event.stopPropagation()
    const rect = event.clientX === 0 && event.clientY === 0 ? event.currentTarget.getBoundingClientRect() : null
    setFolderMenu({ position: { x: rect?.left ?? event.clientX, y: rect?.bottom ?? event.clientY }, folder, name, nested })
  }
  const folderItem = (folder: string): TerminalMenuItem[] => canOpenFolder
    ? [{ label: '파일 탐색기로 열기', icon: RiFolderOpenLine, onSelect: () => void openInExplorer(folder) }] : []
  const branchItem = (target?: BranchTarget): TerminalMenuItem[] =>
    canSwitchBranch && target
      ? [{ label: '브랜치 변경…', icon: RiGitBranchLine, onSelect: () => setBranchTarget(target) }]
      : []
  const worktreeBranchTarget = (project: ProjectNode, worktree?: WorktreeNode): BranchTarget | undefined =>
    !project.isFolder && !project.note && worktree ? { project: project.folder, root: worktree.path, folder: '.' } : undefined
  const toggleRepositoryVisibility = (key: string) => {
    const next = new Set(hiddenRepositories)
    if (!next.delete(key)) next.add(key)
    if (writeHiddenNestedRepositories(next)) setHiddenRepositories(next)
    else toast.error('저장소 표시 설정을 저장하지 못했습니다')
  }
  const projectItems = ({ folder, nested }: FolderMenu): TerminalMenuAction[] => {
    if (nested) {
      const key = pathKey(folder)
      const repo = nestedGroups[pathKey(nested.root)]?.repositories.find(item => item.folder === nested.folder)
      if (!repo) return folderItem(folder)
      const work = nestedWorkOf(repo)
      const hidden = hiddenRepositories.has(key)
      return menuSections<TerminalMenuItem>(
        [{ label: '터미널 실행', icon: RiTerminalBoxLine, onSelect: () => (onOpenTerminal ?? onOpenWorktree)(work, work.worktrees[0]) }],
        branchItem(nested),
        folderItem(folder),
        [{ label: '색상…', icon: RiPaletteLine, onSelect: () => setColorTarget(work) }],
        [{ label: hidden ? '보이기' : '숨기기', icon: hidden ? RiEyeLine : RiEyeOffLine, onSelect: () => toggleRepositoryVisibility(key) }]
      )
    }
    const project = nodes.find(node => node.folder === folder)
    if (!project) return folderItem(folder)
    // The project heading represents the registered folder, which may be a linked checkout or subfolder.
    const folderKey = pathKey(folder)
    const registered = project.worktrees.find(tree => pathKey(tree.path) === folderKey)
    const target = registered ?? { path: folder, branch: null, isMain: false }
    const add: TerminalMenuItem[] = project.isFolder && nestedSummaries[folderKey]?.count
      ? [{ label: '실행 구성 추가…', icon: RiAddLine, onSelect: () => requestAddRunPreset(folder) }] : []
    const remove: TerminalMenuItem[] = onRemoveProject
      ? [{ label: '목록에서 빼기', icon: RiDeleteBinLine, onSelect: () => { window.setTimeout(() => onRemoveProject(project), 0) } }] : []
    return menuSections<TerminalMenuItem>(
      [{ label: '터미널 실행', icon: RiTerminalBoxLine, onSelect: () => (onOpenTerminal ?? onOpenWorktree)(project, target) }],
      branchItem(worktreeBranchTarget(project, registered ?? project.worktrees.find(tree => tree.isMain))),
      folderItem(folder),
      [...add, { label: '색상…', icon: RiPaletteLine, onSelect: () => setColorTarget(project) }],
      remove
    )
  }
  const openTasks = async (event: MouseEvent<HTMLElement>, worktree: WorktreeNode, tabToClose?: WorktreeTab) => {
    event.preventDefault()
    event.stopPropagation()
    const rect = event.clientX === 0 && event.clientY === 0 ? event.currentTarget.getBoundingClientRect() : null
    const opened = { position: { x: rect?.left ?? event.clientX, y: rect?.bottom ?? event.clientY }, worktree, tabToClose }
    setTaskMenu(opened)
    if (!onStartDevelopmentTask) return
    try {
      const result = await window.electronAPI.localProjectDevelopmentTasks(worktree.path)
      setTaskMenu(current => current === opened ? { ...opened, result } : current)
    } catch {
      setTaskMenu(current => current === opened ? { ...opened, result: { success: false, error: '기동 명령을 읽지 못했습니다.' } } : current)
    }
  }
  /** Whether a shell of this worktree runs (or ran) this found command, started from the menu before presets */
  const startedDirectly = async (worktree: WorktreeNode, task: LocalDevelopmentTask) => {
    if (!Object.values(useDevelopmentRuns.getState().runs).some(run => run.taskId === task.id)) return false
    const shells = await window.electronAPI.localShellList?.().catch(() => undefined) ?? []
    const folder = pathKey(task.relative === '.' ? worktree.path : `${worktree.path}/${task.relative}`)
    return shells.some(shell => shell.development?.taskId === task.id && !!shell.cwd && pathKey(shell.cwd) === folder)
  }
  const runTask = async (worktree: WorktreeNode, task: LocalDevelopmentTask) => {
    // A found command is set up before it runs (2026-11-26 user request): the run preset dialog opens with its
    // folder and way chosen, and starts it once added; one already saved for it just starts. A folder left out of
    // the sparse checkout has no files for a preset yet, so it keeps the direct start that brings them in.
    // A server this command already started the old way keeps going through it, which goes back to its tab.
    if (!task.includeSource && typeof window.electronAPI.runPresetsList === 'function' && !await startedDirectly(worktree, task)) {
      const saved = presetOfTask(worktreeRuns(worktree.path)?.presets ?? [], task)
      if (saved) void runPresetAction(worktree.path, 'start', saved.id)
      else requestAddRunPreset(worktree.path, presetSeedOfTask(task))
      return
    }
    if (task.includeSource || task.installCommand) {
      const actions = [task.includeSource ? `이 워크트리의 sparse checkout에 ${task.relative}/ 폴더를 포함합니다.` : '',
        task.installCommand ? `의존성 설치 명령 ${task.installCommand}` : '', `기동 명령 ${task.command}`].filter(Boolean)
      const confirmed = await confirmDialog({ title: `${task.name} 기동`, message: [worktree.path, ...actions].join('\n'), confirmLabel: '기동' })
      if (!confirmed) return
    }
    onStartDevelopmentTask?.(worktree.path, task)
  }
  const taskItems = (menu: TaskMenu): TerminalMenuEntry[] => {
    const { result, worktree, tabToClose } = menu
    const tasks = result?.success ? result.tasks : []
    // The card keeps no place for a project without presets: adding one is also offered here
    const add: TerminalMenuItem[] = typeof window.electronAPI.runPresetsList === 'function'
      ? [{ label: '실행 구성 추가…', icon: RiAddLine, onSelect: () => requestAddRunPreset(worktree.path) }] : []
    // The items that are there from the start come first: the start commands arrive a moment later, and
    // above them they pushed the other items down under the pointer (2026-11-26 user report)
    // 터미널 실행 (user request, 2026-11-26): a new shell in this worktree's folder
    const project = nodes.find(node => node.worktrees.some(tree => tree.path === worktree.path))
    const terminal: TerminalMenuItem[] = onOpenTerminal && project
      ? [{ label: '터미널 실행', icon: RiTerminalBoxLine, onSelect: () => onOpenTerminal(project, worktree) }] : []
    const preferred = worktree.branch?.split('/').pop() || folderLabel(worktree.path)
    const found = developmentTaskMenu(tasks, preferred)
    const direct: TerminalMenuItem[] = !onStartDevelopmentTask ? [] : tasks.length ? found.direct.map(task => ({
      label: developmentTaskLabel(task), icon: taskIcon(task), onSelect: () => void runTask(worktree, task)
    })) : [{ icon: RiPlayLine, disabled: true, onSelect: () => {},
      label: !result ? '기동 명령 찾는 중…' : result.success ? '찾은 기동 명령이 없습니다' : result.error }]
    const close: TerminalMenuItem[] = tabToClose
      ? [{ label: '탭과 세션 모두 닫기', icon: RiCloseLine, onSelect: () => { window.setTimeout(() => onCloseTab(tabToClose.id, tabToClose.name), 0) } }] : []
    // Many start commands go into one submenu per kind, so the menu stays on screen.
    return menuSections<TerminalMenuEntry>(terminal, branchItem(project && worktreeBranchTarget(project, worktree)), folderItem(worktree.path), add, close, [
      ...direct,
      ...found.groups.map(group => ({
        label: `${group.kind} 기동 · ${group.tasks.length}개`,
        icon: TASK_ICONS[group.kind] ?? RiPlayLine,
        items: group.tasks.map(task => ({
          label: developmentTaskLabel(task, true), icon: taskIcon(task), onSelect: () => void runTask(worktree, task)
        }))
      }))
    ])
  }
  // Sessions and tabs are dragged as text/plain (`session:<id>` / the tab id)
  const dropProps = (project: ProjectNode, key: string) => onDropOnProject ? {
    onDragOver: (event: DragEvent<HTMLLIElement>) => {
      if (!event.dataTransfer.types.includes('text/plain')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      if (dropTarget !== key) setDropTarget(key)
    },
    onDragLeave: (event: DragEvent<HTMLLIElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null)
    },
    onDrop: (event: DragEvent<HTMLLIElement>) => {
      event.preventDefault()
      event.stopPropagation()
      setDropTarget(null)
      onDropOnProject(project, event.dataTransfer.getData('text/plain'))
    }
  } : {}
  const nestedRepositoryCard = (repo: NestedRepositoryStatus, { project, root }: { project: string; root: string }) => {
    const target: BranchTarget = { project, root, folder: repo.folder }
    const tabs = tabsOf(repo.path)
    // No "로컬 터미널" row (2026-12-01 user request: a new terminal is on the card's right-click menu). Only a
    // card with open terminals folds; it starts open so they stay in sight, the key records the user's folding
    const key = `${nestedFoldKey(repo.path)}:closed`
    const foldable = tabs.length > 0
    const open = foldable && !folded.has(key)
    const nestedColor = nestedColors[pathKey(repo.path)]
    const NestedChevron = open ? RiArrowDownSLine : RiArrowRightSLine
    const working = !open && tabs.some(tab => tab.working)
    return (
      <li key={repo.path} className="local-project is-nested-work" data-nested-folder={repo.folder} data-nested-path={repo.path}
        data-current={tabs.some(tab => tab.id === currentTabId) || undefined}
        style={nestedColor && { '--local-project-hue': nestedColor.hue, '--local-project-color': nestedColor.css } as CSSProperties}>
        <div className="local-project-head" onContextMenu={event => openFolderMenu(event, repo.path, repo.folder, target)}>
          <div className="local-project-heading" onClick={foldable ? () => onToggleFold(key) : undefined}>
            <button type="button" className="local-project-row" aria-expanded={foldable ? open : undefined}
              title={foldable ? repo.path : `${repo.path}\n우클릭: 저장소 메뉴`}
              data-agent-work={working ? 'working' : undefined} aria-description={working ? '작업 중인 에이전트 있음' : undefined}>
              <RiFolder3Line size={14} className="local-project-icon" aria-hidden="true" />
              <span className="local-project-name">{repo.folder}</span>
            </button>
            <span className="local-project-extras">
              {repo.error !== undefined
                ? <span className="local-project-note" title={repo.error}>확인 필요</span>
                : <>
                  {canSwitchBranch
                    ? <BranchButton name={repo.folder} branch={repo.branch} projectHeading onClick={() => setBranchTarget(target)} />
                    : <GitMark branch={repo.branch} />}
                  {repo.behind > 0 && <span className="nested-repository-behind" title={`받을 커밋 ${repo.behind}개`}>↓{repo.behind}</span>}
                </>}
            </span>
            {foldable && <NestedChevron size={14} className="local-project-chevron" aria-hidden="true" />}
          </div>
        </div>
        {open && (
          <ul className="local-worktrees">
            <li className="local-worktree is-folder has-tabs" data-worktree-path={repo.path}>
              <ul className="local-terms-list is-nested">{tabs.map(tab => renderTab(tab.id))}</ul>
            </li>
          </ul>
        )}
      </li>
    )
  }
  const nestedWorks = (worktree: WorktreeNode) => {
    const root = pathKey(worktree.path)
    const group = nestedGroups[root]
    if (!group?.repositories.length) return null
    const repos = group.repositories
    const renderCard = (repo: NestedRepositoryStatus) => nestedRepositoryCard(repo, group)
    const visible = repos.filter(repo => !hiddenRepositories.has(pathKey(repo.path)))
    const hidden = repos.filter(repo => hiddenRepositories.has(pathKey(repo.path)))
    const hiddenKey = `nh:${root}`
    const hiddenOpen = folded.has(hiddenKey)
    const sectionKey = `ns:${root}`
    const sectionOpen = !folded.has(sectionKey)
    return (
      <li key={`n:${root}`} className="local-worktree local-nested-works">
        <LocalSectionHeader label={`하위 저장소 ${repos.length}개`} icon={RiGitRepositoryLine} expanded={sectionOpen} onToggle={() => onToggleFold(sectionKey)} />
        {sectionOpen && <ul className="local-projects is-nested" aria-label={`${folderLabel(worktree.path)} 의 하위 Git 저장소`}>
          {visible.map(renderCard)}
          {hidden.length > 0 && (
            <li className="local-worktree local-hidden-repositories">
              <LocalSectionHeader label="숨긴 저장소" expanded={hiddenOpen} onToggle={() => onToggleFold(hiddenKey)} />
              {hiddenOpen && (
                <ul className="local-projects is-nested" aria-label="숨긴 저장소">{hidden.map(renderCard)}</ul>
              )}
            </li>
          )}
        </ul>}
      </li>
    )
  }
  return (<>
    <ul className="local-projects" ref={treeRef}>
      {nodes.map(project => {
        const color = projectColors[projectKeyOf(project)]
        const projectKey = projectFoldKey(project.folder)
        const isProjectOpen = !folded.has(projectKey)
        const nestedCount = nestedSummaries[pathKey(project.folder)]?.count ?? 0
        const plainNested = project.isFolder && nestedCount > 0
        const isRepo = !project.isFolder && !project.note
        const projectWorking = !isProjectOpen && project.worktrees.some(tree => tabsOf(tree.path).some(tab => tab.working))
        const Chevron = isProjectOpen ? RiArrowDownSLine : RiArrowRightSLine
        // One worktree only: its folder name is the project's and its branch goes on the project's line, so the
        // row under it does not repeat them (2026-11-28 user request); the row names its terminal instead
        const lone = project.worktrees.length === 1 ? project.worktrees[0] : undefined
        return (
          <li key={projectKey} className={`local-project${dropTarget === projectKey ? ' is-drop-target' : ''}`} data-project-folder={project.folder}
            data-current={currentProjectFolder === project.folder || undefined}
            style={{ '--local-project-hue': color.hue, '--local-project-color': color.css } as CSSProperties} {...dropProps(project, projectKey)}>
            <div className="local-project-head" data-agent-work={projectWorking ? 'working' : undefined}
              onContextMenu={event => openFolderMenu(event, project.folder, project.name)}>
              <div className="local-project-heading" onClick={() => onToggleFold(projectKey)}>
                <span className="local-project-title" title={project.folder}>
                  <RiFolder3Line size={14} className="local-project-icon" aria-hidden="true" />
                  <span className="local-project-name">{project.name}</span>
                </span>
                {/* Each detail shows whole or not at all: a cut "ma…" said nothing (2026-11-30 user report) */}
                <span className="local-project-extras">
                  {isRepo && (lone && canSwitchBranch
                    ? <BranchButton name={project.name} branch={lone.branch} projectHeading
                      onClick={() => setBranchTarget({ project: project.folder, root: lone.path, folder: '.' })} />
                    : <GitMark branch={lone?.branch} />)}
                  {plainNested && <GitMark nested={nestedCount} />}
                  <NestedRepositorySummary project={project.folder} showCount={isRepo} />
                  {project.note && <span className="local-project-note">{project.note}</span>}
                </span>
              </div>
              {plainNested && isProjectOpen && <RunPresetAddButton folder={project.folder} />}
              <button type="button" className="local-project-row local-project-fold" aria-expanded={isProjectOpen}
                aria-label={`${project.name} ${isProjectOpen ? '접기' : '펼치기'}`}
                aria-description={projectWorking ? '작업 중인 에이전트 있음' : undefined}
                title={isProjectOpen ? '프로젝트 접기' : '프로젝트 펼치기'} onClick={() => onToggleFold(projectKey)}>
                <Chevron size={14} className="local-project-chevron" aria-hidden="true" />
              </button>
            </div>
            {isProjectOpen && (
              <ul className="local-worktrees">
                {renderServers?.(project)}
                {project.worktrees.map(worktree => {
                  const tabs = tabsOf(worktree.path)
                  const treeKey = worktreeFoldKey(worktree.path)
                  const isTreeOpen = !folded.has(treeKey)
                  // A lone local terminal is the worktree's own row even beside the work's SSH, browser or DB
                  // tabs, which are listed under it: opening a server of the work used to move the terminal
                  // down and rename it "터미널 1" (2026-11-22 user report). Two or more terminals all go under it.
                  const localTabs = tabs.filter(tab => tab.kind === 'local')
                  const singleTab = localTabs.length === 1 ? localTabs[0] : undefined
                  const childTabs = singleTab ? tabs.filter(tab => tab.kind !== 'local') : tabs
                  const hasChildren = childTabs.length > 0
                  const worktreeWorking = hasChildren && !isTreeOpen && childTabs.some(tab => tab.working)
                  const isCurrent = singleTab?.id === currentTabId
                  const name = folderLabel(worktree.path)
                  const merged = lone === worktree
                  const tabToClose = merged ? singleTab : undefined
                  const canSwitchWorktree = isRepo && canSwitchBranch && !merged
                  const rowName = merged ? (singleTab && !singleTab.name.startsWith(project.name) ? singleTab.name : '로컬 터미널') : name
                  const runKey = `r:${pathKey(worktree.path)}`
                  const presets = <RunPresetsSection folder={worktree.path} projectName={project.name}
                    roots={project.worktrees.map(tree => tree.path)} standalone={merged}
                    expanded={!folded.has(runKey)} onToggle={() => onToggleFold(runKey)} />
                  if (plainNested) return (
                    <Fragment key={treeKey}>
                      {tabs.length > 0 && (
                        <li className="local-worktree is-folder" data-worktree-path={worktree.path}>
                          <ul className="local-terms-list is-nested">{tabs.map(tab => renderTab(tab.id))}</ul>
                        </li>
                      )}
                      {presets}
                      {nestedWorks(worktree)}
                    </Fragment>
                  )
                  const nested = nestedWorks(worktree)
                  const terminal = (
                    <li className={`local-worktree${tabs.length > 0 ? ' has-tabs' : ''}${isCurrent ? ' is-current' : ''}${merged ? ' is-lone' : ''}`}
                      data-worktree-path={worktree.path} data-local-session-id={singleTab?.id}
                      data-agent-work={worktreeWorking ? 'working' : undefined}>
                      <div className="local-worktree-row" onContextMenu={onStartDevelopmentTask || tabToClose
                        ? event => void openTasks(event, worktree, tabToClose) : undefined}>
                        <div className={`local-worktree-heading${canSwitchWorktree ? ' has-branch-switch' : ''}`}>
                          <button
                            type="button"
                            className="local-worktree-open"
                            aria-current={isCurrent || undefined}
                            onClick={() => onOpenWorktree(project, worktree)}
                            title={`${worktree.path}\n${singleTab ? `${singleTab.name} 탭으로 이동` : hasChildren ? '열린 터미널로 이동' : '이 폴더에서 로컬 터미널 열기'}`}
                          >
                            <span className={`local-worktree-dot${merged ? ' has-icon' : ''}${localTabs.some(tab => tab.connected) ? ' is-on' : ''}`} aria-hidden="true">
                              {merged && <RiComputerLine size={14} />}
                            </span>
                            <span className="local-worktree-label">
                              <span className="local-worktree-name">{rowName}</span>
                              {worktree.isMain && project.worktrees.length > 1 && <span className="local-worktree-tag">기본</span>}
                              {singleTab?.kind === 'local' && !singleTab.connected && <span className="local-worktree-tag local-terms-ended">종료됨</span>}
                              {isCurrent && <span className="local-worktree-current" aria-hidden="true">현재</span>}
                            </span>
                            {worktree.branch && !merged && !canSwitchWorktree && (
                              <span className="local-worktree-branch" title={worktree.branch}>
                                <RiGitBranchLine size={11} aria-hidden="true" />
                                <span className="local-worktree-branch-name">{worktree.branch}</span>
                              </span>
                            )}
                          </button>
                          {canSwitchWorktree && <BranchButton name={name} branch={worktree.branch}
                            onClick={() => setBranchTarget({ project: project.folder, root: worktree.path, folder: '.' })} />}
                        </div>
                        <RunPresetAddButton folder={worktree.path} />
                        {singleTab && renderTabActions(singleTab.id, singleTab.name, !merged)}
                        {hasChildren && (
                          <button
                            type="button"
                            className="local-worktree-fold"
                            aria-expanded={isTreeOpen}
                            aria-description={worktreeWorking ? '작업 중인 에이전트 있음' : undefined}
                            onClick={() => onToggleFold(treeKey)}
                            title={isTreeOpen ? '탭 목록 접기' : `탭 ${childTabs.length}개 펼치기`}
                          >
                            {isTreeOpen ? <RiArrowDownSLine size={14} /> : <span className="local-worktree-count">{childTabs.length}</span>}
                          </button>
                        )}
                      </div>
                      {singleTab && renderTabStrip(singleTab.id, singleTab.name)}
                      {hasChildren && isTreeOpen && (
                        <div className="local-worktree-content">
                          <ul className="local-terms-list is-nested">
                            {childTabs.filter(tab => tab.kind === 'local').map(tab => renderTab(tab.id))}
                            {childTabs.filter(tab => tab.kind !== 'local').map(tab => renderTab(tab.id))}
                          </ul>
                        </div>
                      )}
                      {/* The project's run presets as this worktree runs them (docs/plan/2026-11-25-local-project-run.md):
                          the presets are shared, each worktree has its own servers and states */}
                      {!merged && presets}
                      {!merged && nested && <ul className="local-worktrees">{nested}</ul>}
                    </li>
                  )
                  return <Fragment key={treeKey}>{terminal}{merged && presets}{merged && nested}</Fragment>
                })}
              </ul>
            )}
          </li>
        )
      })}
    </ul>
      {taskMenu && <TerminalContextMenu key={`${taskMenu.worktree.path}:${taskMenu.position.x}:${taskMenu.position.y}`}
        position={taskMenu.position} top={taskItems(taskMenu)} onClose={() => setTaskMenu(null)}
        target={{ name: folderLabel(taskMenu.worktree.path), hint: '개발 서버', items: [] }} />}
      {folderMenu && <TerminalContextMenu key={`${folderMenu.folder}:${folderMenu.position.x}:${folderMenu.position.y}`}
        position={folderMenu.position} top={[]} onClose={() => setFolderMenu(null)}
        target={{ name: folderMenu.name, hint: folderMenu.nested ? '하위 저장소' : '프로젝트', items: projectItems(folderMenu) }} />}
      {branchTarget && <RepositoryBranchDialog {...branchTarget} onClose={() => setBranchTarget(null)} />}
      {colorTarget && <ProjectColorDialog projectKey={projectKeyOf(colorTarget)} folder={colorTarget.folder}
        name={colorTarget.name} source={treeRef}
        color={projectColors[projectKeyOf(colorTarget)] ?? nestedColors[projectKeyOf(colorTarget)] ?? projectColor(colorSettings.baseColor ?? colorSettings.baseHue)}
        onClose={() => setColorTarget(null)} />}
  </>)
}
