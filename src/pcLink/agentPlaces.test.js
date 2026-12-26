// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createAgentPlaces } from './agentPlaces.js'

const shellsOf = (entries) => () => ({
  list: () => entries.map((entry, i) => ({ id: `local:${i + 1}`, cwd: entry.cwd, exited: entry.exited === true })),
  agentOf: (id) => entries[Number(id.split(':')[1]) - 1].agent ?? null
})
const places = ({ shells = [], sessions = [], missing = [] } = {}) => createAgentPlaces({
  shells: shellsOf(shells),
  history: async () => ({ sessions }),
  isFolder: (folder) => typeof folder === 'string' && !missing.includes(folder)
})

describe('where a linked PC may start an agent', () => {
  it('lists the folders agents work or worked in, with the CLIs used there, and no paths', async () => {
    const list = await places({
      shells: [{ cwd: '/work/shop', agent: { kind: 'codex' } }, { cwd: '/tmp/plain' }, { cwd: '/work/gone', agent: { kind: 'claude' }, exited: true }],
      sessions: [{ agent: 'claude', cwd: '/work/shop' }, { agent: 'claude', cwd: '/work/api' }, { agent: 'claude', cwd: '/old/api' }]
    }).list()
    expect(list.map(({ name, kinds }) => [name, kinds])).toEqual([['shop', ['codex', 'claude']], ['api (work)', ['claude']], ['api (old)', ['claude']]])
    expect(JSON.stringify(list)).not.toContain('/work')
    expect(new Set(list.map((place) => place.key)).size).toBe(3)
  })

  it('leaves out folders that are gone and conversations of another Claude account', async () => {
    const list = await places({
      sessions: [{ agent: 'claude', cwd: '/gone' }, { agent: 'claude', cwd: '/profile', claudeProfileId: 'work' }, { agent: 'other', cwd: '/odd' }],
      missing: ['/gone']
    }).list()
    expect(list).toEqual([])
  })

  it('gives the folder only for a key and CLI it listed', async () => {
    const made = places({ sessions: [{ agent: 'claude', cwd: '/work/shop' }] })
    const [place] = await made.list()
    expect(await made.resolve('claude', place.key)).toBe('/work/shop')
    expect(await made.resolve('codex', place.key)).toBe(null)
    expect(await made.resolve('claude', '/work/shop')).toBe(null)
    expect(await made.resolve('shell', place.key)).toBe(null)
  })

  it('still offers the open agents\' folders when the history cannot be read', async () => {
    const made = createAgentPlaces({ shells: shellsOf([{ cwd: '/work/shop', agent: { kind: 'claude' } }]), history: async () => { throw new Error('x') }, isFolder: () => true })
    expect(await made.list()).toHaveLength(1)
  })
})
