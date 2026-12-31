// Answers Claude's AskUserQuestion screen from the chat view's question card: main presses the keys, one
// at a time, each only while the screen shows what that key is for (checked with Claude Code 2.1.3xx on
// this PC, 2026-11-23, docs/plan/2026-11-23-chat-claude-question-card.md):
//   - a strip of tabs on top when there are several questions or a checklist: "←  ☒ Color  ☐ Fruits  ✔ Submit  →"
//   - the question, then its numbered choices, then "Type something" and "Chat about this"
//   - single choice: the number picks it and moves on (the only question: answers at once). A typed answer:
//     the number of "Type something" puts the selection there, then the text, then Enter
//   - checklist: a number toggles its box ("[✔]") without moving the selection; a typed answer is typed on the
//     "Type something" row (reached with ↓); the row below it ("Next", last "Submit") with Enter moves on
//   - several questions end on "Review your answers": "● <question>" / "→ <answers>", "❯ 1. Submit answers"
//   - choices with previews (single choice only): the chosen one's preview in a box to the right, no "Type
//     something"; a number only moves the selection, Enter picks it
// Before the last key the answers on that review are compared with the ones chosen; anything unexpected
// stops the run where it is (the window then hands the pane to the terminal).

const { splitOverlayBox, withoutOverlayBox, piecesInOrder } = require('./cliOverlayBox.js')

const compact = text => String(text ?? '').replace(/\s/g, '')
const POINTER = '[❯›>▶]'
const OPTION_ROW = new RegExp(`^\\s*(${POINTER})?\\s*(\\d{1,2})\\.\\s+(?:\\[([ ✔xX✓√])\\]\\s+)?(.*?)\\s*$`, 'u')
const MOVE_ROW = new RegExp(`^\\s*(${POINTER})?\\s+(Next|Submit)\\s*$`, 'u')
// Newer Claude versions put navigation first and drop parts of the hint in narrow panes.
const HINT = /^\s*(?:↑\/↓ to navigate\s*·\s*)?(?:←\/→ to switch\s*·\s*)?(?:Enter to (?:select|submit|chat|confirm)|Space to toggle)\b.*\bEsc to cancel\s*$/i
const ASK_STRIP = /^\s*Ask\s+(?:·\s+\S|.+\s+Submit\s*$)/u
const TAB_STRIP = /^\s*(?:←\s+)?[☐□☒✔]\s+\S/u
const RULE = /^\s*─{8,}/u
const REVIEW = /^\s*Review your answers\s*$/i
const UNANSWERED = /Some questions are unanswered/i
const MORE_LINES = /^\s*[↑↓]\s*\d+\s+more\s+lines?\s*$/iu
// The hint once the "Type something" row takes typing ("ctrl+g to edit in Notepad"): keys sent before it are lost
const EDIT_HINT = /\bctrl\+g to edit\b/i
const SUBMIT_ANSWERS = new RegExp(`^\\s*(${POINTER})?\\s*1\\.\\s+Submit answers\\s*$`, 'u')
// A plugin's notice box over the top right goes first (its "╰──╯" on a blank row read as the question)
const bare = line => withoutOverlayBox(line).replace(/^\s*[│┃|]\s?/u, '').replace(/\s*[│┃|]\s*$/u, '')
// A question whose choices have previews draws the chosen one's preview in a box right of the choices:
// "❯ 1. Icon card      ┌────┐" / "    (Recommended)   │ … │". Its rows are cut where the box starts.
const PREVIEW_TOP = /\S\s{2,}┌─+┐\s*$/u
const PREVIEW_PART = /\s{2,}[┌│└].*$/u
// A session with a name (/rename, --name, a branched conversation: "New ezShell message: … (Branch 4)") keeps
// it under the dialog's key hint: the top edge of the input, "──── name ─", without the line in front when
// the name fills the pane (Claude Code 2.1.358, 2026-12-31)
const SESSION_NAME = /^\s*(?:─+\s+)?[^\s─].*\s─+\s*$/u
const ROWS_UNDER_HINT = 3

/**
 * The dialog's key hint at the end of the screen: { first, last } (its rows: a narrow pane folds it over
 * two), or null. Up to three rows of other text may follow it, but no choice, rule or tab strip: those
 * belong to something else drawn later.
 */
