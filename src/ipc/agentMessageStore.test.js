import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanSettings, createAgentMessageStore } from './agentMessageStore.js'

// docs/plan/2026-11-29-agent-message-storage.md: messages written encrypted, one file a day, settings for the
// count and the days kept, removal by project, by date and all
const DAY = 24 * 60 * 60 * 1000
const NOW = new Date(2026, 10, 29, 12, 0, 0).getTime()
let dir
const timers = { setTimeout: () => null, clearTimeout: () => {} }
const message = (id, sentAt, extra = {}) => ({ id, from: 'claude-1', to: 'codex-2', text: '본문 ' + id, sentAt, read: false, seenAt: null, runId: 'run-a', ...extra })
const store = (options = {}) => createAgentMessageStore({ dir, now: () => NOW, timers, ...options })

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-message-store-')) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('the agent message store', () => {
  it('writes each day to its own encrypted file and reads it back only with the password', async () => {
    const first = store()
    await first.unlock('secret-1')
    first.put(message('m1', NOW, { project: { key: 'c:\\work\\shop', name: 'shop' }, fromRole: '개발A' }))
    first.put(message('m2', NOW - DAY))
    await first.flush()
    const files = fs.readdirSync(dir).filter(name => name.endsWith('.enc')).sort()
    expect(files).toEqual(['2026-11-28.enc', '2026-11-29.enc'])
    for (const name of files) expect(fs.readFileSync(path.join(dir, name), 'utf8')).not.toContain('본문')

    const again = store()
    await again.unlock('secret-1')
    expect(again.history().messages.map(item => item.id)).toEqual(['m1', 'm2'])
    expect(again.history().messages[0]).toMatchObject({ fromRole: '개발A', project: { name: 'shop' } })
    const wrong = store()
    await wrong.unlock('other-password')
    expect(wrong.stats()).toMatchObject({ count: 0, loaded: true })
  })

  it('keeps writes made while locked in memory and adds them to the file after the unlock', async () => {
    const first = store()
    await first.unlock('secret-1')
    first.put(message('old', NOW - 1000))
    await first.flush()
    first.lock()
    first.put(message('new', NOW))
    await first.flush()
    expect(createAgentMessageStore({ dir, now: () => NOW, timers }).stats().count).toBe(0)
    await first.unlock('secret-1')
    await first.flush()
    const reread = store()
    await reread.unlock('secret-1')
    expect(reread.history().messages.map(item => item.id)).toEqual(['new', 'old'])
  })

  it('drops nothing it was told to keep when over the count or past the days kept', async () => {
    const kept = store()
    kept.setSettings({ limit: 100, retentionDays: 30 })
    await kept.unlock('secret-1')
    for (let index = 0; index < 105; index++) kept.put(message('m' + index, NOW - (105 - index) * 1000))
    kept.put(message('ancient', NOW - 40 * DAY))
    kept.put(message('ancient-unread', NOW - 41 * DAY))
    const removed = kept.prune(id => id === 'ancient-unread' || id === 'm0')
    expect(removed).toBe(7)
    const ids = new Set(kept.history({ limit: 500 }).messages.map(item => item.id))
    expect(ids.size).toBe(100)
    expect(ids.has('ancient-unread') && ids.has('m0')).toBe(true)
    expect(ids.has('ancient') || ids.has('m1') || ids.has('m6')).toBe(false)
    expect(ids.has('m7')).toBe(true)
  })

  it('removes by project, before a date and all, and counts first', async () => {
    const shop = { key: 'c:\\work\\shop', name: 'shop' }
    const blog = { key: 'c:\\work\\blog', name: 'blog' }
    const kept = store()
    await kept.unlock('secret-1')
    kept.put(message('a', NOW - 3 * DAY, { project: shop }))
    kept.put(message('b', NOW - DAY, { project: shop }))
    kept.put(message('c', NOW, { project: blog }))
    expect(kept.stats().projects).toEqual([{ key: blog.key, name: 'blog', count: 1 }, { key: shop.key, name: 'shop', count: 2 }])
    expect(kept.count({ project: shop.key })).toBe(2)
    expect(kept.count({ before: NOW - 2 * DAY })).toBe(1)
    expect(kept.remove({ before: NOW - 2 * DAY })).toBe(1)
    expect(kept.remove({ project: shop.key })).toBe(1)
    await kept.flush()
    expect(fs.existsSync(path.join(dir, '2026-11-26.enc'))).toBe(false)
    expect(kept.remove({ all: true }, id => id === 'c')).toBe(0)
    expect(kept.remove({ all: true })).toBe(1)
    await kept.flush()
    expect(fs.readdirSync(dir).filter(name => name.endsWith('.enc'))).toEqual([])
  })

  it('pages earlier messages without this run, and searches roles, projects and text', async () => {
    const kept = store()
    await kept.unlock('secret-1')
    for (let index = 0; index < 5; index++) kept.put(message('m' + index, NOW - index * 1000, index === 3 ? { toRole: '리뷰어' } : {}))
    const live = new Set(['m0'])
    const first = kept.history({ limit: 2, live })
    expect(first).toMatchObject({ more: true })
    expect(first.messages.map(item => item.id)).toEqual(['m1', 'm2'])
    const last = first.messages.at(-1)
    expect(kept.history({ limit: 2, live, before: { sentAt: last.sentAt, id: last.id } }).messages.map(item => item.id)).toEqual(['m3', 'm4'])
    expect(kept.history({ search: '리뷰' }).messages.map(item => item.id)).toEqual(['m3'])
  })

  // Review 2026-11-29: a lock while this run's key was still being derived wrote today with only its new message
  it('never writes a day it holds only part of, when the lock comes while the key is still being made', async () => {
    const first = store()
    await first.unlock('secret-1')
    first.put(message('m1', NOW))
    await first.flush()
    const second = store()
    await second.unlock('secret-1')
    second.put(message('m0', NOW - DAY))
    void second.flush()
    second.lock()
    second.put(message('m2', NOW + 1000))
    await new Promise(resolve => setTimeout(resolve, 400))
    await second.unlock('secret-1')
    await second.flush()
    const reread = store()
    await reread.unlock('secret-1')
    expect(reread.history().messages.map(item => item.id)).toEqual(['m2', 'm1', 'm0'])
  })

  it('moves a day it cannot read aside before writing that day, and keeps the first day and project of a message', async () => {
    fs.writeFileSync(path.join(dir, '2026-11-29.enc'), 'damaged')
    const kept = store()
    await kept.unlock('secret-1')
    kept.put(message('m1', NOW, { project: { key: 'c:\\work\\shop', name: 'shop' } }))
    kept.put(message('m1', NOW, { project: { key: 'c:\\work\\blog', name: 'blog' }, seenAt: NOW + 5, day: '2026-01-01' }))
    await kept.flush()
    expect(fs.readdirSync(dir).some(name => name.startsWith('2026-11-29.enc.unreadable-'))).toBe(true)
    const reread = store()
    await reread.unlock('secret-1')
    expect(reread.history().messages[0]).toMatchObject({ id: 'm1', seenAt: NOW + 5, project: { name: 'shop' }, day: '2026-11-29' })
  })

  it('writes at once when quitting, without waiting for a key', async () => {
    const kept = store()
    await kept.unlock('secret-1')
    kept.put(message('m1', NOW))
    kept.flushNow()
    const reread = store()
    await reread.unlock('secret-1')
    expect(reread.stats().count).toBe(1)
  })

  it('keeps settings in range and forgets every file when the password is reset', async () => {
    expect(cleanSettings({ limit: 5, retentionDays: -3 })).toEqual({ limit: 100, retentionDays: 1 })
    expect(cleanSettings({ limit: 10 ** 9, retentionDays: 0 })).toEqual({ limit: 100000, retentionDays: 0 })
    expect(cleanSettings('broken')).toEqual({ limit: 5000, retentionDays: 30 })
    const kept = store()
    await kept.unlock('secret-1')
    kept.put(message('m1', NOW))
    await kept.flush()
    kept.discardAll()
    expect(fs.readdirSync(dir).filter(name => name.endsWith('.enc'))).toEqual([])
    expect(kept.stats().count).toBe(0)
  })
})
