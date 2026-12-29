import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAgentChats, claudeFolderName, findClaudeFile } from './chats.js'
import { openAntigravityTranscript } from './antigravitySessions.js'
import { PROMPT, BUSY_PROMPT } from '../ipc/agentInboxPrompts.js'

const SESSION = '0f3a8d40-5ff7-4d63-967c-90f524623f87'
const CWD = process.platform === 'win32' ? 'C:\\work\\my-app' : '/work/my-app'
const prompt = (uuid, text) => JSON.stringify({ type: 'user', uuid, message: { role: 'user', content: text } }) + '\n'
const answer = (uuid, text) => JSON.stringify({ type: 'assistant', uuid, message: { id: uuid, content: [{ type: 'text', text }] } }) + '\n'

let root
let file
let frames
let target
let gone
let chats

function setup() {
  frames = []
  chats = createAgentChats({
    claudeRoot: root,
    antigravityRoot: path.join(root, 'brain'),
    tickMs: 60_000,
    send: (channel, frame) => frames.push({ channel, ...frame }),
    resolve: async () => target,
    isGone: () => gone
  })
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-'))
  const folder = path.join(root, 'projects', claudeFolderName(CWD))
  fs.mkdirSync(folder, { recursive: true })
  file = path.join(folder, `${SESSION}.jsonl`)
  target = { kind: 'claude', sessionId: SESSION, cwd: CWD }
  gone = false
  setup()
})

afterEach(() => {
  chats.closeAll()
  fs.rmSync(root, { recursive: true, force: true })
})

const texts = frame => frame.items.map(item => item.text)

it('previews a terminal reply without opening a chat and drops it after a new question', async () => {
  const entry = JSON.parse(answer('last', ' 완료 \n  확인 ' + 'x'.repeat(200)))
  fs.writeFileSync(file, JSON.stringify({ ...entry, timestamp: new Date().toISOString() }) + '\n')
  const preview = await chats.completion('shell')
  expect(preview.text).toMatch(/^완료 확인 x+…$/)
  expect(preview.text).toHaveLength(160)
  fs.appendFileSync(file, prompt('next', '다음 질문'))
  expect(await chats.completion('shell')).toBeNull()
  expect(frames).toEqual([])
})

it('ignores Codex commentary, usage updates and interrupted turns', async () => {
  target = { kind: 'codex', file }
  const event = payload => JSON.stringify({ type: 'event_msg', timestamp: new Date().toISOString(), payload }) + '\n'
  const message = phase => event({ type: 'item_completed', item: { type: 'AgentMessage', phase, content: [{ type: 'Text', text: phase }] } })
  fs.writeFileSync(file, event({ type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'test' }] } }) + message('commentary'))
  expect(await chats.completion('shell')).toBeNull()
  fs.appendFileSync(file, message('final_answer') + event({ type: 'task_complete', duration_ms: 5000 }))
  expect(await chats.completion('shell')).toMatchObject({ text: 'final_answer' })
  fs.appendFileSync(file, event({ type: 'turn_aborted' }))
  expect(await chats.completion('shell')).toBeNull()
})

it('reads a named Claude profile transcript and its usage even if the default has the same session ID', async () => {
  const claudeProfileId = '11111111-2222-4333-8444-555555555555'
  const claudeRoot = path.join(root, 'work-claude')
  const folder = path.join(claudeRoot, 'projects', claudeFolderName(CWD))
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(file, prompt('default', '기본 계정 대화'))
  const at = '2026-11-21T10:00:00.000Z'
  fs.writeFileSync(path.join(folder, `${SESSION}.jsonl`), JSON.stringify({
    type: 'user', uuid: 'work', timestamp: at, message: { content: '업무 계정 대화' }
  }) + '\n' + JSON.stringify({
    type: 'assistant', timestamp: at, message: { id: 'answer', content: [{ type: 'text', text: '답변' }], usage: { input_tokens: 10 } }
  }) + '\n')
  const limits = { fiveHour: { before: 4, after: 5, used: 1 } }
  const claudeLimits = vi.fn((_from, _to, profileId) => profileId === claudeProfileId ? limits : undefined)
  chats.closeAll()
  chats = createAgentChats({
    claudeRoot: root, tickMs: 60_000, send: (_channel, frame) => frames.push(frame),
    resolve: async () => ({ ...target, claudeProfileId, claudeRoot }), claudeLimits
  })
  chats.open('local:1')
  await vi.waitFor(() => expect(frames.find(frame => frame.reset)?.items).toEqual([
    expect.objectContaining({ text: '업무 계정 대화', usage: expect.objectContaining({ limits }) }),
    expect.objectContaining({ text: '답변' })
  ]))
  expect(claudeLimits).toHaveBeenCalledWith(expect.any(Number), expect.any(Number), claudeProfileId)
})

