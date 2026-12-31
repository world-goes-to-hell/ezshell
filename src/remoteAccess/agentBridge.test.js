import { describe, it, expect, vi } from 'vitest'
import path from 'node:path'
import { createAgentBridge, agentName, folderNameOf, phoneText, ANSWER_ARM_MS, MAX_CHATS_PER_DEVICE } from './agentBridge.js'

function setup({ kind = 'claude', status = 'idle', approval = null, shellCount = 1, projects, isStarting, images } = {}) {
  let clock = 1_000
  const state = { kind, status, agentId: `${kind}-3`, sessionId: 'session-1', approval, exited: false }
  const ids = Array.from({ length: shellCount }, (_, index) => `local:${index + 1}`)
  const local = {
    list: () => ids.map(id => ({ id, cwd: 'D:\\work\\app', exited: state.exited, agent: state.kind })),
    agentOf: (id) => (ids.includes(id) && state.kind ? { kind: state.kind, status: state.status, sessionId: state.sessionId, cwd: 'D:\\work\\app' } : null),
    chatAgentId: (id) => (ids.includes(id) ? state.agentId : null),
    approvalOf: () => state.approval,
    chatSend: vi.fn(async () => ({ ok: true })),
    answerApproval: vi.fn(async () => ({ ok: true })),
    interruptAgent: vi.fn(() => true)
  }
  const frames = new Map()
  const chats = {
    open: vi.fn((shellId, { viewer, onFrame }) => { frames.set(viewer, onFrame); return { ok: true } }),
    older: vi.fn(async () => {}),
    close: vi.fn((shellId, viewer) => frames.delete(viewer)),
    closeViewer: vi.fn((viewer) => frames.delete(viewer)),
    isOpen: (shellId, viewer) => frames.has(viewer)
  }
  const flags = { enabled: true, locked: false }
  const bridge = createAgentBridge({
    shells: () => local,
    chats,
    agents: () => [{ id: state.agentId, active: true, role: '리뷰어', cwd: 'D:\\work\\app' }],
    projects,
    isStarting,
    images: images && (() => images),
    wait: async () => {},
    isLocked: () => flags.locked,
    isEnabled: () => flags.enabled,
    now: () => clock
  })
  return { bridge, local, chats, frames, state, flags, tick: (ms) => { clock += ms } }
}

describe('agentBridge helpers', () => {
  it('names an agent like the PC and sends only the folder name', () => {
    expect(agentName('codex', 'codex-9')).toBe('Codex 9')
    expect(agentName('claude', null)).toBe('Claude Code')
    expect(folderNameOf('D:\\work\\ezshell\\')).toBe('ezshell')
    expect(folderNameOf('/home/me/app')).toBe('app')
    expect(folderNameOf('')).toBeNull()
  })

  it('refuses slash commands, Claude\'s shell mode and control characters from a phone', () => {
    expect(phoneText('  /clear').error).toBeTruthy()
    expect(phoneText('!rm -rf /').error).toBeTruthy()
    expect(phoneText('hi\x1b[201~').error).toBeTruthy()
    expect(phoneText('어떻게 됐어?').text).toBe('어떻게 됐어?')
  })
})

/** The picture store main has (localTerminalClipboard): files it made, and the ones thrown away */
function fakeImages() {
  const stored = []
  const discarded = []
  const bitmap = { getSize: () => ({ width: 1, height: 1 }), toPNG: () => Buffer.from('p'), resize: () => bitmap }
  return {
    stored,
    discarded,
    decodeImageBytes: async (data) => { if (data.includes('broken')) throw new Error('이미지를 읽지 못했습니다.'); return bitmap },
    storeImage: () => (stored.push(`C:/tmp/${stored.length + 1}.png`), stored.at(-1)),
    discardImage: (file) => discarded.push(file)
  }
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])

