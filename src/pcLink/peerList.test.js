import { describe, expect, it } from 'vitest'
import { cleanPeerList } from './peerList.js'

describe('the list a linked PC sends', () => {
  it('keeps only the fields the window draws, as short text', () => {
    const list = cleanPeerList({
      folders: [{ id: 'f1', name: '운영', parentId: null, color: '#fff', extra: 'x' }],
      sessions: [{ id: 's1', name: 'x'.repeat(500), folderId: 'f1', folder: '운영', color: 'url(evil)', host: 'secret' }],
      tabs: [{ id: 't1', name: '탭', folder: null, color: '#22c55e', connected: true, inputAllowed: true }]
    })
    expect(list.folders).toEqual([{ id: 'f1', name: '운영', parentId: null }])
    expect(list.sessions).toEqual([{ id: 's1', name: 'x'.repeat(100), folderId: 'f1', folder: '운영', color: null }])
    expect(list.tabs).toEqual([{ id: 't1', name: '탭', folder: null, color: '#22c55e', connected: true }])
  })

  it('takes anything that is not a list, or not an entry, as nothing', () => {
    expect(cleanPeerList(null)).toEqual({ folders: [], sessions: [], tabs: [], agents: [] })
    expect(cleanPeerList({ folders: 'x', sessions: {}, tabs: [null, 1, { name: 'no id' }], agents: [{ shellId: 'ssh:1', kind: 'claude' }] })).toEqual({ folders: [], sessions: [], tabs: [], agents: [] })
    expect(cleanPeerList({ sessions: [{ id: 's1', name: { a: 1 } }] }).sessions[0].name).toBe('이름 없음')
  })

  it('stops at a number of entries the window can draw', () => {
    const sessions = Array.from({ length: 3000 }, (_, i) => ({ id: 's' + i, name: 'n' }))
    expect(cleanPeerList({ sessions }).sessions).toHaveLength(2000)
  })
})
