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
  folders: Array<{ id: string; name: string; parentId: string | null }>
  sessions: Array<{ id: string; name: string; folderId: string | null; folder: string; color: string | null }>
  tabs: Array<{ id: string; name: string; folder: string | null; color: string | null; connected: boolean }>
  /** The agents running in its local terminals */
  agents: Array<{ shellId: string; kind: 'claude' | 'codex' | 'antigravity'; name: string; role: string | null; status: string; folder: string | null; waitingApproval: boolean }>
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
