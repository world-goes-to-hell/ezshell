import { useCallback } from 'react'
import { useTerminalStore } from '../stores/terminalStore'
import { useHistoryStore } from '../stores/historyStore'
import { useStatsStore } from '../stores/statsStore'
import { toast } from '../stores/toastStore'
import { rootSwitchNotice } from '../lib/rootSwitch'
import { FOLDER_GROUP_PREFIX, GENERAL_GROUP } from '../lib/tabGroups'

export interface SSHConnectConfig {
  host: string
  port: number
  username: string
  authType: 'password' | 'privateKey'
  password?: string
  privateKeyPath?: string
  passphrase?: string
  sessionName?: string
  color?: string
  /** The work this tab was opened in from the tab strip. Renderer-only. */
  workGroup?: string
  postConnectScript?: string
  suRoot?: boolean
  suPassword?: string
  // Id of the sidebar session this connection came from (absent for unsaved quick connects).
  // Kept by the main process so any window can look up per-session data such as path bookmarks.
  savedSessionId?: string
  // Connection settings (milliseconds)
  connectTimeout?: number
  keepaliveInterval?: number
  autoReconnect?: boolean
  // Jump host
  useJumpHost?: boolean
  jumpHost?: string
  jumpPort?: number
  jumpUsername?: string
  jumpAuthType?: 'password' | 'privateKey'
  jumpPassword?: string
  jumpPrivateKeyPath?: string
  jumpPassphrase?: string
  /** A tab on a linked PC: its saved session or open tab. The other PC makes the SSH connection. */
  pcLink?: { peerId: string; kind: 'session' | 'tab'; id: string }
}

export function useSSH() {
  const { addTerminal, removeTerminal, changePendingSessionConnections, setConnected, updateTerminalMeta } = useTerminalStore()

  const connect = useCallback(async (config: SSHConnectConfig) => {
    const { savedSessionId, workGroup } = config
    const projectConnection = workGroup && workGroup !== GENERAL_GROUP && !workGroup.startsWith(FOLDER_GROUP_PREFIX)
    if (savedSessionId && !projectConnection) changePendingSessionConnections(savedSessionId, 1)

    try {
      toast.info('연결 중...', `${config.username}@${config.host}에 연결을 시도합니다`)
      // Detached windows use the connection's session name and effective color for confirmations.
      const { workGroup, postConnectScript, ...connectionConfig } = config
      const result = await window.electronAPI.sshConnect(connectionConfig)

      if (result.success) {
        addTerminal(result.sessionId, {
          id: result.sessionId,
          host: config.host,
          username: config.username,
          connected: true,
          revealOnConnect: true,
          color: config.color,
          title: config.sessionName,
          connectConfig: { ...config }
        })
        setConnected(result.sessionId)

        // A tab on a linked PC has no address to reconnect to from the history or to count in the stats
        if (!config.pcLink) {
          // Add to connection history
          useHistoryStore.getState().addConnection({
            sessionId: result.sessionId,
            sessionName: config.sessionName || `${config.username}@${config.host}`,
            host: config.host,
            username: config.username
          })

          // Add to stats tracking
          const statsId = useStatsStore.getState().addRecord({
            sessionName: config.sessionName || `${config.username}@${config.host}`,
            host: config.host,
            username: config.username
          })
          // Store statsId in terminal for later disconnect tracking
          updateTerminalMeta(result.sessionId, { statsId })
        }

        toast.success('Connected', `Successfully connected to ${config.username}@${config.host}`)
        const rootNotice = rootSwitchNotice(result.rootSwitch)
        if (rootNotice) toast[rootNotice.type](rootNotice.title, rootNotice.message)

        // Post-connect script execution
        if (config.postConnectScript?.trim()) {
          const lines = config.postConnectScript.trim().split('\n')
            .filter(line => line.trim() && !line.trim().startsWith('#'))
          if (lines.length > 0) {
            // Wait for shell to be ready
            setTimeout(() => {
              lines.forEach((line, index) => {
                setTimeout(() => {
                  window.electronAPI.sshSend(result.sessionId, line.trim() + '\r')
                }, index * 300)
              })
            }, 500)
          }
        }

        return { success: true, sessionId: result.sessionId }
      } else {
        toast.error('연결 실패', result.error)
        return { success: false, error: result.error }
      }
    } catch (error: any) {
      toast.error('연결 실패', error.message)
      return { success: false, error: error.message }
    } finally {
      if (savedSessionId && !projectConnection) changePendingSessionConnections(savedSessionId, -1)
    }
  }, [addTerminal, changePendingSessionConnections, setConnected, updateTerminalMeta])

  const disconnect = useCallback((sessionId: string) => {
    // End stats record
    const terminal = useTerminalStore.getState().terminals.get(sessionId)
    if (terminal?.statsId) {
      useStatsStore.getState().endRecord(terminal.statsId)
    }

    window.electronAPI.sshDisconnect(sessionId)
    removeTerminal(sessionId)
    toast.info('Disconnected', 'SSH session closed')
  }, [removeTerminal])

  const send = useCallback((sessionId: string, data: string) => {
    // Track command count when Enter key is sent
    if (data === '\r' || data === '\n') {
      const terminal = useTerminalStore.getState().terminals.get(sessionId)
      if (terminal?.statsId) {
        useStatsStore.getState().incrementCommandCount(terminal.statsId)
      }
    }

    window.electronAPI.sshSend(sessionId, data)
  }, [])

  const resize = useCallback((sessionId: string, cols: number, rows: number) => {
    window.electronAPI.sshResize(sessionId, cols, rows)
  }, [])

  return { connect, disconnect, send, resize }
}
