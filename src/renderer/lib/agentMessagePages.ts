// Paging back in the agent-message panel: this run's older messages and earlier runs' history
// (docs/plan/2026-11-29-agent-message-storage.md)
import type { AgentMessage } from '../types'
import type { MessageState } from './agentMessageMap'
import { pathKey } from './localWorkspaceTree'

export interface MessageCursor { id: string; sentAt: number }

/** Messages asked for at a time (the snapshot carries as many of the newest) */
export const MESSAGE_PAGE = 200

const oldestFirst = (a: AgentMessage, b: AgentMessage) => a.sentAt - b.sentAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** The snapshot's messages with the older pages, one per id (the snapshot's copy wins: it is newer), oldest first */
export function mergeMessagePages(live: readonly AgentMessage[], older: readonly AgentMessage[]): AgentMessage[] {
  const byId = new Map<string, AgentMessage>()
  for (const message of older) byId.set(message.id, message)
  for (const message of live) byId.set(message.id, message)
  return [...byId.values()].sort(oldestFirst)
}

/** The oldest of these messages, as the cursor of the next page back */
export function cursorOf(messages: readonly AgentMessage[]): MessageCursor | null {
  let oldest: AgentMessage | undefined
  for (const message of messages) if (!oldest || oldestFirst(message, oldest) < 0) oldest = message
  return oldest ? { id: oldest.id, sentAt: oldest.sentAt } : null
}

/**
 * Where paging back through this run starts. The snapshot holds the newest block and, older than it, every message
 * still unhandled: a handled (read) one is there only because it is in the newest block, so the oldest of those is a
 * cursor that skips nothing. Without one, start from the newest (the first page may repeat the snapshot).
 */
export function firstLiveCursor(snapshot: readonly AgentMessage[]): MessageCursor | null {
  // The same "settled" as main's snapshot: handled, or an answer to the user (which nobody handles)
  return cursorOf(snapshot.filter(message => message.read || message.to === 'user'))
}

/** What the bubble of a history message shows: its state when the app was closed */
export function historyMessageState(message: AgentMessage): MessageState {
  return message.read ? 'answered' : message.seenAt ? 'seen' : 'unread'
}

/** The name of a party of an earlier run's message: its role then, else its old id */
export function historyPartyLabel(id: string, role?: string): string {
  return role || (id === 'user' ? '나' : id)
}

export interface HistoryScope {
  /** The dialog's project key (projectKeyOf), or its folder when the folder is not in a project */
  project?: string
  folder?: string
  /** One agent is chosen: only history its current role took part in (old ids are numbered again) */
  agent?: boolean
  role?: string | null
}

const sameKey = (a: string, b: string) => pathKey(a).toLowerCase() === pathKey(b).toLowerCase()
const inside = (child: string, parent: string) => {
  const c = pathKey(child).toLowerCase()
  const p = pathKey(parent).toLowerCase()
  return c === p || c.startsWith(p.endsWith('/') ? p : `${p}/`)
}

/** Whether an earlier run's message belongs to what the dialog shows (by its project, then the chosen agent's role) */
export function historyInScope(message: AgentMessage, scope: HistoryScope): boolean {
  const key = message.project?.key
  if (!key) return false
  const place = scope.project ? sameKey(key, scope.project) : scope.folder ? inside(key, scope.folder) : false
  if (!place) return false
  if (!scope.agent) return true
  return Boolean(scope.role) && (message.fromRole === scope.role || message.toRole === scope.role)
}
