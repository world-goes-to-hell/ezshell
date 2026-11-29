import { describe, expect, it } from 'vitest'
import type { AgentMessage } from '../types'
import { cursorOf, firstLiveCursor, historyInScope, historyMessageState, historyPartyLabel, mergeMessagePages } from './agentMessagePages'

function message(id: string, sentAt: number, fields: Partial<AgentMessage> = {}): AgentMessage {
  return { id, from: 'a', to: 'b', text: id, sentAt, read: false, ...fields }
}

describe('mergeMessagePages', () => {
  it('keeps one copy per id, the snapshot one, oldest first', () => {
    const live = [message('m3', 30, { read: true }), message('m2', 20, { seenAt: 25 })]
    const older = [message('m2', 20), message('m1', 10)]
    const merged = mergeMessagePages(live, older)
    expect(merged.map(item => item.id)).toEqual(['m1', 'm2', 'm3'])
    expect(merged[1].seenAt).toBe(25)
  })

  it('orders messages sent at the same time by id', () => {
    expect(mergeMessagePages([message('b', 5)], [message('a', 5)]).map(item => item.id)).toEqual(['a', 'b'])
  })

  it('is the snapshot itself without older pages', () => {
    expect(mergeMessagePages([message('m2', 2), message('m1', 1)], []).map(item => item.id)).toEqual(['m1', 'm2'])
  })
})

describe('cursors', () => {
  it('points at the oldest message', () => {
    expect(cursorOf([message('m2', 20), message('m1', 10), message('m3', 30)])).toEqual({ id: 'm1', sentAt: 10 })
    expect(cursorOf([])).toBeNull()
  })

  it('starts after the newest block, not at an older unhandled message', () => {
    const snapshot = [message('waiting', 1), message('m10', 10, { read: true }), message('m11', 11, { read: true }), message('m12', 12)]
    expect(firstLiveCursor(snapshot)).toEqual({ id: 'm10', sentAt: 10 })
  })

  it('starts from the newest when every snapshot message is unhandled', () => {
    expect(firstLiveCursor([message('m1', 1), message('m2', 2)])).toBeNull()
  })
})

describe('history', () => {
  const project = { key: 'c:\\dev\\app', name: 'app' }

  it('belongs to the dialog by its project', () => {
    expect(historyInScope(message('m', 1, { project }), { project: 'c:/dev/app' })).toBe(true)
    expect(historyInScope(message('m', 1, { project }), { project: 'c:/dev/other' })).toBe(false)
    expect(historyInScope(message('m', 1), { project: 'c:/dev/app' })).toBe(false)
  })

  it('belongs to a folder outside the projects when it is inside it', () => {
    expect(historyInScope(message('m', 1, { project }), { folder: 'C:\\dev' })).toBe(true)
    expect(historyInScope(message('m', 1, { project }), { folder: 'C:\\work' })).toBe(false)
  })

  it('belongs to a chosen agent only by its role', () => {
    const sent = message('m', 1, { project, fromRole: 'reviewer', toRole: 'dev' })
    expect(historyInScope(sent, { project: 'c:/dev/app', agent: true, role: 'dev' })).toBe(true)
    expect(historyInScope(sent, { project: 'c:/dev/app', agent: true, role: 'planner' })).toBe(false)
    expect(historyInScope(sent, { project: 'c:/dev/app', agent: true, role: null })).toBe(false)
  })

  it('labels parties by their role then, else the old id', () => {
    expect(historyPartyLabel('claude-1', 'reviewer')).toBe('reviewer')
    expect(historyPartyLabel('claude-1')).toBe('claude-1')
    expect(historyPartyLabel('user')).toBe('나')
  })

  it('keeps the state the message had', () => {
    expect(historyMessageState(message('m', 1, { read: true }))).toBe('answered')
    expect(historyMessageState(message('m', 1, { seenAt: 2 }))).toBe('seen')
    expect(historyMessageState(message('m', 1))).toBe('unread')
  })
})