describe('pictures sent from a linked PC', () => {
  it('stores what is a picture and sends it the way the PC\'s chat does, with or without words', async () => {
    const images = fakeImages()
    const { bridge, local } = setup({ images })
    bridge.open('v1', 'local:1', () => {})
    const first = await bridge.attachImage('v1', 'local:1', PNG)
    expect(first).toMatchObject({ ok: true, imageId: expect.stringMatching(/^[0-9a-f-]{36}$/) })
    expect(await bridge.send('v1', 'local:1', '이거 봐줘', [first.imageId])).toEqual({ ok: true })
    expect(local.chatSend.mock.calls[0].slice(0, 3)).toEqual(['local:1', 'C:/tmp/1.png\n\n이거 봐줘', { count: 1, text: '이거 봐줘' }])
    const second = await bridge.attachImage('v1', 'local:1', PNG)
    expect(await bridge.send('v1', 'local:1', '', [second.imageId])).toEqual({ ok: true })
    expect(local.chatSend.mock.calls[1][1]).toBe('C:/tmp/2.png')
    // Sent: its id is spent, and the file stays for the agent to open
    expect((await bridge.send('v1', 'local:1', '다시', [second.imageId])).ok).toBe(false)
    expect(images.discarded).toEqual([])
  })

  it('takes only PNG and JPEG of a size a person sends, and no command with them', async () => {
    const images = fakeImages()
    const { bridge, local } = setup({ images })
    bridge.open('v1', 'local:1', () => {})
    for (const bytes of [Buffer.from('#!/bin/sh'), Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]), Buffer.concat([PNG, Buffer.from('broken')]), 'x', null]) {
      expect((await bridge.attachImage('v1', 'local:1', bytes)).ok).toBe(false)
    }
    expect(images.stored).toEqual([])
    const { imageId } = await bridge.attachImage('v1', 'local:1', PNG)
    for (const text of ['/clear', '!del *', 5]) expect((await bridge.send('v1', 'local:1', text, [imageId])).ok).toBe(false)
    for (const ids of ['x', [5], [imageId, imageId], ['00000000-0000-0000-0000-000000000000']]) expect((await bridge.send('v1', 'local:1', 'hi', ids)).ok).toBe(false)
    expect(local.chatSend).not.toHaveBeenCalled()
  })

  it('keeps one chat\'s pictures from another, and throws them away with the chat', async () => {
    const images = fakeImages()
    const { bridge, local } = setup({ images, shellCount: 2 })
    bridge.open('v1', 'local:1', () => {})
    bridge.open('v1', 'local:2', () => {})
    bridge.open('v2', 'local:1', () => {})
    const { imageId } = await bridge.attachImage('v1', 'local:1', PNG)
    expect((await bridge.send('v1', 'local:2', 'hi', [imageId])).ok).toBe(false)
    expect((await bridge.send('v2', 'local:1', 'hi', [imageId])).ok).toBe(false)
    bridge.close('v1', 'local:1')
    expect(images.discarded).toEqual(['C:/tmp/1.png'])
    await bridge.attachImage('v2', 'local:1', PNG)
    bridge.closeViewer('v2')
    expect(images.discarded).toEqual(['C:/tmp/1.png', 'C:/tmp/2.png'])
    expect(local.chatSend).not.toHaveBeenCalled()
  })

  it('takes no picture for a chat that is not open, or without a place to keep it', async () => {
    const { bridge } = setup({ images: fakeImages() })
    expect((await bridge.attachImage('v1', 'local:1', PNG)).ok).toBe(false)
    const phone = setup()
    phone.bridge.open('v1', 'local:1', () => {})
    expect((await phone.bridge.attachImage('v1', 'local:1', PNG)).ok).toBe(false)
  })
})