function findHint(rows) {
  let below = 0
  for (let last = rows.length - 1; last >= 0; last--) {
    const row = rows[last]
    if (!row.trim()) continue
    if (HINT.test(row)) return { first: last, last }
    if (last > 0 && HINT.test(rows[last - 1].trim() + ' ' + row.trim())) return { first: last - 1, last }
    if (++below > ROWS_UNDER_HINT) return null
    if (SESSION_NAME.test(row) && !OPTION_ROW.test(row)) continue
    if (OPTION_ROW.test(row) || MOVE_ROW.test(row) || RULE.test(row) ||
        TAB_STRIP.test(row) || ASK_STRIP.test(row)) return null
  }
  return null
}

/**
 * The question screen: { question (its text, spaces removed; null when a low pane scrolled it off),
 * options: [{ number, checked, text }], pointer (number, 'move' on Next / Submit, or null) }, or null.
 * When a notice box covers the end of the question's rows (cliOverlayBox.js): `cut`, and `parts`, the
 * text each row still shows; a choice whose row it covers has `cut` too (its label shows in part).
 */
function readQuestionScreen(lines) {
  const preview = lines.some(line => PREVIEW_TOP.test(String(line ?? '')))
  const shown = lines.map(line => (preview ? String(line ?? '').replace(PREVIEW_PART, '') : line))
  const rows = shown.map(bare)
  const covered = shown.map((line, index) => splitOverlayBox(line).cut && Boolean(rows[index].trim()))
  // A narrow pane folds the hint over two rows ("… navigate ·" / "Esc to cancel")
  const hint = rows.findLastIndex((row, index) => HINT.test(row) || HINT.test(row.trimEnd() + ' ' + (rows[index + 1] ?? '').trim()))
  if (hint < 0) return null
  // The dialog starts at its strip of tabs (shown even for one question: " ☐ Color "). A low pane scrolls
  // the strip and the question off once the selection goes down: then the choices start at the last "1."
  // (whose labels the caller compares; a numbered list of the conversation above comes earlier)
  const strip = rows.slice(0, hint).findLastIndex(row => TAB_STRIP.test(row) || ASK_STRIP.test(row))
  if (/\benter to confirm\b/i.test(rows[hint]) && !ASK_STRIP.test(rows[strip] ?? '')) return null
  const firstOption = strip >= 0
    ? rows.findIndex((row, index) => index > strip && index < hint && OPTION_ROW.test(row))
    : rows.slice(0, hint).findLastIndex(row => OPTION_ROW.exec(row)?.[2] === '1')
  if (firstOption < 0 || SUBMIT_ANSWERS.test(rows[firstOption])) return null
  const questionRows = strip >= 0 ? rows.slice(strip + 1, firstOption).filter(row => row.trim()) : null
  const question = questionRows ? questionRows.join('') : null
  const cut = strip >= 0 && covered.slice(strip + 1, firstOption).some(Boolean)
  const options = []
  let pointer = null
  let last = null
  for (let index = firstOption; index < hint; index++) {
    const row = rows[index]
    const option = OPTION_ROW.exec(row)
    const move = MOVE_ROW.exec(row)
    if (option) {
      last = { number: Number(option[2]), checked: option[3] === undefined ? null : option[3] !== ' ', text: option[4], ...(covered[index] ? { cut: true } : {}) }
      options.push(last)
      if (option[1]) pointer = last.number
    } else if (move) {
      last = null
      if (move[1]) pointer = 'move'
    } else if (RULE.test(row) || !row.trim()) {
      last = null
    } else if (last && /^\s{2,}\S/.test(row)) {
      // An indented line under a choice: its description, or its own text wrapped
      last.more = (last.more ?? '') + row.trim()
    }
  }
  return { question: question === null ? null : compact(question), options, pointer, preview,
    ...(cut ? { cut: true, parts: questionRows.map(compact) } : {}) }
}

/**
 * The review before submitting: { entries: [{ question, answer }] (spaces removed), unanswered, ready }, or
 * null. An entry a notice box covers in part has `cut`, and the pieces its rows still show.
 */