it('resets Claude chat on a new session ID before following its next transcript', async () => {
  fs.writeFileSync(file, prompt('before', 'Before clear'))
  chats.open('local:1')
  await vi.waitFor(() => expect(texts(frames.find(frame => frame.state === 'live' && frame.reset))).toEqual(['Before clear']))
  const nextId = 'c596701e-7ae8-40df-b37c-5829171fbba3'
  const next = path.join(path.dirname(file), nextId + '.jsonl')
  target = { ...target, sessionId: nextId }
  chats.tick()
  await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ reset: true, state: 'waiting', items: [] }))
  fs.writeFileSync(next, prompt('after', 'After clear'))
  chats.tick()
  await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ reset: true, state: 'live', items: [expect.objectContaining({ text: 'After clear' })] }))
})

const agyStep = (step_index, source, type, content) => JSON.stringify({
  step_index, source, type, content, created_at: new Date(1_700_000_000_000 + step_index).toISOString()
}) + '\n'
const agyUser = (step, text) => agyStep(step, 'USER_EXPLICIT', 'USER_INPUT', text)
const agyAnswer = (step, text) => agyStep(step, 'MODEL', 'PLANNER_RESPONSE', text)

function agyLogs(sessionId = SESSION) {
  const logs = path.join(root, 'brain', sessionId, '.system_generated', 'logs')
  fs.mkdirSync(logs, { recursive: true })
  return { full: path.join(logs, 'transcript_full.jsonl'), compact: path.join(logs, 'transcript.jsonl') }
}

describe('a chat followed by the PC window and a phone', () => {
  it('sends a phone\'s frames to it only, never restarts the PC\'s view, and closes per viewer', async () => {
    fs.writeFileSync(file, prompt('u1', 'First question') + answer('a1', 'First answer'))
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ state: 'live' }))
    const pcFrames = frames.length
    const phone = []
    expect(chats.open('local:1', { viewer: 'remote:a', onFrame: frame => phone.push(frame) })).toEqual({ ok: true })
    await vi.waitFor(() => expect(phone.find(frame => frame.reset)).toBeTruthy())
    expect(texts(phone.find(frame => frame.reset))).toEqual(['First question', 'First answer'])
    // The PC's window got nothing for the phone's opening
    expect(frames).toHaveLength(pcFrames)
    expect(chats.isOpen('local:1', 'remote:a')).toBe(true)
    expect(chats.count()).toBe(1)

    fs.appendFileSync(file, prompt('u2', 'Second question'))
    chats.tick()
    await vi.waitFor(() => expect(texts(frames.at(-1))).toEqual(['Second question']))
    await vi.waitFor(() => expect(texts(phone.at(-1))).toEqual(['Second question']))

    chats.closeViewer('remote:a')
    expect(chats.isOpen('local:1', 'remote:a')).toBe(false)
    expect(chats.isOpen('local:1')).toBe(true)
  })

  it('limits the chats followed for phones apart from the PC\'s', () => {
    fs.writeFileSync(file, prompt('u1', 'q'))
    for (let i = 0; i < 8; i++) expect(chats.open('local:1', { viewer: `remote:${i}`, onFrame: () => {} }).ok).toBe(true)
    expect(chats.open('local:1', { viewer: 'remote:9', onFrame: () => {} }).ok).toBe(false)
    expect(chats.open('local:1').ok).toBe(true)
  })
})

