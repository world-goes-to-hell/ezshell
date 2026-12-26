import { describe, expect, it } from 'vitest'
import path from 'path'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const { cleanWorkSnapshot, shareWorks } = require('./workTree.js')

const root = path.resolve('/work/shop')
const linked = path.resolve('/work/shop-fix')
const nested = path.join(root, 'web')
const keyOf = (folder) => `key-${path.basename(folder)}`
const snapshot = [
  { name: 'shop', hue: 250, color: 'oklch(66% 0.14 250)', isRepo: true, worktrees: [{ path: root, branch: 'main' }, { path: linked, branch: 'fix/cart' }] },
  { name: 'web', hue: 20, color: '#aa3300', isRepo: false, worktrees: [{ path: nested, branch: null }] }
]
const agent = (shellId) => ({ shellId, kind: 'claude', name: 'Claude Code' })

describe('the work tree a linked PC is shown', () => {
  it('carries names, colours, branches and opaque ids, never a path', () => {
    const shared = shareWorks({ projects: cleanWorkSnapshot(snapshot), agents: [], cwdOf: () => null, keyOf })

    expect(shared.works).toEqual([
      { id: 'key-shop', name: 'shop', hue: 250, color: 'oklch(66% 0.14 250)', isRepo: true, isNested: false, worktrees: [{ id: 'key-shop', name: 'shop', branch: 'main' }, { id: 'key-shop-fix', name: 'shop-fix', branch: 'fix/cart' }] },
      { id: 'key-web', name: 'web', hue: 20, color: '#aa3300', isRepo: false, isNested: false, worktrees: [{ id: 'key-web', name: 'web', branch: null }] }
    ])
    expect(JSON.stringify(shared)).not.toContain(JSON.stringify(path.dirname(root)).slice(1, -1))
  })

  it('puts an agent in the deepest work folder holding the folder its shell started in', () => {
    const cwds = { 'local:1': path.join(root, 'src'), 'local:2': path.join(nested, 'pages'), 'local:3': path.resolve('/elsewhere'), 'local:4': `${root}-other` }

    const shared = shareWorks({ projects: cleanWorkSnapshot(snapshot), agents: Object.keys(cwds).map(agent), cwdOf: (id) => cwds[id], keyOf })

    expect(shared.agents.map((entry) => entry.work)).toEqual(['key-shop', 'key-web', null, null])
  })

  it('takes only text and safe colours from the window', () => {
    const cleaned = cleanWorkSnapshot([
      { name: 'a\u0000b', hue: 'red', color: 'url(https://example.test/x)', worktrees: [{ path: root, branch: 7 }, { path: 'relative' }, null] },
      { name: 'no folders', worktrees: [] },
      null,
      'text'
    ])

    expect(cleaned).toEqual([{ name: 'a b', hue: 0, color: 'oklch(66% 0.14 0)', isRepo: false, isNested: false, worktrees: [{ path: root, branch: null }] }])
    expect(cleanWorkSnapshot({ not: 'a list' })).toEqual([])
  })
})