describe('createAgentBridge', () => {
  it('waits for a CLI that was just started to draw its input, and for no other', async () => {
    let isStarting = true
    const { bridge, local, state } = setup({ isStarting: () => isStarting })
    bridge.open('v1', 'local:1', () => {})
    const notYet = { ok: false, reason: 'no-composer' }
    local.chatSend.mockResolvedValueOnce(notYet).mockResolvedValueOnce(notYet)
    expect(await bridge.send('v1', 'local:1', 'hi')).toEqual({ ok: true })
    expect(local.chatSend).toHaveBeenCalledTimes(3)
    isStarting = false
    local.chatSend.mockClear().mockResolvedValueOnce(notYet)
    expect(await bridge.send('v1', 'local:1', 'hi')).toMatchObject({ ok: false, reason: 'no-composer' })
    expect(local.chatSend).toHaveBeenCalledTimes(1)
    // Another agent meanwhile: nothing more is sent to it
    isStarting = true
    local.chatSend.mockClear().mockImplementation(async () => { state.agentId = 'claude-9'; return notYet })
    expect((await bridge.send('v1', 'local:1', 'hi')).ok).toBe(false)
    expect(local.chatSend).toHaveBeenCalledTimes(1)
  })

  it('lists the agents with their role, status and folder name, and nothing while off or locked', () => {
    const { bridge, flags, state } = setup({ status: 'working' })
    expect(bridge.list()).toEqual([{ shellId: 'local:1', agentId: 'claude-3', kind: 'claude', name: 'Claude Code 3', role: '리뷰어', status: 'working',
      folderName: 'app', project: { id: expect.stringMatching(/^[\w-]{43}$/), name: 'app' }, waitingApproval: false }])
    state.approval = { signature: 's' }
    expect(bridge.list()[0].waitingApproval).toBe(true)
    flags.enabled = false
    expect(bridge.list()).toEqual([])
    flags.enabled = true
    flags.locked = true
    expect(bridge.list()).toEqual([])
  })

  it('groups a registered project with its linked worktree and uses the deepest matching project', () => {
    const root = path.resolve('projects', 'app')
    const worktree = path.resolve('projects', 'app-feature')
    const nested = path.join(root, 'nested')
    const other = path.resolve('other', 'app')
    const { local, bridge } = setup({
      shellCount: 4,
      projects: () => [
        { key: root, name: 'app', worktrees: [root, worktree] },
        { key: nested, name: 'nested', worktrees: [nested] }
      ]
    })
    const originalList = local.list
    local.list = () => originalList().map((entry, index) => ({
      ...entry, cwd: [root, path.join(worktree, 'src'), nested, other][index]
    }))
    const projects = bridge.list().map(row => row.project)
    expect(projects.map(project => project.name)).toEqual(['app', 'app', 'nested', 'app'])
    expect(projects[0]).toEqual(projects[1])
    expect(projects[0].id).not.toBe(projects[3].id)
    expect(bridge.list().map(row => row.project)).toEqual(projects)
  })

  it('sends a line through chatSend only for the chat the device opened, with the same agent', async () => {
    const { bridge, local, state } = setup()
    expect(await bridge.send('v1', 'local:1', 'hi')).toMatchObject({ ok: false })
    expect(bridge.open('v1', 'local:1', vi.fn())).toEqual({ ok: true })
    expect(await bridge.send('v1', 'local:1', 'hi')).toEqual({ ok: true })
    expect(local.chatSend).toHaveBeenCalledWith('local:1', 'hi', undefined, undefined, expect.any(Function))
    expect(await bridge.send('v1', 'local:1', '/compact')).toMatchObject({ ok: false })
    // Another agent took the shell: refused
    state.agentId = 'claude-4'
    expect(await bridge.send('v1', 'local:1', 'hi')).toMatchObject({ ok: false, error: expect.stringContaining('바뀌었습니다') })
    expect(local.chatSend).toHaveBeenCalledTimes(1)
  })

  it('refuses a shell id that is not an open local shell', async () => {
    const { bridge, state } = setup()
    expect(bridge.open('v1', 'local:9', vi.fn())).toMatchObject({ ok: false })
    expect(bridge.open('v1', '../x', vi.fn())).toMatchObject({ ok: false })
    bridge.open('v1', 'local:1', vi.fn())
    state.exited = true
    expect(await bridge.send('v1', 'local:1', 'hi')).toMatchObject({ ok: false })
  })

  it('answers only the prompt this device was sent, and not in its first moment', async () => {
    const approval = { signature: 'sig', options: [{ key: '1', label: 'Yes' }] }
    const { bridge, local, frames, tick } = setup({ approval })
    bridge.open('v1', 'local:1', vi.fn())
    expect(await bridge.answer('v1', 'local:1', '1', 'sig')).toMatchObject({ ok: false })
    frames.get('v1')({ shellId: 'local:1', approval })
    expect(await bridge.answer('v1', 'local:1', '1', 'sig')).toMatchObject({ ok: false, error: expect.stringContaining('확인한 뒤') })
    tick(ANSWER_ARM_MS)
    expect(await bridge.answer('v1', 'local:1', '1', 'other')).toMatchObject({ ok: false })
    expect(await bridge.answer('v1', 'local:1', 'x', 'sig')).toMatchObject({ ok: false })
    expect(await bridge.answer('v1', 'local:1', '1', 'sig')).toEqual({ ok: true })
    expect(local.answerApproval).toHaveBeenCalledTimes(1)
    // The prompt went away: nothing to answer
    frames.get('v1')({ shellId: 'local:1', approval: null })
    tick(ANSWER_ARM_MS)
    expect(await bridge.answer('v1', 'local:1', '1', 'sig')).toMatchObject({ ok: false })
  })

  it.each(['Yes, and don’t ask again', 'Always allow', 'Allow for this session', '이 세션에서는 다시 묻지 않음', '계속 허용'])
    ('blocks a standing approval from a phone (%s)', async label => {
      const approval = { signature: 'sig', options: [{ key: '1', label: 'Yes' }, { key: '2', label }] }
      const { bridge, local, frames, tick } = setup({ approval })
      const onFrame = vi.fn()
      bridge.open('v1', 'local:1', onFrame)
      frames.get('v1')({ shellId: 'local:1', approval })
      expect(onFrame).toHaveBeenCalledWith({ shellId: 'local:1', approval: { signature: 'sig', options: [
        { key: '1', label: 'Yes' }, { key: '2', label, phoneBlocked: true }
      ] } })
      expect(approval.options[1]).toEqual({ key: '2', label })
      tick(ANSWER_ARM_MS)
      expect(await bridge.answer('v1', 'local:1', '2', 'sig')).toEqual({ ok: false, error: bridge.ERRORS.standing })
      expect(local.answerApproval).not.toHaveBeenCalled()
      expect(await bridge.answer('v1', 'local:1', '1', 'sig')).toEqual({ ok: true })
    })

  it.each([
    'Yes, and allow this host in the future', 'Yes, and allow this host for this conversation', 'Yes, and use auto mode',
    'Yes, and switch to auto mode', 'Yes, auto-accept edits', 'Yes, allow external imports', 'Yes, and bypass permissions',
    'Use this and all future MCP servers in this project', 'Yes, allow all edits during this session (shift+tab)',
    'Yes, I trust this folder', 'Yes, something a later version adds'
  ])('lets a phone pick only choices known to grant this one request (not %s)', async label => {
    const approval = { signature: 'sig', options: [{ key: '1', label: 'Yes' }, { key: '2', label }] }
    const { bridge, local, frames, tick } = setup({ approval })
    bridge.open('v1', 'local:1', vi.fn())
    frames.get('v1')({ shellId: 'local:1', approval })
    tick(ANSWER_ARM_MS)
    expect(await bridge.answer('v1', 'local:1', '2', 'sig')).toEqual({ ok: false, error: bridge.ERRORS.standing })
    expect(local.answerApproval).not.toHaveBeenCalled()
  })

  it.each([
    'Yes', 'Yes, proceed (y)', 'Yes, just this once', 'Yes, manually approve edits', 'Allow', 'Allow once', '예',
    'No', 'No, and tell Claude what to do differently (esc)', 'No, keep planning', 'Cancel', 'Not now'
  ])('lets a phone pick a one-time choice or a refusal (%s)', async label => {
    const approval = { signature: 'sig', options: [{ key: '1', label }, { key: '2', label: 'No' }] }
    const { bridge, frames, tick } = setup({ approval })
    bridge.open('v1', 'local:1', vi.fn())
    frames.get('v1')({ shellId: 'local:1', approval })
    tick(ANSWER_ARM_MS)
    expect(await bridge.answer('v1', 'local:1', '1', 'sig')).toEqual({ ok: true })
  })

  it.each([{ agentId: 'claude-4' }, { kind: 'codex' }, { sessionId: 'session-2' }, { sessionId: null }])
    ('closes a device chat before forwarding the replacement frame (%o)', changed => {
      const { bridge, chats, state, frames } = setup()
      const onFrame = vi.fn()
      const onClosed = vi.fn()
      expect(bridge.open('v1', 'local:1', onFrame, onClosed)).toEqual({ ok: true })
      const deliver = frames.get('v1')
      deliver({ shellId: 'local:1', state: 'live' })
      Object.assign(state, changed)
      deliver({ shellId: 'local:1', reset: true })
      deliver({ shellId: 'local:1', items: [] })
      expect(onFrame).toHaveBeenCalledTimes(1)
      expect(chats.close).toHaveBeenCalledWith('local:1', 'v1')
      expect(onClosed).toHaveBeenCalledExactlyOnceWith(bridge.ERRORS.changed)
    })

  it('limits the number of chats per device and frees a slot on close', () => {
    const { bridge } = setup({ shellCount: 5 })
    for (let index = 1; index <= MAX_CHATS_PER_DEVICE; index++) {
      expect(bridge.open('v1', `local:${index}`, vi.fn())).toEqual({ ok: true })
    }
    expect(bridge.open('v1', 'local:5', vi.fn())).toEqual({ ok: false, error: bridge.ERRORS.tooMany })
    expect(bridge.open('v2', 'local:5', vi.fn())).toEqual({ ok: true })
    bridge.close('v1', 'local:1')
    expect(bridge.open('v1', 'local:5', vi.fn())).toEqual({ ok: true })
  })

  it('binds the first real conversation id and drops frames after access is disabled', async () => {
    const { bridge, local, state, frames, flags } = setup()
    state.sessionId = null
    const onFrame = vi.fn()
    const onClosed = vi.fn()
    bridge.open('v1', 'local:1', onFrame, onClosed)
    state.sessionId = 'identified'
    expect(await bridge.send('v1', 'local:1', 'hello')).toEqual({ ok: true })
    const guard = local.chatSend.mock.calls[0][4]
    state.sessionId = 'changed'
    expect(guard()).toBe(false)
    state.sessionId = 'identified'
    flags.enabled = false
    frames.get('v1')({ shellId: 'local:1', reset: true })
    expect(onFrame).not.toHaveBeenCalled()
    expect(onClosed).toHaveBeenCalledExactlyOnceWith(bridge.ERRORS.off)
  })

  it('keeps Antigravity to plain text while idle, and stopping to the PC terminal', async () => {
    const { bridge, local, state } = setup({ kind: 'antigravity' })
    bridge.open('v1', 'local:1', vi.fn())
    expect(await bridge.send('v1', 'local:1', 'hi')).toEqual({ ok: true })
    state.status = 'working'
    expect(await bridge.send('v1', 'local:1', 'hi')).toMatchObject({ ok: false, reason: 'busy' })
    expect(bridge.interrupt('v1', 'local:1')).toMatchObject({ ok: false })
    expect(local.interruptAgent).not.toHaveBeenCalled()
  })

  it('stops a turn for a Claude or Codex chat, and lets go of a device\'s chats when it leaves', () => {
    const { bridge, local, chats } = setup({ kind: 'codex' })
    bridge.open('v1', 'local:1', vi.fn())
    expect(bridge.interrupt('v1', 'local:1')).toEqual({ ok: true })
    expect(local.interruptAgent).toHaveBeenCalledWith('local:1')
    bridge.closeViewer('v1')
    expect(chats.closeViewer).toHaveBeenCalledWith('v1')
    expect(bridge.interrupt('v1', 'local:1')).toMatchObject({ ok: false })
  })
})