describe('following a local Antigravity transcript', () => {
  it('waits for the bound UUID, ignores a reported file and switches from compact to full', async () => {
    fs.writeFileSync(file, prompt('unrelated', 'Unrelated transcript'))
    target = { kind: 'antigravity', status: 'idle', sessionId: null, file, cwd: CWD }
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ kind: 'antigravity', state: 'waiting', items: [] }))
    expect(frames).toContainEqual(expect.objectContaining({ status: 'idle' }))
    expect(await chats.transcriptForCopy('local:1')).toEqual({ ok: true, items: [] })

    const { full, compact } = agyLogs()
    fs.writeFileSync(compact, agyUser(0, 'Compact question'))
    target.sessionId = SESSION
    chats.tick()
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ kind: 'antigravity', state: 'live' }))
    expect(texts(frames.at(-1))).toEqual(['Compact question'])
    const { transcriptId } = frames.at(-1)

    fs.writeFileSync(full, agyUser(0, 'Full question') + agyAnswer(1, 'Full answer'))
    chats.tick()
    await vi.waitFor(() => expect(texts(frames.at(-1))).toEqual(['Full question', 'Full answer']))
    expect(frames.at(-1).transcriptId).toBe(transcriptId)
    const next = agyUser(2, 'Live append')
    fs.appendFileSync(full, next)
    expect(await chats.findRecordedSend('local:1', { transcriptId, acceptedAt: 1_700_000_000_000, ignoreIds: [], text: 'Live append' }))
      .toMatchObject({ kind: 'user', text: 'Live append' })
    expect(texts(await chats.transcriptForCopy('local:1'))).toEqual(['Full question', 'Full answer', 'Live append'])
    chats.tick()
    await vi.waitFor(() => expect(texts(frames.at(-1))).toEqual(['Live append']))

    target.sessionId = 'e52f8001-53d1-43ea-8a89-7598f8baaf6c'
    chats.tick()
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ reset: true, state: 'waiting', items: [] }))
    expect(frames.at(-1).transcriptId).not.toBe(transcriptId)
    expect(await chats.transcriptForCopy('local:1')).toEqual({ ok: true, items: [] })
  })

  it('sends a prompt with the whole command, and offers the waiting question', async () => {
    const { full } = agyLogs()
    const call = (index, name, args) => JSON.stringify({ step_index: index, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name, args }] }) + '\n'
    fs.writeFileSync(full, agyUser(0, 'Go') + call(1, 'run_command', { CommandLine: 'npm run build && npm test' }))
    const approval = { question: 'Run this command?', detail: ['npm run build && npm...'], command: 'npm run build && npm...', partial: true, options: [], signature: '0:a' }
    target = { kind: 'antigravity', status: 'blocked', sessionId: SESSION, approval }
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.at(-1)).toEqual({ channel: 'agent-chat-frame', shellId: 'local:1',
      approval: { question: 'Run this command?', detail: ['npm run build && npm test'], partial: false, options: [], signature: '0:a' } }))
    target.approval = null
    fs.appendFileSync(full, agyStep(2, 'MODEL', 'GENERIC', 'ok') + call(3, 'ask_question', { questions: [{ question: 'Which?', options: ['A', 'B'] }] }))
    chats.tick()
    await vi.waitFor(() => expect(frames.at(-1)).toEqual({ channel: 'agent-chat-frame', shellId: 'local:1', approval: null }))
    expect(chats.pendingQuestion('local:1', 'tool:agy-3-0')?.questions[0].question).toBe('Which?')
  })

  it('uses the same parser for older pages and resets after same-path rewrite and replacement', async () => {
    const { full } = agyLogs()
    const filler = Array.from({ length: 500 }, (_, i) => agyStep(i + 1, 'MODEL', 'GENERIC', 'x'.repeat(4200))).join('')
    fs.writeFileSync(full, agyUser(0, 'Older question') + filler + agyUser(501, 'Tail question'))
    target = { kind: 'antigravity', sessionId: SESSION }
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ reset: true, hasOlder: true }))
    expect(texts(frames.at(-1))).toEqual(['Tail question'])
    const archive = await chats.questions('local:1')
    expect(archive.questions.map(q => q.text)).toEqual(['Tail question', 'Older question'])
    const context = await chats.questionContext('local:1', archive.scope, archive.questions[1].id)
    expect(texts(context)).toContain('Older question')
    await chats.older('local:1')
    expect(texts(frames.at(-1))).toEqual(['Older question'])

    fs.writeFileSync(full, agyUser(0, 'Rewritten question') + filler + agyUser(501, 'Rewritten tail with more characters'))
    chats.tick()
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ reset: true, items: [{ text: 'Rewritten tail with more characters' }] }))

    const replacement = path.join(path.dirname(full), 'new-log')
    fs.writeFileSync(replacement, agyUser(0, 'Replacement'))
    fs.renameSync(replacement, full)
    chats.tick()
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ reset: true, items: [{ text: 'Replacement' }] }))
  })

  it('refuses unsafe UUIDs, UNC roots, hard links and linked ancestors', async () => {
    const brain = path.join(root, 'brain')
    const { full, compact } = agyLogs()
    const outside = path.join(root, 'outside')
    fs.mkdirSync(outside)
    const outsideFile = path.join(outside, 'transcript_full.jsonl')
    fs.writeFileSync(outsideFile, agyUser(0, 'Outside'))
    fs.linkSync(outsideFile, full)
    expect(await openAntigravityTranscript(brain, SESSION)).toBeNull()
    fs.writeFileSync(compact, agyUser(0, 'Local fallback'))
    const source = await openAntigravityTranscript(brain, SESSION)
    expect(source?.file).toBe(compact)
    await source?.handle.close()
    expect(await openAntigravityTranscript(brain, '../outside')).toBeNull()
    expect(await openAntigravityTranscript('\\\\server\\share\\brain', SESSION)).toBeNull()

    const second = 'e52f8001-53d1-43ea-8a89-7598f8baaf6c'
    fs.symlinkSync(outside, path.join(brain, second), process.platform === 'win32' ? 'junction' : 'dir')
    fs.mkdirSync(path.join(outside, '.system_generated', 'logs'), { recursive: true })
    fs.writeFileSync(path.join(outside, '.system_generated', 'logs', 'transcript_full.jsonl'), agyUser(0, 'Linked outside'))
    expect(await openAntigravityTranscript(brain, second)).toBeNull()
  })

  it('never dispatches an unknown provider to the Claude parser', async () => {
    fs.writeFileSync(file, prompt('hidden', 'Claude-only record'))
    target = { kind: 'unsupported', file }
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ state: 'ended' }))
    expect(frames.some(frame => frame.items?.length)).toBe(false)
    expect(await chats.transcriptForCopy('local:1')).toEqual({ ok: true, items: [] })
  })
})