function readReview(lines) {
  const rows = lines.map(bare)
  // The Ask layout identifies each answer by its short header. Never submit a partial review.
  const ask = rows.findLastIndex(row => ASK_STRIP.test(row))
  if (ask >= 0) {
    const submit = rows.findLastIndex(row => SUBMIT_ANSWERS.test(row))
    const hint = findHint(rows)
    if (submit <= ask || !/^\s*2\.\s+Cancel\s*$/i.test(rows[submit + 1] ?? '') ||
        !(hint?.first > submit + 1) || rows.slice(submit + 2, hint.first).some(row => row.trim())) return null
    const entries = []
    for (const row of rows.slice(ask + 1, submit)) {
      if (!row.trim()) continue
      const pair = /^\s*(.+?):\s+(.+?)\s*$/u.exec(row)
      if (pair) entries.push({ header: compact(pair[1]), answer: compact(pair[2]) })
      else if (entries.length) entries.at(-1).answer += compact(row)
      else return null
    }
    return { entries, byHeader: true, unanswered: rows.slice(ask).some(row => UNANSWERED.test(row)),
      ready: Boolean(SUBMIT_ANSWERS.exec(rows[submit])[1]) }
  }
  let start = rows.findLastIndex(row => REVIEW.test(row))
  if (start < 0) {
    // A low pane scrolled the heading off: the review fills the pane then, its "↑ N more lines" right above
    // Submit (real CLI at 80×16). A partly shown first entry has no "●" and is not read: then it is missed.
    const submit = rows.findIndex(row => SUBMIT_ANSWERS.test(row))
    if (submit < 1 || !MORE_LINES.test(rows[submit - 1]) || !rows[submit - 1].includes('↑')) return null
  }
  const entries = []
  let current = null
  let ready = false
  for (let index = start + 1; index < rows.length; index++) {
    const row = rows[index]
    const submit = SUBMIT_ANSWERS.exec(row)
    if (submit) { ready = Boolean(submit[1]); break }
    // A low pane says what scrolled off ("↑ 2 more lines"): not text of an answer (a hidden entry is missed
    // by the caller's check of each question)
    if (MORE_LINES.test(row)) continue
    const question = /^\s*●\s+(.*)$/u.exec(row)
    const answer = /^\s*→\s*(.*)$/u.exec(row)
    let piece = null
    if (question) {
      current = { question: compact(question[1]), answer: null, questionParts: [compact(question[1])], answerParts: [], cut: false }
      entries.push(current)
    } else if (answer && current) {
      current.answer = compact(answer[1])
      current.answerParts.push(current.answer)
    } else if (current && row.trim()) {
      piece = compact(row)
      if (current.answer === null) { current.question += piece; current.questionParts.push(piece) }
      else { current.answer += piece; current.answerParts.push(piece) }
    }
    if (current && row.trim() && splitOverlayBox(lines[index]).cut) current.cut = true
  }
  return {
    entries: entries.map(({ question, answer, questionParts, answerParts, cut }) => (cut ? { question, answer, cut, questionParts, answerParts } : { question, answer })),
    unanswered: rows.some(row => UNANSWERED.test(row)), ready
  }
}

// A review entry for a question: its text, or the pieces left showing by a notice box over it
const reviewQuestionFits = (entry, question) => entry.header ? entry.header === compact(question.header) : (entry.cut
  ? piecesInOrder(entry.questionParts, compact(question.question)) : entry.question === compact(question.question))
const reviewAnswerFits = (entry, expected) => (entry.cut
  ? entry.answer !== null && piecesInOrder(entry.answerParts, compact(expected)) : sameAnswer(entry.answer, expected))

/** What the review shows for an answer: the picked labels in the list's order, then the typed text */
function reviewText(question, answer) {
  return [...answer.picks.map(pick => question.options[pick].label), ...(answer.other ? [answer.other] : [])].join(', ')
}

function sameAnswer(shown, expected) {
  return shown !== null && shown === compact(expected)
}

/**
 * lines(): the agent's screen; write(keys) → bool; hold(on): keep the inbox wake and chat lines out;
 * appCursor(): arrows as ESC O.
 */