describe('answering agy from a phone or a linked PC', () => {
  const options = ['Yes, run command', "Yes, and always allow in this conversation for commands that start with 'git'", 'No, cancel', 'No, and always deny (Persist to settings.json)']
    .map((label, at) => ({ key: String(at + 1), label }))
  const approval = { question: 'Run this command?', detail: ['git status'], options, selected: '1', signature: '0:run' }

  it('takes this one request, and leaves standing grants to the PC', async () => {
    const { bridge, local, frames, tick } = setup({ kind: 'antigravity', status: 'blocked', approval })
    const onFrame = vi.fn()
    bridge.open('v1', 'local:1', onFrame)
    frames.get('v1')({ approval })
    expect(onFrame.mock.calls[0][0].approval.options.map(option => option.phoneBlocked === true)).toEqual([false, true, false, true])
    expect((await bridge.answer('v1', 'local:1', '1', '0:run')).ok).toBe(false)
    tick(ANSWER_ARM_MS)
    expect((await bridge.answer('v1', 'local:1', '2', '0:run')).ok).toBe(false)
    expect((await bridge.answer('v1', 'local:1', '1', '0:other')).ok).toBe(false)
    expect(local.answerApproval).not.toHaveBeenCalled()
    expect(await bridge.answer('v1', 'local:1', '1', '0:run')).toEqual({ ok: true })
    expect(local.answerApproval).toHaveBeenCalledExactlyOnceWith('local:1', '1', '0:run')
  })

  it('only refuses a request that shows in part', async () => {
    const { bridge, local, frames, tick } = setup({ kind: 'antigravity', status: 'blocked', approval })
    const onFrame = vi.fn()
    bridge.open('v1', 'local:1', onFrame)
    frames.get('v1')({ approval: { ...approval, partial: true } })
    expect(onFrame.mock.calls[0][0].approval.options.map(option => option.phoneBlocked === true)).toEqual([true, true, false, true])
    tick(ANSWER_ARM_MS)
    expect(await bridge.answer('v1', 'local:1', '1', '0:run')).toEqual({ ok: false, error: bridge.ERRORS.unseen })
    expect(await bridge.answer('v1', 'local:1', '3', '0:run')).toEqual({ ok: true })
    expect(local.answerApproval).toHaveBeenCalledOnce()
  })
})

