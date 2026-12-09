import { afterEach, expect, test, vi } from 'vitest'
import { LOCAL_PROJECTS_EVENT, LOCAL_PROJECTS_KEY } from '../lib/localProjectList'
import type { LocalProjectInfo } from '../types'

type Inspection = Awaited<ReturnType<Window['electronAPI']['localProjectInspect']>>

const inspectRepo = (folder: string, branch = 'main'): LocalProjectInfo & { success: true } => ({
  success: true, gitMissing: false, repo: { root: folder, branch, worktrees: [{ path: folder, branch }] }
})
const settle = () => new Promise<void>(resolve => setImmediate(resolve))

const unsubscribers: Array<() => void> = []

async function projectStore(folders: string[], inspect: (folder: string) => Promise<Inspection>) {
  vi.resetModules()
  const win = Object.assign(new EventTarget(), { electronAPI: { localProjectInspect: inspect } })
  const storage = new Map([[LOCAL_PROJECTS_KEY, JSON.stringify(folders)]])
  vi.stubGlobal('window', win)
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) })
  const store = await import('./localProjectStore')
  const subscribe = (onChange = vi.fn()) => {
    unsubscribers.push(store.subscribeLocalProjects(onChange))
    return onChange
  }
  return {
    ...store, subscribe,
    focus: () => { win.dispatchEvent(new Event('focus')) },
    register: (next: string[]) => {
      storage.set(LOCAL_PROJECTS_KEY, JSON.stringify(next))
      win.dispatchEvent(new Event(LOCAL_PROJECTS_EVENT))
    }
  }
}

afterEach(() => {
  for (const unsubscribe of unsubscribers.splice(0)) unsubscribe()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('shares one Git inspection per folder across consumers and leaves unchanged results alone on focus', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(100_000)
  const folders = Array.from({ length: 15 }, (_, index) => `/projects/work-${index}`)
  const inspect = vi.fn(async (folder: string) => inspectRepo(folder))
  const store = await projectStore(folders, inspect)
  const tabs = store.subscribe()
  const sidebar = store.subscribe()
  await settle()
  expect(inspect.mock.calls.flat()).toEqual(folders)
  expect(store.getLocalProjects()).toHaveLength(15)
  expect(store.getLocalProjects()[0].info?.repo?.branch).toBe('main')

  store.subscribe()
  store.subscribe()
  store.focus()
  await settle()
  expect(inspect).toHaveBeenCalledTimes(15)

  tabs.mockClear()
  sidebar.mockClear()
  const previous = store.getLocalProjects()
  now.mockReturnValue(130_000)
  store.focus()
  store.focus()
  await settle()
  expect(inspect.mock.calls.flat()).toEqual([...folders, ...folders])
  expect(store.getLocalProjects()).toBe(previous)
  expect(tabs).not.toHaveBeenCalled()
  expect(sidebar).not.toHaveBeenCalled()
})

test('refreshes new and changed folders immediately, dropping superseded results', async () => {
  const folders = ['/projects/old', '/projects/remaining']
  let finishOld: (result: Inspection) => void = () => {}
  const oldRead = new Promise<Inspection>(resolve => { finishOld = resolve })
  const inspect = vi.fn(async (folder: string): Promise<Inspection> => inspectRepo(folder, 'fresh'))
    .mockReturnValueOnce(oldRead).mockReturnValueOnce(oldRead)
  const store = await projectStore(folders, inspect)
  store.subscribe()
  await settle()

  store.register(['/projects/new', folders[1]])
  await settle()
  expect(store.getLocalProjects().map(project => project.folder)).toEqual(['/projects/new', folders[1]])
  expect(store.getLocalProjects()[1].info?.repo?.branch).toBe('fresh')
  finishOld(inspectRepo(folders[1], 'superseded'))
  await settle()
  expect(store.getLocalProjects()[1].info?.repo?.branch).toBe('fresh')

  inspect.mockRejectedValueOnce(new Error('unavailable'))
  store.refreshLocalProjects()
  await settle()
  expect(inspect).toHaveBeenCalledTimes(6)
  expect(store.getLocalProjects()[0].error).toBe('폴더의 Git 정보를 읽지 못했습니다.')
  store.refreshLocalProjects()
  await settle()
  expect(store.getLocalProjects()[0].info?.repo?.branch).toBe('fresh')
})
