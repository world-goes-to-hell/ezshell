import { afterEach, expect, it, vi } from 'vitest'
import type { AgentMessageSession } from '../types'
import { agentCompletionWatcher } from './agentCompletion'

const agent: AgentMessageSession = {
  id: 'claude-1', kind: 'claude', shellId: 's1', active: true, cwd: '',
  status: 'idle', waitingForReply: false, mcpConnected: true,
}
const busy = { ...agent, status: 'working' as const }
afterEach(() => { vi.useRealTimers() })

it('only shows a new background answer once, including a delayed transcript write', async () => {
  vi.useFakeTimers()
  const read = vi.fn().mockResolvedValueOnce(null).mockResolvedValue({ id: 'a', time: Date.now(), text: '완료' })
  const notify = vi.fn()
  const update = agentCompletionWatcher(read, () => false, notify)
  update([agent])
  await vi.runAllTimersAsync()
  expect(read).not.toHaveBeenCalled()
  for (let i = 0; i < 2; i++) {
    update([busy])
    update([agent])
    update([agent])
    await vi.runAllTimersAsync()
  }
  expect(notify).toHaveBeenCalledExactlyOnceWith(agent, '완료')
})

it('suppresses foreground, waiting, closed, stale and superseded answers', async () => {
  vi.useFakeTimers()
  const notify = vi.fn()
  let visible = true
  const read = vi.fn().mockResolvedValue({ id: 'a', time: Date.now() - 5000, text: 'old' })
  const update = agentCompletionWatcher(read, () => visible, notify)
  update([busy])
  update([agent])
  visible = false
  update([busy])
  update([{ ...agent, waitingForReply: true }])
  update([agent])
  update([busy])
  update([agent])
  update([])
  await vi.runAllTimersAsync()
  expect(read).not.toHaveBeenCalled()
  update([busy])
  update([agent])
  await vi.runAllTimersAsync()
  read.mockImplementationOnce(async () => {
    update([busy])
    return { id: 'b', time: Date.now(), text: 'cancelled' }
  })
  update([busy])
  update([agent])
  await vi.runAllTimersAsync()
  expect(notify).not.toHaveBeenCalled()
})
