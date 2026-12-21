import type { AgentMessageSession } from '../types'

type Reply = { id: string; time: number; text: string }
type Turn = { started: number; timer?: ReturnType<typeof setTimeout> }

/** Follow status snapshots without keeping a chat reader open for every shell. */
export function agentCompletionWatcher(
  read: (shellId: string) => Promise<Reply | null>,
  visible: (agent: AgentMessageSession) => boolean,
  notify: (agent: AgentMessageSession, text: string) => void,
) {
  const turns = new Map<string, Turn>()
  const seen = new Map<string, string>()
  function cancel(key: string) {
    clearTimeout(turns.get(key)?.timer)
    turns.delete(key)
  }
  return function update(agents: readonly AgentMessageSession[]) {
    const active = new Set<string>()
    for (const agent of agents) {
      if (!agent.active) continue
      const key = JSON.stringify([agent.id, agent.shellId])
      active.add(key)
      const turn = turns.get(key)
      if (agent.waitingForReply || (agent.status !== 'working' && agent.status !== 'idle')) {
        cancel(key)
      } else if (agent.status === 'working') {
        if (!turn || turn.timer !== undefined) {
          cancel(key)
          turns.set(key, { started: Date.now() })
        }
      } else if (turn && turn.timer === undefined) {
        if (visible(agent)) { cancel(key); continue }
        // Let the CLI flush the transcript. A new turn or unmount invalidates even a pending read.
        const check = async (retry: boolean) => {
          if (turns.get(key) !== turn) return
          const reply = await read(agent.shellId).catch(() => null)
          if (turns.get(key) !== turn) return
          if (!reply || reply.time < turn.started - 1000 || seen.get(key) === reply.id) {
            if (retry) turn.timer = setTimeout(() => check(false), 1200)
            else cancel(key)
            return
          }
          cancel(key)
          seen.set(key, reply.id)
          if (!visible(agent)) notify(agent, reply.text)
        }
        turn.timer = setTimeout(() => check(true), 600)
      }
    }
    for (const key of turns.keys()) if (!active.has(key)) cancel(key)
    for (const key of seen.keys()) if (!active.has(key)) seen.delete(key)
  }
}