function createClaudeQuestionAnswerer({ lines, write, hold = () => {}, appCursor = () => false, pollMs = 40, stepTimeout = 2000, quietMs = 90, goneMs = 400, releaseMs = 400 }) {
  const sleep = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.() })
  let activeQuestions = null
  // Asked before every key: an answer from another device stops once that device may no longer give it
  let canPress = () => true
  const press1 = key => canPress() && write(key)

  async function until(check, timeout = stepTimeout) {
    const end = Date.now() + timeout
    for (;;) {
      const value = check()
      if (value) return value
      if (Date.now() >= end) return null
      await sleep(pollMs)
    }
  }
  // Claude repaints its dialog in pieces after a key: read once the screen has stopped changing
  async function settle() {
    let last = lines().join('\n')
    for (let tries = 0; tries < 20; tries++) {
      await sleep(quietMs)
      const now = lines().join('\n')
      if (now === last) return
      last = now
    }
  }
  const arrow = direction => (appCursor() ? '\x1bO' : '\x1b[') + direction
  // Beside a preview box a long label goes on in the next row (there are no descriptions there)
  // A choice a notice box covers in part shows the beginning of its label
  const labelsMatch = (screen, question) => question.options.every((option, index) => {
    const row = screen.options.find(entry => entry.number === index + 1)
    return compact(row?.text) === compact(option.label) || (screen.preview && compact((row?.text ?? '') + (row?.more ?? '')) === compact(option.label)) ||
      (row?.cut === true && Boolean(compact(row.text)) && compact(option.label).startsWith(compact(row.text)))
  })
  // The question on screen: by its text (a notice drawn over the dialog's right side may follow it on
  // the row), or, once a low pane scrolled the text off, by a list of choices unique in the dialog. A notice
  // box over the end of its rows leaves pieces of the text: those in order and the choices, for one
  // question of the batch only.
  const on = question => {
    const screen = readQuestionScreen(lines())
    if (!screen) return null
    if (screen.cut) {
      const fits = candidate => piecesInOrder(screen.parts, compact(candidate.question)) && labelsMatch(screen, candidate)
      return fits(question) && activeQuestions.filter(fits).length === 1 ? screen : null
    }
    if (screen.question !== null) return screen.question.startsWith(compact(question.question)) ? screen : null
    const matches = activeQuestions.filter(candidate => labelsMatch(screen, candidate))
    return matches.length === 1 && matches[0] === question ? screen : null
  }
  const writeFor = (question, key) => on(question) && press1(key)
  /** A key while `question` shows, then the screen it led to once `done(screen)` says so */
  async function press(question, key, done) {
    if (!writeFor(question, key)) return null
    const after = await until(() => { const screen = on(question); return screen && done(screen) ? screen : null })
    if (after) await settle()
    return after
  }
  async function moveDownTo(question, target) {
    for (let step = 0; step < 20; step++) {
      const screen = on(question)
      if (!screen) return false
      if (screen.pointer === target) return true
      const before = screen.pointer
      if (!(await press(question, arrow('B'), now => now.pointer !== before))) return false
    }
    return false
  }
  const typeRow = (screen, question) => screen.options.find(option => option.number === question.options.length + 1)
  const typed = (screen, question, text) => {
    const row = typeRow(screen, question)
    return row && compact(row.text + (row.more ?? '')) === compact(text)
  }
  /**
   * Types the answer into the "Type something" row (the selection is on it): once the row takes typing,
   * then waits for the text to show. The hint may be missing in another CLI version: then a short wait.
   */
  async function typeOther(question, text) {
    await until(() => EDIT_HINT.test(lines().join(' ')), 1000)
    await settle()
    return press(question, text, screen => typed(screen, question, text))
  }
  /** Moves past `question`: the screen shows another question, the review, or no question at all */
  const leaves = question => until(() => !on(question))

  async function single(question, answer) {
    // With previews the number only moves the selection (its preview shows) and Enter picks it; there is
    // no "Type something" row
    if (on(question)?.preview) {
      const number = answer.picks[0] + 1
      if (answer.other || !number) return 'changed'
      if (!(await press(question, String(number), screen => screen.pointer === number))) return 'stuck'
      if (!writeFor(question, '\r')) return 'changed'
      return (await leaves(question)) ? null : 'stuck'
    }
    if (!answer.other) {
      if (!writeFor(question, String(answer.picks[0] + 1))) return 'changed'
      return (await leaves(question)) ? null : 'stuck'
    }
    const typeNumber = question.options.length + 1
    if (!(await press(question, String(typeNumber), screen => screen.pointer === typeNumber))) return 'stuck'
    if (!(await typeOther(question, answer.other))) return 'stuck'
    if (!writeFor(question, '\r')) return 'changed'
    return (await leaves(question)) ? null : 'stuck'
  }

  async function checklist(question, answer) {
    const screen = on(question)
    if (!screen) return 'changed'
    for (const [index] of question.options.entries()) {
      const want = answer.picks.includes(index)
      const box = on(question)?.options.find(option => option.number === index + 1)
      if (!box || box.checked === null) return 'changed'
      if (box.checked === want) continue
      const isSet = now => now.options.find(option => option.number === index + 1)?.checked === want
      // A busy Claude can lose the key pressed right after it moved to this question (seen once with the real
      // CLI): pressed once more while the box still shows the old mark
      const flipped = await press(question, String(index + 1), isSet) ?? await press(question, String(index + 1), isSet)
      if (!flipped) return 'stuck'
    }
    if (answer.other) {
      if (!(await moveDownTo(question, question.options.length + 1))) return 'stuck'
      if (!(await typeOther(question, answer.other))) return 'stuck'
    }
    if (!(await moveDownTo(question, 'move'))) return 'stuck'
    // The only question may be sent without a review: the boxes on screen must be the picks (a low pane may
    // have scrolled some off; each was read when it was set)
    await settle()
    const boxes = on(question)?.options ?? []
    if (boxes.some(box => box.number <= question.options.length && box.checked !== answer.picks.includes(box.number - 1))) return 'mismatch'
    if (!writeFor(question, '\r')) return 'changed'
    return (await leaves(question)) ? null : 'stuck'
  }

  /**
   * The only question, a checklist: its Submit row sends the answer at once (Claude Code 2.1.358; older
   * versions showed the review). True once no dialog has been on screen for a while.
   */
  async function sentWithoutReview() {
    const open = () => { const rows = lines(); return Boolean(readReview(rows) || readQuestionScreen(rows) || findHint(rows.map(bare))) }
    if (!(await until(() => readReview(lines()) || !open())) || open()) return false
    return !(await until(open, goneMs))
  }

  async function submitReview(questions, answers) {
    if (questions.length === 1 && await sentWithoutReview()) return null
    const review = await until(() => readReview(lines()))
    if (!review) return 'stuck'
    await settle()
    const now = readReview(lines())
    if (!now || now.unanswered || !now.ready || (now.byHeader && now.entries.length !== questions.length)) return 'mismatch'
    for (const [index, question] of questions.entries()) {
      // One entry for the question, and (pieces of a covered one fitting several) for it alone
      const entries = now.entries.filter(item => reviewQuestionFits(item, question) && questions.filter(other => reviewQuestionFits(item, other)).length === 1)
      if (entries.length !== 1 || !reviewAnswerFits(entries[0], reviewText(question, answers[index]))) return 'mismatch'
    }
    if (!press1('1')) return 'changed'
    return (await until(() => !readReview(lines()))) ? null : 'stuck'
  }

  /**
   * Answers every question (answers checked with askQuestions.cleanAnswer): { ok } or { ok: false, reason }
   * ('busy', 'changed': not the screen expected, 'stuck': a key did not do what it does, 'mismatch': the
   * review differs from the answers chosen, nothing submitted). `allowed`: asked before each key.
   */
  async function answer(questions, answers, { canPress: allowed = () => true } = {}) {
    if (activeQuestions) return { ok: false, reason: 'busy' }
    activeQuestions = questions
    canPress = allowed
    hold(true)
    try {
      for (const [index, question] of questions.entries()) {
        if (!(await until(() => on(question)))) return { ok: false, reason: 'changed' }
        await settle()
        const failed = question.multiSelect ? await checklist(question, answers[index]) : await single(question, answers[index])
        if (failed) return { ok: false, reason: failed }
      }
      // The only question, a single choice: its number answered it (no review)
      const direct = questions.length === 1 && !questions[0].multiSelect
      const failed = direct ? null : await submitReview(questions, answers)
      return failed ? { ok: false, reason: failed } : { ok: true }
    } finally {
      await sleep(releaseMs)
      activeQuestions = null
      hold(false)
    }
  }

  return { answer, isAnswering: () => activeQuestions !== null }
}

module.exports = { createClaudeQuestionAnswerer, readQuestionScreen, readReview, reviewText, findHint, ASK_STRIP }
