export type SdkKind = 'claude' | 'codex'
export type SdkAction = { type: 'read' | 'stop' } | { type: 'send'; text: string }
  | { type: 'answer'; key: string; allow: boolean; answers: Record<string, string> }
export interface SdkState {
  kind: SdkKind
  cwd: string
  status: 'idle' | 'working' | 'blocked' | 'error'
  revision: number
  messages: { role: 'user' | 'assistant' | 'tool' | 'notice'; text: string }[]
  request?: { key: string; label: string; details: string; questions?: { id: string; text: string; options?: string[] }[] }
}

export const modeKey = (agent: SdkKind) => 'ezshell.agentMode.' + agent
export function sdkMode(agent?: string) {
  if (agent !== 'claude' && agent !== 'codex') return false
  try { return localStorage.getItem(modeKey(agent)) === 'sdk' } catch { return false }
}