describe('following a chat view\'s transcript', () => {
  it('names Claude\'s project folder after the working directory', () => {
    expect(claudeFolderName('C:\\DEV\\WORKSPACE\\JAVA\\ezshell')).toBe('C--DEV-WORKSPACE-JAVA-ezshell')
    expect(claudeFolderName('/home/me/a.b')).toBe('-home-me-a-b')
  })

  it('finds the session file in another project folder when the working directory moved', async () => {
    const other = path.join(root, 'projects', 'elsewhere')
    fs.mkdirSync(other)
    fs.writeFileSync(path.join(other, `${SESSION}.jsonl`), '')
    fs.rmSync(file, { force: true })
    expect(await findClaudeFile(root, CWD, SESSION)).toBe(path.join(other, `${SESSION}.jsonl`))
    expect(await findClaudeFile(root, CWD, '../../etc/passwd')).toBeNull()
  })

  it('reads the conversation so far, then what is appended, holding back a line still being written', async () => {
    fs.writeFileSync(file, prompt('u1', '안녕') + answer('a1', '안녕하세요'))
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.some(frame => frame.reset)).toBe(true))
    const first = frames.find(frame => frame.reset)
    expect(first).toMatchObject({ shellId: 'local:1', state: 'live', kind: 'claude', hasOlder: false })
    expect(texts(first)).toEqual(['안녕', '안녕하세요'])

    const half = prompt('u2', '다음')
    fs.appendFileSync(file, half.slice(0, 10))
    chats.tick()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(frames.filter(frame => frame.items && !frame.reset)).toEqual([])
    fs.appendFileSync(file, half.slice(10))
    chats.tick()
    await vi.waitFor(() => expect(frames.filter(frame => frame.items && !frame.reset).flatMap(texts)).toEqual(['다음']))
  })

  it('starts over when the file shrank (rewritten)', async () => {
    fs.writeFileSync(file, prompt('u1', '하나') + prompt('u2', '둘'))
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.filter(frame => frame.reset)).toHaveLength(1))
    fs.writeFileSync(file, prompt('u3', '셋'))
    chats.tick()
    await vi.waitFor(() => expect(frames.filter(frame => frame.reset)).toHaveLength(2))
    expect(texts(frames.filter(frame => frame.reset)[1])).toEqual(['셋'])
  })

  it('keeps the transcript identity through reopening, and reports a file that stops being readable', async () => {
    target = { ...target, file }
    fs.writeFileSync(file, prompt('u1', '첫 글'))
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.some(frame => frame.reset)).toBe(true))
    const first = frames.find(frame => frame.reset)
    expect(first.transcriptId).toMatch(/^[a-f0-9]{64}$/)
    chats.close('local:1')
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.filter(frame => frame.reset)).toHaveLength(2))
    const reopened = frames.filter(frame => frame.reset).at(-1)
    expect(reopened.transcriptId).toBe(first.transcriptId)
    expect(reopened.scope).not.toBe(first.scope)
    fs.rmSync(file)
    chats.tick()
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ state: 'waiting' }))
  })

  it('rechecks unpolled transcript records before resend and ignores known or older identical sends', async () => {
    const acceptedAt = Date.parse('2026-11-23T12:00:00Z')
    const line = (uuid, text, time) => JSON.stringify({ type: 'user', uuid, timestamp: new Date(time).toISOString(), message: { role: 'user', content: text } }) + '\n'
    fs.writeFileSync(file, line('older', '다음 글', acceptedAt - 5000) + line('known', '다음 글', acceptedAt - 80))
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.some(frame => frame.reset)).toBe(true))
    const { transcriptId } = frames.find(frame => frame.reset)
    const request = { transcriptId, acceptedAt, text: '다음 ✅ 글', hasImage: false, ignoreIds: ['user:known'] }
    expect(chats.hasTranscript('local:1', transcriptId)).toBe(true)
    expect(await chats.findRecordedSend('local:1', request)).toBeNull()
    expect(await chats.findRecordedSend('local:1', { ...request, transcriptId: 'another-file' })).toBeUndefined()

    fs.appendFileSync(file, line('unpolled', '다음 글', acceptedAt + 3))
    expect(await chats.findRecordedSend('local:1', request)).toMatchObject({ id: 'user:unpolled', text: '다음 글' })
    expect(frames.filter(frame => frame.items && !frame.reset)).toEqual([])
    chats.tick()
    await vi.waitFor(() => expect(frames.at(-1)?.items?.map(item => item.id)).toEqual(['user:unpolled']))

    fs.rmSync(file)
    expect(await chats.findRecordedSend('local:1', request)).toBeUndefined()
  })

  it('confirms a long Claude send with expanded paste wrappers and refuses a chip-only transcript', async () => {
    const acceptedAt = Date.parse('2026-11-25T10:00:00Z')
    const timestamp = new Date(acceptedAt).toISOString()
    const first = 'First fixture section\n'.repeat(20).trimEnd()
    const second = 'Tail fixture section\n'.repeat(19).trimEnd()
    const text = `Before\n${first}\n${second}\nAfter`
    const record = (uuid, content) => JSON.stringify({ type: 'user', uuid, timestamp, message: { role: 'user', content } }) + '\n'
    fs.writeFileSync(file, record('chip', '[Pasted text #1 +39 lines]'))
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.some(frame => frame.state === 'live' && frame.reset)).toBe(true))
    const { transcriptId } = frames.find(frame => frame.state === 'live' && frame.reset)
    const request = { transcriptId, acceptedAt, text, hasImage: false, ignoreIds: [] }
    expect(await chats.findRecordedSend('local:1', request)).toBeNull()

    fs.appendFileSync(file, record('expanded', [
      { type: 'text', text: 'Before' },
      { type: 'text', text: `<pasted_content id="1">\n${first}\n</pasted_content id="1">` },
      { type: 'text', text: `<pasted_content id="2">\n${second}\n</pasted_content id="2">` },
      { type: 'text', text: 'After' }
    ]))
    expect(await chats.findRecordedSend('local:1', request)).toMatchObject({ id: 'user:expanded' })
  })

  it('reads a large file from its end and the part before it on request', async () => {
    const filler = JSON.stringify({ type: 'attachment', attachment: { text: 'x'.repeat(1000) } }) + '\n'
    fs.writeFileSync(file, prompt('u0', '맨 처음') + filler.repeat(2200) + prompt('u1', '마지막'))
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.some(frame => frame.reset)).toBe(true))
    const first = frames.find(frame => frame.reset)
    expect(texts(first)).toEqual(['마지막'])
    expect(first.hasOlder).toBe(true)
    fs.appendFileSync(file, answer('a1', '방금 기록된 답변') + '{"type":')
    const snapshot = await chats.transcriptForCopy('local:1')
    expect(snapshot.ok).toBe(true)
    expect(texts(snapshot)).toEqual(['맨 처음', '마지막', '방금 기록된 답변'])
    expect(frames).toHaveLength(1)
    await chats.older('local:1')
    const older = frames.find(frame => frame.older)
    expect(texts(older)).toEqual(['맨 처음'])
    expect(older.hasOlder).toBe(false)
  })

  it('recovers a delegation that started before the visible chat page', async () => {
    const call = JSON.stringify({ type: 'assistant', uuid: 'delegate', message: {
      content: [{ type: 'tool_use', name: 'Agent', id: 'toolu_delegate', input: { subagent_type: 'Explore', description: 'Find the fixtures' } }]
    } }) + '\n'
    const filler = JSON.stringify({ type: 'attachment', attachment: { text: 'x'.repeat(1000) } }) + '\n'
    fs.writeFileSync(file, call + filler.repeat(2200) + prompt('u1', '마지막'))
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.find(frame => frame.reset)).toMatchObject({
      subagents: [{ id: 'toolu_delegate', name: 'Explore', status: 'running', task: 'Find the fixtures' }]
    }))
    expect(texts(frames.find(frame => frame.reset))).toEqual(['마지막'])
    fs.appendFileSync(file, prompt('finished', '<task-notification><tool-use-id>toolu_delegate</tool-use-id><status>completed</status><result>Fixtures found</result></task-notification>'))
    chats.tick()
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ subagents: [{ status: 'completed', result: 'Fixtures found' }] }))
    expect(frames.at(-1)).not.toHaveProperty('items')
  })

  it('waits for a session that has written nothing yet, and says when the agent ended', async () => {
    target = { kind: 'claude', sessionId: null, cwd: CWD }
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ state: 'waiting' }))
    target = null
    chats.tick()
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ state: 'ended' }))
  })

  it('shows a Shell count from the footer before a transcript can be opened', async () => {
    target = { kind: 'claude', backgroundShellCount: 1 }
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.find(frame => frame.backgroundShells)).toMatchObject({
      backgroundShells: { count: 1, jobs: [] }
    }))
    target.backgroundShellCount = 0
    chats.tick()
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ backgroundShells: null }))
  })

  it('follows a running shell from the transcript without treating its launch result as completion', async () => {
    const record = value => JSON.stringify(value) + '\n'
    const call = record({ type: 'assistant', uuid: 'launch', message: { content: [{
      type: 'tool_use', name: 'Bash', id: 'toolu_server',
      input: { command: 'npm run dev', description: '로컬 서버 시작', run_in_background: true }
    }] } })
    const result = record({ type: 'user', uuid: 'background', toolUseResult: { backgroundTaskId: 'task-server' }, message: {
      content: [{ type: 'tool_result', tool_use_id: 'toolu_server', content: 'Command running in background' }]
    } })
    const filler = record({ type: 'attachment', attachment: { text: 'x'.repeat(1000) } })
    fs.writeFileSync(file, call + result + filler.repeat(2200) + answer('a1', '서버를 시작했습니다'))
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({
      backgroundShells: { count: 1, jobs: [{ id: 'task-server', command: 'npm run dev', description: '로컬 서버 시작' }] }
    }))
    expect(texts(frames.find(frame => frame.reset))).toEqual(['서버를 시작했습니다'])
    fs.appendFileSync(file, record({
      type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'task-notification' },
        prompt: '<task-notification><task-id>task-server</task-id><status>completed</status></task-notification>' }
    }))
    chats.tick()
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ backgroundShells: null }))
    await chats.older('local:1')
    expect(frames.at(-1)).toMatchObject({ older: true })
    expect(frames.at(-1)).not.toHaveProperty('backgroundShells')
  })

  it('indexes earlier questions by identity and reads their context without replacing the live view', async () => {
    const filler = JSON.stringify({ type: 'attachment', attachment: { text: '한글'.repeat(1600) } }) + '\n'
    fs.writeFileSync(file, filler.repeat(33) + prompt('old', '같은 질문') + answer('old-a', '먼저 받은 답변')
      + filler.repeat(260) + prompt('new', '같은 질문') + answer('new-a', '나중에 받은 답변'))
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.some(frame => frame.reset)).toBe(true))
    expect(texts(frames.find(frame => frame.reset))).toEqual(['같은 질문', '나중에 받은 답변'])
    const index = await chats.questions('local:1')
    expect(index).toMatchObject({
      ok: true,
      questions: [{ id: 'user:new', text: '같은 질문' }, { id: 'user:old', text: '같은 질문' }]
    })
    expect((await chats.questionContext('local:1', 'another-session', 'user:old')).ok).toBe(false)
    expect((await chats.questionContext('local:1', index.scope, 'user:missing')).ok).toBe(false)
    const context = await chats.questionContext('local:1', index.scope, 'user:old')
    expect(context.ok).toBe(true)
    expect(texts(context)).toEqual(['같은 질문', '먼저 받은 답변'])
    expect(frames).toHaveLength(1)
  })

  it('indexes Claude’s received tasks and replies once and recovers the tool card when its result is far away', async () => {
    const line = value => JSON.stringify(value) + '\n'
    const call = (id, server = 'ezshell-cli-mcp') => line({ type: 'assistant', uuid: id, message: {
      content: [{ type: 'tool_use', id, name: `mcp__${server}__read_inbox`, input: {} }]
    } })
    const result = (id, messages) => line({ type: 'user', message: {
      content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: JSON.stringify({ messages }) }] }]
    } })
    const task = { id: 'message-1', from: 'codex-1', text: '배포 로그를 확인해 줘.\n오류가 있으면 알려줘.' }
    const reply = { id: 'message-2', from: 'codex-1', replyTo: 'sent', text: '잘 끝났습니다.' }
    const filler = line({ type: 'attachment', attachment: { text: '한글'.repeat(1600) } })
    fs.writeFileSync(file, prompt('notice', PROMPT) + call('first') + filler.repeat(40) + result('first', [task, reply,
      { id: 'message-3', from: 'user', text: '브라우저에서 보낸 내용' },
      { id: 'message-4', from: 'codex-1', replyTo: 'sent', receipt: true, text: '수신 확인' }
    ]) + answer('old-answer', '로그를 확인했습니다.') + filler.repeat(300) + call('repeat', 'ezshell_agent') + result('repeat', [task, reply])
      + call('other', 'another-tool') + result('other', [{ ...task, id: 'unrelated' }]) + prompt('new', '다음 질문'))
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.some(frame => frame.reset)).toBe(true))
    const index = await chats.questions('local:1')
    expect(index).toMatchObject({ ok: true, questions: [
      { id: 'user:new', text: '다음 질문' },
      { id: 'inbox:message-2', itemId: 'tool:first', sender: reply.from, text: reply.text, isReply: true },
      { id: 'inbox:message-1', itemId: 'tool:first', sender: task.from, text: task.text }
    ] })
    const context = await chats.questionContext('local:1', index.scope, 'inbox:message-2')
    expect(context).toMatchObject({ ok: true, items: [
      { id: 'tool:first', kind: 'tool', tool: { isInbox: true, result: expect.stringContaining(reply.text) } },
      { id: 'old-answer:0', text: '로그를 확인했습니다.' }
    ] })
    expect(frames).toHaveLength(1)
  })

  it('indexes Codex’s inbox results alongside human prompts and refreshes after an appended read', async () => {
    target = { kind: 'codex', file, cwd: CWD }
    const completed = item => JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item } }) + '\n'
    const request = (id, text) => completed({ type: 'UserMessage', id, content: [{ type: 'text', text }] })
    const read = (id, message, status = 'completed') => completed({ type: 'McpToolCall', id, server: 'ezshell-cli-mcp',
      tool: 'read_inbox', status, result: { content: [{ type: 'text', text: JSON.stringify({ messages: [message] }) }] }
    })
    const reply = { id: 'reply-1', from: 'claude-4', replyTo: 'sent', text: '검색 결과를 정리했습니다.' }
    fs.writeFileSync(file, request('real', '내가 적은 질문') + request('wake', BUSY_PROMPT) + read('failed', reply, 'failed'))
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.some(frame => frame.reset)).toBe(true))
    expect((await chats.questions('local:1')).questions).toMatchObject([{ id: 'UserMessage:real' }])
    fs.appendFileSync(file, read('first', reply) + read('again', reply))
    chats.tick()
    await vi.waitFor(() => expect(frames.at(-1).items).toContainEqual(expect.objectContaining({ id: 'McpToolCall:again' })))
    const index = await chats.questions('local:1')
    expect(index.questions).toMatchObject([
      { id: 'inbox:reply-1', itemId: 'McpToolCall:first', text: reply.text, sender: reply.from, isReply: true },
      { id: 'UserMessage:real', text: '내가 적은 질문' }
    ])
    expect((await chats.questionContext('local:1', index.scope, 'inbox:reply-1')).ok).toBe(true)
  })

  it('drops the view when its shell was closed', async () => {
    fs.writeFileSync(file, prompt('u1', '안녕'))
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.some(frame => frame.reset)).toBe(true))
    gone = true
    chats.tick()
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ gone: true }))
    expect(chats.count()).toBe(0)
  })

  it('remembers the links of the answers it sent, and only those', async () => {
    fs.writeFileSync(file, prompt('u1', '[가짜](C:/from/the/user.txt)') + answer('a1', '설정은 [mcp.json](C:/Users/me/mcp.json) 와 https://example.com/docs 에 있습니다'))
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.some(frame => frame.reset)).toBe(true))
    if (process.platform === 'win32') expect(chats.knowsLink('local:1', 'c:\\users\\me\\mcp.json')).toBe(true)
    expect(chats.knowsLink('local:1', 'https://example.com/docs')).toBe(true)
    // A link the user typed is not an answer's
    expect(chats.knowsLink('local:1', 'c:\\from\\the\\user.txt')).toBe(false)
    expect(chats.knowsLink('local:2', 'https://example.com/docs')).toBe(false)
  })

  it('authorizes a formatted link from the transcript redrawn on a replacement shell', async () => {
    const address = 'http://127.0.0.1:47294/ezshell/file-owners.html'
    fs.writeFileSync(file, prompt('u1', 'https://example.com/user-only') + answer('a1', `**${address}**`))
    chats.open('local:1')
    await vi.waitFor(() => expect(chats.knowsLink('local:1', address)).toBe(true))
    chats.close('local:1')
    chats.open('local:2')
    await vi.waitFor(() => expect(chats.knowsLink('local:2', address)).toBe(true))
    expect(chats.knowsLink('local:1', address)).toBe(false)
    expect(chats.knowsLink('local:2', address + '**')).toBe(false)
    expect(chats.knowsLink('local:2', 'https://example.com/user-only')).toBe(false)
  })

  it('sends nothing after the views were closed (the app was locked)', async () => {
    fs.writeFileSync(file, prompt('u1', '안녕'))
    chats.open('local:1')
    chats.closeAll()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(frames).toEqual([])
  })
})

