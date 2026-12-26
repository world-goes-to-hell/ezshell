// PC linking as the window sees it (main: src/pcLink). Names and ids only: addresses, keys and
// passwords of the other PC never come here.
import type { SSHConnectConfig } from '../hooks/useSSH'

export type PcLinkVia = 'direct' | 'ssh' | 'relay'

export interface PcLinkPeer {
  id: string
  name: string
  kind: 'direct' | 'loopback' | 'tunnel'
  viaSessionId: string | null
  isConnectedHere: boolean
}

export interface PcLinkStatus {
  success: true
  enabled: boolean
  name: string
  port: number
  isRunning: boolean
  tailscale: string | null
  relaySessionId: string | null
  peers: PcLinkPeer[]
  publishing: Array<{ sessionId: string; isUp: boolean; error: string | null }>
  error: string | null
  added?: string
}

export type PcLinkResult<T> = T | { success: false; error: string }

export type PcLinkAgentKind = 'claude' | 'codex' | 'antigravity'

/** A folder of the other PC where a new agent may start: a name and a key, never its path */
export interface PcLinkPlace {
  key: string
  name: string
  kinds: PcLinkAgentKind[]
}

export interface PcLinkRemoteList {
  success: true
  folders: Array<{ id: string; name: string; parentId: string | null; color: string | null; expanded: boolean }>
  sessions: Array<{ id: string; name: string; folderId: string | null; folder: string; color: string | null; openTabs: { connected: number; disconnected: number } }>
  tabs: Array<{ id: string; name: string; folder: string | null; color: string | null; connected: boolean }>
  /** The agents running in its local terminals */
  agents: Array<{ shellId: string; kind: 'claude' | 'codex' | 'antigravity'; name: string; role: string | null; status: string; folder: string | null; waitingApproval: boolean; work: string | null }>
  /** Its local work tree: a card per project, a row per worktree. An agent's `work` is a worktree id. */
  works: PcLinkWork[]
}

export interface PcLinkWork {
  id: string
  name: string
  hue: number
  color: string
  isRepo: boolean
  /** A nested repository of the card before it */
  isNested: boolean
  worktrees: Array<{ id: string; name: string; branch: string | null; runs?: PcLinkRun[] }>
}

/** A saved run configuration of the other PC: its name and state, never its command */
export interface PcLinkRun {
  id: string
  name: string
  status: 'idle' | 'preparing' | 'starting' | 'running' | 'stopped' | 'crashed'
}

export type PcLinkRunAction = 'start' | 'restart' | 'stop'

/** What this PC's window tells main about its own work tree; the folders stay on this PC */
export interface PcLinkWorkSnapshot {
  name: string
  hue: number
  color: string
  isRepo: boolean
  isNested: boolean
  worktrees: Array<{ path: string; branch: string | null }>
}

/** What a tab on a linked PC is opened with: the other PC makes the SSH connection */
export function linkedTabConfig(peer: { id: string; name: string }, kind: 'session' | 'tab', entry: { id: string; name: string; color?: string | null }): SSHConnectConfig {
  return {
    host: peer.name,
    username: entry.name,
    port: 22,
    authType: 'password',
    sessionName: `${entry.name} · ${peer.name}`,
    color: entry.color ?? undefined,
    autoReconnect: true,
    pcLink: { peerId: peer.id, kind, id: entry.id }
  }
}
