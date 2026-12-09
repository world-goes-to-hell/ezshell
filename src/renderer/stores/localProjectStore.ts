import { LOCAL_PROJECTS_EVENT, readLocalProjects } from '../lib/localProjectList'
import type { LocalProjectInfo } from '../types'

export interface LocalProjectState {
  folder: string
  /** Git's view of the folder; absent until read */
  info?: LocalProjectInfo
  error?: string
}

/** Coming back to the window reads Git again, at most this often */
const FOCUS_REFRESH_MS = 30_000
const listeners = new Set<() => void>()
let projects: readonly LocalProjectState[] = readLocalProjects().map(folder => ({ folder }))
let lastRead = 0
let generation = 0
let scheduled = false

export const getLocalProjects = () => projects
export const refreshLocalProjects = () => { window.dispatchEvent(new Event(LOCAL_PROJECTS_EVENT)) }

function publish(next: readonly LocalProjectState[]) {
  projects = next
  for (const listener of listeners) listener()
}

function sameResult(previous: LocalProjectState, next: LocalProjectState) {
  if (previous.error !== next.error || previous.info?.gitMissing !== next.info?.gitMissing) return false
  const before = previous.info?.repo
  const after = next.info?.repo
  if (!before || !after) return before === after
  return before.root === after.root && before.branch === after.branch &&
    before.worktrees.length === after.worktrees.length && before.worktrees.every((tree, index) =>
      tree.path === after.worktrees[index].path && tree.branch === after.worktrees[index].branch)
}

function inspectProjects() {
  const folders = readLocalProjects()
  const run = ++generation
  lastRead = Date.now()
  if (folders.length !== projects.length || folders.some((folder, index) => folder !== projects[index].folder)) {
    const previous = new Map(projects.map(project => [project.folder, project]))
    publish(folders.map(folder => previous.get(folder) ?? { folder }))
  }

  for (const [index, folder] of folders.entries()) {
    void window.electronAPI.localProjectInspect(folder).then<LocalProjectState, LocalProjectState>(
      result => result.success ? { folder, info: { repo: result.repo, gitMissing: result.gitMissing } } : { folder, error: result.error },
      () => ({ folder, error: '폴더의 Git 정보를 읽지 못했습니다.' })
    ).then(result => {
      if (generation !== run || sameResult(projects[index], result)) return
      const next = projects.slice()
      next[index] = result
      publish(next)
    })
  }
}

function scheduleInspection() {
  if (scheduled) return
  scheduled = true
  // The tab groups, sidebar and panels can subscribe during the same render.
  queueMicrotask(() => {
    scheduled = false
    if (listeners.size) inspectProjects()
  })
}

function refreshOnFocus() {
  if (Date.now() - lastRead >= FOCUS_REFRESH_MS) scheduleInspection()
}

export function subscribeLocalProjects(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    window.addEventListener(LOCAL_PROJECTS_EVENT, scheduleInspection)
    window.addEventListener('focus', refreshOnFocus)
    scheduleInspection()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    window.removeEventListener(LOCAL_PROJECTS_EVENT, scheduleInspection)
    window.removeEventListener('focus', refreshOnFocus)
    generation++
  }
}
