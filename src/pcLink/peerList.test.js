import { describe, expect, it } from 'vitest'
import { cleanPeerList } from './peerList.js'

describe('the list a linked PC sends', () => {
  it('keeps only the fields the window draws, as short text', () => {
    const list = cleanPeerList({
      folders: [{ id: 'f1', name: '운영', parentId: null, color: '#fff', extra: 'x' }],
      sessions: [{ id: 's1', name: 'x'.repeat(500), folderId: 'f1', folder: '운영', color: 'url(evil)', host: 'secret' }],
      tabs: [{ id: 't1', name: '탭', folder: null, color: '#22c55e', connected: true, inputAllowed: true }]
    })
    expect(list.folders).toEqual([{ id: 'f1', name: '운영', parentId: null, color: '#fff', expanded: false }])
    expect(list.sessions).toEqual([{ id: 's1', name: 'x'.repeat(100), folderId: 'f1', folder: '운영', color: null, openTabs: { connected: 0, disconnected: 0 } }])
    expect(list.tabs).toEqual([{ id: 't1', name: '탭', folder: null, color: '#22c55e', connected: true }])
  })

  it('takes anything that is not a list, or not an entry, as nothing', () => {
    expect(cleanPeerList(null)).toEqual({ folders: [], sessions: [], tabs: [], agents: [], works: [] })
    expect(cleanPeerList({ folders: 'x', sessions: {}, tabs: [null, 1, { name: 'no id' }], agents: [{ shellId: 'ssh:1', kind: 'claude' }] })).toEqual({ folders: [], sessions: [], tabs: [], agents: [], works: [] })
    expect(cleanPeerList({ sessions: [{ id: 's1', name: { a: 1 } }] }).sessions[0].name).toBe('이름 없음')
  })

  it('takes the work tree as names, safe colours and ids', () => {
    const list = cleanPeerList({
      works: [
        { id: 'w1', name: 'shop', hue: 250, color: 'oklch(66% 0.14 250)', isRepo: true, path: 'D:/secret', worktrees: [{ id: 'w1', name: 'shop', branch: 'main', path: 'D:/secret', runs: [{ id: 'p-1', name: '백엔드', status: 'weird', command: 'secret' }, { id: 'bad id', name: 'x' }] }, { name: 'no id' }] },
        { id: 'w2', name: 'x', hue: 999, color: 'url(evil)', worktrees: 'x' }
      ],
      agents: [{ shellId: 'local:1', kind: 'claude', work: 'w1' }]
    })
    expect(list.works).toEqual([
      { id: 'w1', name: 'shop', hue: 250, color: 'oklch(66% 0.14 250)', isRepo: true, isNested: false, worktrees: [{ id: 'w1', name: 'shop', branch: 'main', runs: [{ id: 'p-1', name: '백엔드', status: 'idle' }] }] },
      { id: 'w2', name: 'x', hue: 0, color: 'oklch(66% 0.14 0)', isRepo: false, isNested: false, worktrees: [] }
    ])
    expect(list.agents[0].work).toBe('w1')
  })

  it('stops at a number of entries the window can draw', () => {
    const sessions = Array.from({ length: 3000 }, (_, i) => ({ id: 's' + i, name: 'n' }))
    expect(cleanPeerList({ sessions }).sessions).toHaveLength(2000)
  })
})
