import { describe, expect, it } from 'vitest'
import { workSnapshot } from './pcLinkWorks'

const node = (folder: string, extra: object = {}) => ({ folder, name: folder.split('/').pop()!, worktrees: [{ path: folder, branch: 'main' }], ...extra })
const colorOf = (key: string) => ({ hue: key.endsWith('web') ? 20 : 250, css: key.endsWith('web') ? '#aa3300' : '#3355ff' })

describe('the work tree this PC tells a linked PC about', () => {
  it('lists each work with its colour, and its nested repositories right after it', () => {
    const nested = { 'd:/work/shop': { repositories: [{ path: 'D:/work/shop/web', branch: 'dev' }, { path: 'D:/work/shop/old', branch: 'x' }] } }

    const snapshot = workSnapshot([node('D:/work/shop', { isFolder: true }), node('D:/work/api')], colorOf, nested, new Set(['d:/work/shop/old']))

    expect(snapshot).toEqual([
      { name: 'shop', hue: 250, color: '#3355ff', isRepo: false, isNested: false, worktrees: [{ path: 'D:/work/shop', branch: 'main' }] },
      { name: 'web', hue: 20, color: '#aa3300', isRepo: true, isNested: true, worktrees: [{ path: 'D:/work/shop/web', branch: 'dev' }] },
      { name: 'api', hue: 250, color: '#3355ff', isRepo: true, isNested: false, worktrees: [{ path: 'D:/work/api', branch: 'main' }] }
    ])
  })
})
