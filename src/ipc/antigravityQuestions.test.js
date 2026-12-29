import { describe, expect, it, vi } from 'vitest'
import { createAntigravityQuestionAnswerer } from './antigravityQuestions.js'

const color = { question: 'Which color?', multiSelect: false, options: [{ label: 'Red', description: 'warm' }, { label: 'Green', description: '' }] }
const fruits = { question: 'Which fruits?', multiSelect: true, options: [{ label: 'Apple' }, { label: 'Banana' }, { label: 'Cherry' }] }

/** agy's question screen, as the real one answers keys (docs/plan/2026-12-29-agy-question-cards.md) */
function fakeAgy(questions, { onKey = () => false, visible = 9 } = {}) {
  const state = { index: 0, selected: 1, boxes: new Set(), writing: false, text: '', keys: [], given: [] }
  const next = answer => {
    state.given.push(answer)
    Object.assign(state, { index: state.index + 1, selected: 1, boxes: new Set(), writing: false, text: '' })
  }
  const write = key => {
    state.keys.push(key)
    if (onKey(key, state)) return true
    const question = questions[state.index]
    if (!question) return true
    const last = question.options.length + 1
    const ticked = () => [...state.boxes].sort().map(number => question.options[number - 1].label)
    if (state.writing) {
      if (key === '\r') next([...ticked(), state.text].join(', '))
      else state.text += key.replace(/\x1b\[20[01]~/g, '')
    } else if (key === '\x1b[B') state.selected = Math.min(last, state.selected + 1)
    else if (key === '\x1b[A') state.selected = Math.max(1, state.selected - 1)
    else if (/^\d$/.test(key) && Number(key) <= last) {
      state.selected = Number(key)
      if (Number(key) === last) state.writing = true
      else if (question.multiSelect) state.boxes.has(Number(key)) ? state.boxes.delete(Number(key)) : state.boxes.add(Number(key))
      else next(question.options[Number(key) - 1].label)
    } else if (key === '\r' && question.multiSelect) next(ticked().join(', '))
    return true
  }
  const lines = () => {
    const question = questions[state.index]
    if (!question) return ['done', '─'.repeat(60), '>', '─'.repeat(60), '? for shortcuts     auto · Gemini Neon · low']
    const rows = [...question.options.map((option, at) => (question.multiSelect ? `[${state.boxes.has(at + 1) ? 'x' : ' '}] ` : '')
      + option.label + (option.description ? ` - ${option.description}` : '')), 'Write-in...']
      .map((text, at) => `${state.selected === at + 1 ? '> ' : '  '}${at + 1}. ${text}`)
    const from = Math.max(0, state.selected - visible)
    const shown = rows.slice(from, from + visible)
    if (from) shown.unshift(`  ↑ ${from} more`)
    if (from + visible < rows.length) shown.push(`  ↓ ${rows.length - from - visible} more`)
    return ['Question', '─'.repeat(60), '', `Question ${state.index + 1}/${questions.length}: ${question.question}`, '', ...shown, '',
      ...(state.writing ? ['  Your answer:', `  ${state.text}`, '', '  enter Submit All · esc Back'] : ['  ↑/↓ Navigate · enter Select · esc Skip']),
      'esc to cancel      ⚑ 1 needs you · alt+[ agents']
  }
  return { state, write, lines }
}

const start = (agy, hold = vi.fn()) => ({ hold, driver: createAntigravityQuestionAnswerer({
  lines: agy.lines, cols: () => 60, write: agy.write, hold, pollMs: 2, stepTimeout: 60, quietMs: 2, releaseMs: 0 }) })

describe('answering agy questions', () => {
  it('answers a choice, boxes and typed text, one after the other', async () => {
    const agy = fakeAgy([color, fruits])
    const { driver, hold } = start(agy)
    expect(await driver.answer([color, fruits], [{ picks: [1], other: null }, { picks: [0, 2], other: '망고 두 개' }])).toEqual({ ok: true })
    expect(agy.state.given).toEqual(['Green', 'Apple, Cherry, 망고 두 개'])
    expect(agy.state.keys).toEqual(['2', '1', '3', '4', '\x1b[200~망고 두 개\x1b[201~', '\r'])
    expect(hold.mock.calls).toEqual([[true], [false]])
    expect(driver.isAnswering()).toBe(false)
  })

  it('unticks boxes the user ticked in the terminal, and reaches choices a low pane hides', async () => {
    const agy = fakeAgy([fruits], { visible: 2 })
    agy.state.boxes.add(1)
    const { driver } = start(agy)
    expect(await driver.answer([fruits], [{ picks: [2], other: null }])).toEqual({ ok: true })
    expect(agy.state.given).toEqual(['Cherry'])
  })

  it('presses nothing on another question, other choices or a permission prompt', async () => {
    for (const shown of [[{ ...color, question: 'Delete everything?' }], [{ ...color, options: [{ label: 'Blue' }, { label: 'Green' }] }], [color, fruits]]) {
      const agy = fakeAgy(shown)
      expect(await start(agy).driver.answer([color], [{ picks: [0], other: null }])).toEqual({ ok: false, reason: 'changed' })
      expect(agy.state.keys).toEqual([])
    }
  })

  it('stops before Enter when a key did not do what it should', async () => {
    const dead = fakeAgy([fruits], { onKey: key => key === '3' })
    expect(await start(dead).driver.answer([fruits], [{ picks: [0, 2], other: null }])).toEqual({ ok: false, reason: 'stuck' })
    expect(dead.state.keys).toEqual(['1', '3'])
    const garbled = fakeAgy([color], { onKey: (key, state) => key.startsWith('\x1b[200~') && Boolean(state.text = 'other') })
    expect(await start(garbled).driver.answer([color], [{ picks: [], other: 'mine' }])).toEqual({ ok: false, reason: 'stuck' })
    expect(garbled.state.keys).not.toContain('\r')
  })

  it('does not submit a box changed in the terminal meanwhile', async () => {
    const agy = fakeAgy([fruits], { onKey: (key, state) => { if (key === '3') state.boxes.delete(1) } })
    expect(await start(agy).driver.answer([fruits], [{ picks: [0, 2], other: null }])).toEqual({ ok: false, reason: 'changed' })
    expect(agy.state.keys).not.toContain('\r')
  })

  it('stops when the device may no longer answer, and takes one answer at a time', async () => {
    const agy = fakeAgy([color])
    const { driver } = start(agy)
    const first = driver.answer([color], [{ picks: [0], other: null }], { canPress: () => false })
    expect(await driver.answer([color], [{ picks: [0], other: null }])).toEqual({ ok: false, reason: 'busy' })
    expect(await first).toEqual({ ok: false, reason: 'changed' })
    expect(agy.state.keys).toEqual([])
  })
})
