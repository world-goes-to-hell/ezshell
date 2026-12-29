// Answers agy's ask_question screen from the chat view's question card: main presses the keys, one at a time,
// each only while the screen shows the question that key is for (real agy 1.6.5, 2026-12-29,
// docs/plan/2026-12-29-agy-question-cards.md):
//   - single choice: the number picks it and moves on; the last question's answer submits all of them
//   - checklist: a number toggles its box; Enter moves on
//   - "Write-in...": its number opens a line; the text, then Enter moves on (with the boxes ticked)
// There is no review at the end, so every box and the typed text are read back before Enter.
// Anything unexpected stops the run where it is; the window then hands the question to the terminal.
const { readAntigravityPrompt, compact, WRITE_IN } = require('./antigravityPrompts.js')

const DOWN = '\x1b[B'
const UP = '\x1b[A'
const CUT = '…'

/** Whether a choice on screen is this option (its card text may be shortened, askQuestions.js LIMITS) */
function isOption(label, option) {
  const shown = compact(label)
  const wanted = compact(option.description ? `${option.label} - ${option.description}` : option.label)
  return wanted.endsWith(CUT) ? shown.startsWith(wanted.slice(0, -1)) : shown === wanted
}

function isQuestion(text, question) {
  const wanted = compact(question.question)
  return wanted.endsWith(CUT) ? compact(text).startsWith(wanted.slice(0, -1)) : compact(text) === wanted
}

function createAntigravityQuestionAnswerer({ lines, cols, write, hold = () => {}, pollMs = 40, stepTimeout = 2500, quietMs = 90, releaseMs = 400 }) {
  const sleep = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.() })
  let busy = false
  let canPress = () => true
  let questions = []

  const read = () => {
    const prompt = readAntigravityPrompt(lines(), cols())
    return prompt?.type === 'question' ? prompt : null
  }
  /** The screen while it shows question `index` with that question's choices, else null */
  const on = index => {
    const screen = read()
    const question = questions[index]
    if (!screen || screen.index !== index + 1 || screen.total !== questions.length || !isQuestion(screen.question, question)) return null
    const typeNumber = question.options.length + 1
    const fits = screen.options.every(row => row.number === typeNumber ? WRITE_IN.test(row.label)
      : row.number < typeNumber && isOption(row.label, question.options[row.number - 1]) && (row.checked !== null) === question.multiSelect)
    return fits ? screen : null
  }

  async function until(check, timeout = stepTimeout) {
    const deadline = Date.now() + timeout
    for (;;) {
      const value = check()
      if (value) return value
      if (Date.now() >= deadline) return null
      await sleep(pollMs)
    }
  }
  // agy repaints in pieces: read once the screen has stopped changing
  async function settle() {
    let last = lines().join('\n')
    for (let tries = 0; tries < 20; tries++) {
      await sleep(quietMs)
      const now = lines().join('\n')
      if (now === last) return
      last = now
    }
  }
  const press = (index, key) => Boolean(on(index)) && canPress() && write(key)
  async function step(index, key, done) {
    if (!press(index, key)) return false
    const reached = await until(() => { const screen = on(index); return screen && done(screen) })
    if (reached) await settle()
    return Boolean(reached)
  }
  /** Brings the choice into view: a low pane lists only some ("↓ 3 more") */
  async function show(index, number) {
    for (let tries = 0; tries < 12; tries++) {
      const screen = on(index)
      if (!screen) return false
      if (screen.options.some(option => option.number === number)) return true
      const from = screen.selected
      if (!(await step(index, number > from ? DOWN : UP, now => now.selected !== from))) return false
    }
    return false
  }
  /** Every box in view and the typed line still are the answer's (the terminal takes keys meanwhile) */
  const stands = (index, answer) => {
    const screen = on(index)
    return Boolean(screen) && screen.writing === Boolean(answer.other) && (!answer.other || screen.typed === compact(answer.other)) &&
      screen.options.every(row => row.checked === null || row.checked === answer.picks.includes(row.number - 1))
  }
  const left = index => until(() => { const screen = read(); return !screen || screen.index !== index + 1 })

  async function answerOne(index, answer) {
    const question = questions[index]
    if (question.multiSelect) {
      for (const at of question.options.keys()) {
        const want = answer.picks.includes(at)
        const boxOf = screen => screen?.options.find(option => option.number === at + 1)
        if (!(await show(index, at + 1))) return 'changed'
        if (boxOf(on(index))?.checked === want) continue
        if (!(await step(index, String(at + 1), screen => boxOf(screen)?.checked === want))) return 'stuck'
      }
    }
    if (answer.other) {
      const number = question.options.length + 1
      if (!(await show(index, number))) return 'changed'
      if (!(await step(index, String(number), screen => screen.writing && screen.selected === number))) return 'stuck'
      if (on(index)?.typed) return 'changed'
      if (!(await step(index, `\x1b[200~${answer.other}\x1b[201~`, screen => screen.typed === compact(answer.other)))) return 'stuck'
      if (!stands(index, answer) || !press(index, '\r')) return 'changed'
    } else if (question.multiSelect) {
      // Enter on "Write-in..." would open it instead
      if (on(index)?.selected === question.options.length + 1) return 'changed'
      if (!stands(index, answer) || !press(index, '\r')) return 'changed'
    } else {
      const number = answer.picks[0] + 1
      if (!(await show(index, number))) return 'changed'
      if (!press(index, String(number))) return 'changed'
    }
    return (await left(index)) ? null : 'stuck'
  }

  /**
   * Answers every question (checked with askQuestions.cleanAnswer): { ok } or { ok: false, reason }: 'busy',
   * 'changed' (not the screen expected), 'stuck' (a key did not do what it does).
   */
  async function answer(asked, answers, { canPress: allowed = () => true } = {}) {
    if (busy) return { ok: false, reason: 'busy' }
    busy = true
    questions = asked
    canPress = allowed
    hold(true)
    try {
      for (const index of asked.keys()) {
        if (!(await until(() => on(index)))) return { ok: false, reason: 'changed' }
        await settle()
        const failed = await answerOne(index, answers[index])
        if (failed) return { ok: false, reason: failed }
      }
      return { ok: true }
    } finally {
      await sleep(releaseMs)
      busy = false
      hold(false)
    }
  }

  return { answer, isAnswering: () => busy }
}

module.exports = { createAntigravityQuestionAnswerer }
