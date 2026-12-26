import { describe, expect, it } from 'vitest'
import { addPeerEcho, applyPeerFrame, emptyPeerChat } from './peerChat'

const user = (id: string, time: number, text: string) => ({ id, kind: 'user' as const, time, text })
const answer = (id: string, time: number, text: string) => ({ id, kind: 'assistant' as const, time, text })

describe("a linked PC's chat as this window shows it", () => {
  it('starts over, adds at the end and before, and keeps what a frame does not mention', () => {
    let view = applyPeerFrame(emptyPeerChat(), { reset: true, items: [answer('b', 2000, 'B')], state: 'live', status: 'working', hasOlder: true })
    view = applyPeerFrame(view, { items: [answer('c', 3000, 'C')] })
    view = applyPeerFrame(view, { older: true, items: [answer('a', 1000, 'A')], hasOlder: false })
    expect(view.items.map(item => item.id)).toEqual(['a', 'b', 'c'])
    expect(view).toMatchObject({ state: 'live', status: 'working', hasOlder: false })
    view = applyPeerFrame(view, { status: null })
    expect(view.status).toBeNull()
    expect(view.items).toHaveLength(3)
  })

  it('shows a sent line at once and once, whatever the two PCs\' clocks say', () => {
    // The other PC's clock is far behind this one's
    let view = applyPeerFrame(emptyPeerChat(), { reset: true, items: [answer('a', 1000, '어디까지 할까요?')] })
    view = addPeerEcho(view, '끝까지 해줘')
    expect(view.items[view.items.length - 1]).toMatchObject({ kind: 'user', text: '끝까지 해줘' })
    view = applyPeerFrame(view, { items: [user('u', 5000, '끝까지 해줘')] })
    expect(view.items.map(item => item.id)).toEqual(['a', 'u'])
    expect(view.echoes).toEqual([])
  })

  it('holds a bounded amount of a conversation, the newest of it', () => {
    let view = emptyPeerChat()
    for (let i = 0; i < 120; i++) view = applyPeerFrame(view, { items: [answer(`i${i}`, i, 'x'.repeat(200_000))] })
    expect(view.items.reduce((sum, item) => sum + (item.text?.length ?? 0), 0)).toBeLessThanOrEqual(16_000_000)
    expect(view.items[view.items.length - 1].id).toBe('i119')
  })

  it('counts Claude\'s questions in what it holds', () => {
    const question = { questions: [{ question: 'q', header: '', multiSelect: false, options: [{ label: 'a', description: '', preview: 'p'.repeat(9_000_000) }] }] }
    const item = (id: string) => ({ id, kind: 'tool' as const, time: 1, tool: { name: 'AskUserQuestion', summary: '', input: '', question } })
    const view = applyPeerFrame(emptyPeerChat(), { reset: true, items: [item('tool:1'), item('tool:2')] })
    expect(view.items.map(entry => entry.id)).toEqual(['tool:2'])
  })

  it('keeps the question on screen until the other PC says it went away', () => {
    const approval = { question: '실행할까요?', detail: [], options: [{ key: '1', label: '예' }], selected: '1', signature: 's' }
    let view = applyPeerFrame(emptyPeerChat(), { approval })
    view = applyPeerFrame(view, { status: 'blocked' })
    expect(view.approval).toEqual(approval)
    expect(applyPeerFrame(view, { approval: null }).approval).toBeNull()
  })
})
