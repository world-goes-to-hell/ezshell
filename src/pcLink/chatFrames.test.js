import { describe, expect, it } from 'vitest'
import { cleanChatFrame } from './chatFrames.js'

describe('a chat frame a linked PC sends', () => {
  it('keeps the fields the chat draws', () => {
    const frame = cleanChatFrame({
      shellId: 'local:1', reset: true, kind: 'claude', state: 'live', status: 'idle', title: '작업', hasOlder: true, extra: 'x',
      items: [
        { id: 'a', kind: 'user', time: 1, text: '해줘' },
        { id: 'b', kind: 'tool', time: null, tool: { name: 'Bash', summary: 'npm test', input: '{}', result: 'ok', diff: ['+a', 2], isError: true, secret: 1 } }
      ],
      approval: { question: '실행할까요?', detail: ['npm test'], options: [{ key: '1', label: '예' }, { key: '2', label: '항상 허용', phoneBlocked: true }], selected: '1', signature: 'sig' }
    })
    expect(frame).not.toHaveProperty('extra')
    expect(frame).not.toHaveProperty('shellId')
    expect(frame.items[0]).toEqual({ id: 'a', kind: 'user', time: 1, text: '해줘' })
    expect(frame.items[1].tool).toEqual({ name: 'Bash', summary: 'npm test', input: '{}', result: 'ok', diff: ['+a'], isError: true })
    expect(frame.approval.options).toEqual([{ key: '1', label: '예' }, { key: '2', label: '항상 허용', phoneBlocked: true }])
    expect(frame).toMatchObject({ reset: true, kind: 'claude', state: 'live', status: 'idle', title: '작업', hasOlder: true })
  })

  it('keeps a question\'s token and limit numbers and the subagents, typed', () => {
    const limit = { before: 1, after: 3, used: 2, reset: false }
    const frame = cleanChatFrame({
      items: [{ id: 'a', kind: 'user', time: 1, text: 'x', usage: { input: 5, cached: 2, output: 7, durationMs: 900, limits: { fiveHour: limit, sevenDay: { before: 'x' } }, extra: 1 } },
        { id: 'b', kind: 'user', time: 1, usage: { input: '5', cached: 0, output: 0 } }],
      subagents: [{ id: 's1', name: 'explore', task: '찾기', status: 'running', startedAt: 1, finishedAt: null, result: '', path: 'C:/secret' },
        { id: 's2', status: '__proto__' }, { name: 'no id' }, null]
    })
    expect(frame.items[0].usage).toEqual({ input: 5, cached: 2, output: 7, durationMs: 900, limits: { fiveHour: limit } })
    expect(frame.items[1]).not.toHaveProperty('usage')
    expect(frame.subagents).toEqual([{ id: 's1', name: 'explore', task: '찾기', status: 'running', startedAt: 1, finishedAt: null, result: '' },
      { id: 's2', name: '', task: '', status: 'unknown', startedAt: null, finishedAt: null, result: '' }])
  })

  it('tells a field that was not sent from one that was cleared', () => {
    expect(cleanChatFrame({ status: 'working' })).toEqual({ status: 'working' })
    expect(cleanChatFrame({ approval: null, status: null, title: null })).toEqual({ approval: null, status: null, title: null })
  })

  it('takes only a status it knows, whatever the other PC names one', () => {
    for (const status of ['__proto__', 'constructor', 'x'.repeat(30), 5]) expect(cleanChatFrame({ status })).toEqual({ status: null })
    expect(cleanChatFrame({ status: 'blocked' })).toEqual({ status: 'blocked' })
  })

  it('bounds what one item and one frame can hold', () => {
    const big = 'x'.repeat(200_000)
    const tool = { id: 't', kind: 'tool', tool: { name: 'Edit', summary: '', input: '', diff: Array(2000).fill('y'.repeat(2000)) } }
    expect(cleanChatFrame({ items: [tool] }).items[0].tool.diff.join('').length).toBeLessThanOrEqual(20_000)
    const items = Array.from({ length: 200 }, (_, i) => ({ id: `i${i}`, kind: 'assistant', text: big }))
    const kept = cleanChatFrame({ items }).items
    expect(kept.reduce((sum, item) => sum + item.text.length, 0)).toBeLessThanOrEqual(8_000_000)
    // The newest stay
    expect(kept.at(-1).id).toBe('i199')
  })

  it('drops what is not an item and takes nothing from what is not a frame', () => {
    expect(cleanChatFrame({ items: [null, { id: 'x' }, { kind: 'user' }, { id: 'y', kind: 'script' }] }).items).toEqual([])
    expect(cleanChatFrame({ items: 'no', approval: 'no', kind: 'bash', state: { a: 1 } })).toEqual({ approval: null })
    expect(cleanChatFrame(null)).toEqual({})
  })
})

describe('Claude\'s questions in a frame', () => {
  const question = { question: '어떤 색?', header: '색', multiSelect: false, options: [{ label: 'Red', description: '따뜻' }] }
  const tool = (extra) => cleanChatFrame({ items: [{ id: 'tool:1', kind: 'tool', time: 1, tool: { name: 'AskUserQuestion', summary: '', input: '', ...extra } }] }).items[0].tool

  it('keeps the questions and their answers, and that they are answered on the question screen', () => {
    expect(tool({ question: { questions: [question] } }).question).toEqual({ questions: [question] })
    expect(tool({ question: { questions: [question] }, answers: ['Red', 'extra'] }).answers).toEqual(['Red'])
    expect(tool({ question: { questions: [question] }, answers: [7] }).answers).toEqual([null])
    const approval = cleanChatFrame({ approval: { signature: 's', options: [], usesTerminalInput: true, question: '어떤 색?' } }).approval
    expect(approval.usesTerminalInput).toBe(true)
  })

  it('drops questions that are not shaped as a card, and cuts long ones', () => {
    for (const bad of [null, 'x', { questions: 'x' }, { questions: [{ question: 'q', options: [] }] }, { questions: [{ question: 'q', options: [{ label: 1 }] }] }]) {
      expect(tool({ question: bad }).question).toBeUndefined()
    }
    const long = tool({ question: { questions: [{ ...question, question: 'q'.repeat(100_000), extra: 1, options: [{ label: 'a', preview: 'p'.repeat(100_000), run: 'x' }] }] } }).question.questions[0]
    expect(long.question.length).toBeLessThanOrEqual(1001)
    expect(long.options[0].preview.length).toBeLessThanOrEqual(4001)
    expect(Object.keys(long.options[0])).toEqual(['label', 'description', 'preview'])
    expect(long.extra).toBeUndefined()
  })
})

describe('a prompt carried to the other PC', () => {
  const carried = detail => cleanChatFrame({ approval: { question: 'Run this command?', detail, options: [], signature: 's' } }).approval

  it('keeps every character of a long command, and says so when it cannot', () => {
    const command = 'echo ' + 'x'.repeat(2500) + ' && echo the-end'
    expect(carried([command]).detail.join('')).toBe(command)
    expect(carried([command]).partial).toBeUndefined()
    expect(carried(Array(201).fill('line'))).toMatchObject({ partial: true })
  })
})
