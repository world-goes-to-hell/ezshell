import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAgentScreenReturnStore } from './agentScreenReturnStore'
import { useAgentChatStore } from './agentChatStore'

const shell = 'local:41'
const store = useAgentScreenReturnStore.getState
const ready = { composer: 'empty', approval: false }
const read = vi.fn()
const open = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  read.mockReset().mockResolvedValue(ready)
  open.mockReset().mockResolvedValue({ ok: true })
  vi.stubGlobal('window', { setInterval, clearInterval, setTimeout, electronAPI: { agentChatScreenState: read, agentChatOpen: open } })
  vi.stubGlobal('document', { getElementById: () => null })
})

afterEach(() => {
  store().end(shell, false)
  useAgentChatStore.getState().hide(shell)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('keeps account choices visible through login, redraws and permission prompts until Claude is ready twice', async () => {
  read.mockResolvedValueOnce({ ...ready, loginStage: 'active' })
    .mockResolvedValueOnce({ composer: null, approval: false })
    .mockResolvedValueOnce(ready)
    .mockResolvedValueOnce({ ...ready, approval: true })
  store().begin(shell, 'account-switch')
  await vi.advanceTimersByTimeAsync(600)
  expect(store().returns.get(shell)?.login).toBe(true)
  await vi.advanceTimersByTimeAsync(2400)
  expect(store().returns.get(shell)?.login).toBe(false)
  expect(open).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1200)
  expect(open).toHaveBeenCalledExactlyOnceWith(shell)
  expect(store().returns.has(shell)).toBe(false)
})

it('respects staying in the terminal even when the composer comes back', async () => {
  store().begin(shell, 'account-switch')
  await vi.advanceTimersByTimeAsync(600)
  store().end(shell, false)
  await vi.advanceTimersByTimeAsync(2400)
  expect(open).not.toHaveBeenCalled()
  expect(read).toHaveBeenCalledTimes(1)
})