describe('the windows a Claude question took', () => {
  it('adds them from the status line readings and sends the question again when a later reading changes them', async () => {
    let used = { fiveHour: { before: 20, after: 21, used: 1 } }
    const asked = []
    frames = []
    chats.closeAll()
    chats = createAgentChats({
      claudeRoot: root,
      tickMs: 60_000,
      send: (channel, frame) => frames.push({ channel, ...frame }),
      resolve: async () => target,
      claudeLimits: (from, to) => { asked.push([from, to]); return used },
      now: () => Date.parse('2026-11-21T10:00:30.000Z')
    })
    const at = '2026-11-21T10:00:00.000Z'
    fs.writeFileSync(file, JSON.stringify({ type: 'user', uuid: 'u1', timestamp: at, message: { role: 'user', content: '해 줘' } }) + '\n' +
      JSON.stringify({ type: 'assistant', uuid: 'a1', timestamp: '2026-11-21T10:00:05.000Z', message: { id: 'm1', content: [{ type: 'text', text: '했습니다' }], usage: { input_tokens: 10, output_tokens: 5 } } }) + '\n')
    chats.open('local:1')
    await vi.waitFor(() => expect(frames.some(frame => frame.reset)).toBe(true))
    const question = frames.find(frame => frame.reset).items.find(item => item.id === 'user:u1')
    // The time it was worked out from stays in main
    expect(question.usage).toEqual({ input: 10, cached: 0, output: 5, limits: used })
    expect(asked[0]).toEqual([Date.parse(at), Date.parse('2026-11-21T10:00:15.000Z')])

    // The report of the last answer came after it was read: the question goes again, once
    const sent = frames.length
    chats.tick()
    await new Promise(done => setTimeout(done, 100))
    expect(frames.length).toBe(sent)
    used = { fiveHour: { before: 20, after: 22, used: 2 } }
    chats.tick()
    await vi.waitFor(() => expect(frames.length).toBe(sent + 1))
    expect(frames.at(-1).items).toEqual([expect.objectContaining({ id: 'user:u1', usage: { input: 10, cached: 0, output: 5, limits: used } })])
    chats.tick()
    await new Promise(done => setTimeout(done, 100))
    expect(frames.length).toBe(sent + 1)
  })
})

it('finds a remote device\'s pending question in that device\'s own chat', async () => {
  const questions = [{ question: '어떤 색?', header: '색', multiSelect: false, options: [{ label: 'Red' }] }]
  fs.writeFileSync(file, JSON.stringify({ type: 'assistant', uuid: 'q', message: { id: 'q', content: [{ type: 'tool_use', id: 'toolu_q', name: 'AskUserQuestion', input: { questions } }] } }) + '\n')
  const phone = []
  chats.open('local:1', { viewer: 'remote:a', onFrame: frame => phone.push(frame) })
  await vi.waitFor(() => expect(phone.some(frame => frame.items?.length)).toBe(true))
  expect(chats.pendingQuestion('local:1', 'tool:toolu_q', 'remote:a')?.questions[0].question).toBe('어떤 색?')
  // Not through a chat that device does not have
  expect(chats.pendingQuestion('local:1', 'tool:toolu_q', 'remote:b')).toBeNull()
  expect(chats.pendingQuestion('local:1', 'tool:toolu_q')).toBeNull()
})
