import { describe, expect, it, vi } from 'vitest'
import path from 'path'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const { createPeerRuns } = require('./peerRuns.js')

const folder = path.resolve('/work/shop')

function setup({ startOne, act } = {}) {
  const runs = {
    projectOf: vi.fn(async (value) => ({ key: value, worktreeKey: value })),
    summary: vi.fn(() => [{ id: 'p-1', name: '백엔드', status: 'idle' }]),
    startOne: vi.fn(startOne ?? (async () => ({ ok: true }))),
    act: vi.fn(act ?? (async () => ({ ok: true })))
  }
  const peerRuns = createPeerRuns({ runs, folderOf: (treeId) => (treeId === 'tree-1' ? folder : null) })
  return { runs, peerRuns }
}

describe('run configurations for a linked PC', () => {
  it('lists each worktree\'s configurations by name and state', async () => {
    const { peerRuns, runs } = setup()

    expect(await peerRuns.list('tree-1')).toEqual([{ id: 'p-1', name: '백엔드', status: 'idle' }])
    expect(await peerRuns.list('tree-1')).toHaveLength(1)
    // Reading Git for the folder is not repeated with every list
    expect(runs.projectOf).toHaveBeenCalledTimes(1)
    expect(await peerRuns.list('other')).toEqual([])
  })

  it('starts, restarts and stops only a listed configuration of a listed worktree', async () => {
    const { peerRuns, runs } = setup()
    const allowed = () => true

    expect(await peerRuns.act('tree-1', 'p-1', 'start', allowed)).toEqual({ ok: true })
    expect(await peerRuns.act('tree-1', 'p-1', 'restart', allowed)).toEqual({ ok: true })
    expect(await peerRuns.act('tree-1', 'p-1', 'stop', allowed)).toEqual({ ok: true })
    expect(runs.startOne).toHaveBeenCalledTimes(1)
    expect(runs.act.mock.calls.map((call) => call[2])).toEqual(['restart', 'stop'])

    for (const [tree, preset, action] of [['other', 'p-1', 'start'], ['tree-1', 'p-2', 'start'], ['tree-1', 'p-1', 'delete']]) {
      expect(await peerRuns.act(tree, preset, action, allowed)).toMatchObject({ ok: false })
    }
    expect(runs.startOne).toHaveBeenCalledTimes(1)
    expect(runs.act).toHaveBeenCalledTimes(2)
  })

  it('does nothing once the other PC is no longer allowed', async () => {
    const { peerRuns, runs } = setup()

    expect(await peerRuns.act('tree-1', 'p-1', 'start', () => false)).toMatchObject({ ok: false })
    expect(runs.startOne).not.toHaveBeenCalled()
  })

  it('leaves a command this PC has not confirmed to this PC, without saying what it is', async () => {
    const { peerRuns } = setup({ startOne: async () => { throw Object.assign(new Error('D:/work/shop'), { type: 'needsConfirm', command: 'run D:/secret' }) } })

    const result = await peerRuns.act('tree-1', 'p-1', 'start', () => true)

    expect(result).toEqual({ ok: false, error: expect.stringContaining('그 PC 에서 한 번 실행해') })
    expect(JSON.stringify(result)).not.toContain('secret')
  })

  it('names what has to run first, and keeps other reasons on this PC', async () => {
    const waiting = setup({ startOne: async () => ({ needsDependencies: ['DB', 'API'] }) })
    expect(await waiting.peerRuns.act('tree-1', 'p-1', 'start', () => true)).toEqual({ ok: false, error: expect.stringContaining('DB, API') })

    const broken = setup({ startOne: async () => { throw new Error(`${folder} 를 읽지 못함`) } })
    const result = await broken.peerRuns.act('tree-1', 'p-1', 'start', () => true)
    expect(result.ok).toBe(false)
    expect(result.error).not.toContain('shop')
  })
})
