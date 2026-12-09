import { useSyncExternalStore } from 'react'
import { getLocalProjects, refreshLocalProjects, subscribeLocalProjects } from '../stores/localProjectStore'

export type { LocalProjectState } from '../stores/localProjectStore'

const subscribeWhileLocked = () => () => {}

/** The registered work folders and their shared Git results. */
export function useLocalProjects(enabled = true) {
  const projects = useSyncExternalStore(enabled ? subscribeLocalProjects : subscribeWhileLocked, getLocalProjects)
  return { projects, refresh: refreshLocalProjects }
}
