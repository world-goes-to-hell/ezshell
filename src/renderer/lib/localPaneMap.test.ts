import { describe, expect, it } from 'vitest'
import type { TerminalInfo } from '../stores/terminalStore'
import { localPaneMap } from './localPaneMap'
import type { SplitNode } from './splitTree'

const tab = (info: Partial<TerminalInfo>) => info as TerminalInfo

describe('where each local shell sits, for the quick work picker', () => {
  it('gives each local tab its panes as fractions of the tab, the main pane holding the tab shell', () => {
    const tree: SplitNode = {
      kind: 'split', axis: 'row', ratio: 0.6,
      first: { kind: 'pane', pane: 'main' },
      second: { kind: 'split', axis: 'col', ratio: 1 / 3, first: { kind: 'pane', pane: 'split-1' }, second: { kind: 'vacant', pane: 'split-2' } }
    }
    const terminals = new Map<string, TerminalInfo>([
      ['local:1', tab({ title: '터미널 1', local: { shell: 'pwsh', shellId: 'local:4' }, splitTree: tree })],
      ['ssh-1', tab({ title: 'web-01' })],
      ['local:2', tab({ title: '터미널 2', local: { shell: 'pwsh' } })]
    ])
    const shells: Record<string, string> = { 'local:1/split-1': 'local:7' }
    expect(localPaneMap(terminals, (tabId, pane) => shells[`${tabId}/${pane}`])).toEqual([
      { title: '터미널 1', panes: [
        { shellId: 'local:4', x: 0, y: 0, w: 0.6, h: 1 },
        { shellId: 'local:7', x: 0.6, y: 0, w: 0.4, h: 0.3333 }
      ] },
      { title: '터미널 2', panes: [{ shellId: 'local:2', x: 0, y: 0, w: 1, h: 1 }] }
    ])
  })
})