describe('answering Claude\'s question screen from a linked PC', () => {
  const questions = [
    { question: '어떤 색으로 할까요?', header: '색', multiSelect: false, options: [{ label: 'Red' }, { label: 'Green' }] }
  ]
  const asked = { question: '어떤 색으로 할까요?', detail: [], options: [], selected: null, signature: 'q', usesTerminalInput: true }
  const picked = [{ picks: [1] }]

  function open({ approval = asked, kind = 'claude', pending = { questions }, result = { ok: true } } = {}) {
    const context = setup({ kind, approval })
    context.local.answerQuestions = vi.fn(async () => result)
    context.chats.pendingQuestion = vi.fn(() => pending)
    context.bridge.open('pc', 'local:1', () => {})
    context.frames.get('pc')({ approval })
    context.tick(ANSWER_ARM_MS)
    return context
  }
  const answer = (context, itemId = 'tool:toolu_1', answers = picked) => context.bridge.answerQuestions('pc', 'local:1', itemId, answers)

  it.each(['claude', 'antigravity'])('gives the questions of this PC\'s own transcript and the checked choices to the shell (%s)', async kind => {
    const context = open({ kind })
    expect(await answer(context)).toEqual({ ok: true })
    expect(context.chats.pendingQuestion).toHaveBeenCalledWith('local:1', 'tool:toolu_1', 'pc')
    expect(context.local.answerQuestions).toHaveBeenCalledWith('local:1', questions, [{ picks: [1], other: null }], { canPress: expect.any(Function) })
  })

  it('counts the moment from when the prompt was first shown, not from each update of its text', async () => {
    const context = open()
    context.frames.get('pc')({ approval: { ...asked, detail: ['1:31'] } })
    expect(await answer(context)).toEqual({ ok: true })
    context.frames.get('pc')({ approval: { ...asked, signature: 'next' } })
    expect((await answer(context)).error).toBe(context.bridge.ERRORS.tooSoon)
  })

  it('answers only a question screen it was shown, after a moment', async () => {
    const numbered = open({ approval: { signature: 'n', options: [{ key: '1', label: 'Yes' }] } })
    expect((await answer(numbered)).ok).toBe(false)
    expect(numbered.local.answerQuestions).not.toHaveBeenCalled()

    const soon = setup({ approval: asked })
    soon.local.answerQuestions = vi.fn(async () => ({ ok: true }))
    soon.chats.pendingQuestion = () => ({ questions })
    soon.bridge.open('pc', 'local:1', () => {})
    expect((await answer(soon)).ok).toBe(false)
    soon.frames.get('pc')({ approval: asked })
    expect((await answer(soon)).error).toBe(soon.bridge.ERRORS.tooSoon)
    expect((await soon.bridge.answerQuestions('other', 'local:1', 'tool:toolu_1', picked)).ok).toBe(false)
    expect(soon.local.answerQuestions).not.toHaveBeenCalled()
  })

  it.each([
    ['another agent', { kind: 'codex' }],
    ['an answered question', { pending: null }]
  ])('refuses %s', async (_, options) => {
    const context = open(options)
    expect((await answer(context)).ok).toBe(false)
    expect(context.local.answerQuestions).not.toHaveBeenCalled()
  })

  it.each([
    ['a made-up item', 'tool:../x', picked],
    ['no item', null, picked],
    ['no answers', 'tool:toolu_1', null],
    ['too many answers', 'tool:toolu_1', [{ picks: [0] }, { picks: [0] }]],
    ['a choice that is not there', 'tool:toolu_1', [{ picks: [2] }]],
    ['two choices of a single choice', 'tool:toolu_1', [{ picks: [0, 1] }]],
    ['keys in the typed text', 'tool:toolu_1', [{ picks: [], other: 'a\rb' }]],
    ['a slash command', 'tool:toolu_1', [{ picks: [], other: ' /clear' }]],
    ['shell mode', 'tool:toolu_1', [{ picks: [], other: '!del *' }]]
  ])('refuses %s', async (_, itemId, answers) => {
    const context = open()
    expect((await answer(context, itemId, answers)).ok).toBe(false)
    expect(context.local.answerQuestions).not.toHaveBeenCalled()
  })

  it('stops pressing keys once linking is off, the app locked or the chat closed', async () => {
    const context = open()
    await answer(context)
    const { canPress } = context.local.answerQuestions.mock.calls[0][3]
    expect(canPress()).toBe(true)
    context.flags.enabled = false
    expect(canPress()).toBe(false)
    context.flags.enabled = true
    context.flags.locked = true
    expect(canPress()).toBe(false)
    context.flags.locked = false
    context.bridge.close('pc', 'local:1')
    expect(canPress()).toBe(false)
  })

  it('says why the screen could not be answered', async () => {
    const context = open({ result: { ok: false, reason: 'stuck' } })
    expect(await answer(context)).toEqual({ ok: false, reason: 'stuck', error: context.bridge.ERRORS.questionStuck })
  })
})
