// The confirmation screens of the Antigravity CLI (agy), read for the chat view's cards. Checked with the
// real agy 1.6.5 (src/ipc/fixtures/antigravity-prompts/screens.json, docs/plan/2026-12-29-agy-question-cards.md):
//
//   Command                              <- title, then a rule over the whole width
//   ──────────────
//   Requesting permission for:
//      git --version                     <- agy cuts a long command with "..."
//   Run this command?
//   > 1. Yes, run command                <- a number answers at once
//     4. No, cancel                      <- a wrapped choice goes on at the first column
//
//     ↑/↓ Navigate · tab Amend
//   esc to cancel        auto · Gemini Neon · low
//
// Only a prompt whose key hint sits right above agy's own footer, at the bottom of the screen, counts: the
// same text inside the conversation always has the composer under it. Anything else is left to the terminal.

const FOOTER = /^esc to cancel\b/i
const HINT = /^\s*(?:↑\/↓ Navigate\b|enter (?:Submit|Next|Select)\b.*\besc Back\b)/iu
const OPTION = /^(> | {2})([1-9])\. (\S.*)$/u
const MORE = /^\s*([↑↓]) \d+ more\s*$/u
const QUESTION = /^Question ([1-9]\d?)\/([1-9]\d?):\s*(.*)$/iu
const CHECKBOX = /^\[([ xX✓✔])\] (.*)$/u
const WRITE_IN = /^Write-in\b/i
const CUT_DIFF = /^\s*… \d+ more lines?\b/u
const DIFF_ROW = /^\s*\d+\s+([-+])\s{0,2}(.*)$/u
const TITLES = { command: /^Command$/i, file: /^(?:Create file|Pending edit|Edit file|Delete file)$/i, tool: /^Tool$/i }
const MAX_DETAIL_LINES = 180
const MAX_DETAIL_CHARS = 16_000

/** A prompt the cards cannot show: answered in the terminal */
const ANTIGRAVITY_TERMINAL = Object.freeze({ question: null, detail: [], options: [], selected: null, signature: 'antigravity-terminal', usesTerminalInput: true })

const compact = text => String(text ?? '').replace(/\s/g, '')

/** The numbered choices ending at row `end`: { start, options, selected, above, below } or null */
function readOptions(rows, end) {
  let top = end
  while (top > 0 && rows[top - 1].trim()) top--
  let start = top
  while (start <= end && !OPTION.test(rows[start]) && !(MORE.test(rows[start]) && rows[start].includes('↑'))) start++
  const options = []
  let selected = null
  let above = false
  let below = false
  for (let row = start; row <= end; row++) {
    const more = MORE.exec(rows[row])
    const option = OPTION.exec(rows[row])
    if (more) {
      if (more[1] === '↑' && !options.length) above = true
      else if (more[1] === '↓' && row === end) below = true
      else return null
    } else if (option) {
      const number = Number(option[2])
      if (options.length ? number !== options.at(-1).number + 1 : !above && number !== 1) return null
      options.push({ number, label: option[3] })
      if (option[1] === '> ') {
        if (selected !== null) return null
        selected = number
      }
    } else if (options.length && /^\S/u.test(rows[row])) {
      options.at(-1).label += ' ' + rows[row].trim()
    } else return null
  }
  return options.length && selected !== null ? { top, start, options, selected, above, below } : null
}

/**
 * The prompt at the bottom of the screen, or null:
 * { type: 'permission', kind, question, detail, options: [{ key, label }], selected, partial, command?, file? }
 * { type: 'question', index, total, question, options: [{ number, label, checked }], selected, above, below,
 *   writing, typed }
 */
function readAntigravityPrompt(lines, cols) {
  const rows = lines.map(line => String(line ?? '').trimEnd())
  const footer = rows.findLastIndex(row => row)
  if (footer < 4 || !FOOTER.test(rows[footer]) || !HINT.test(rows[footer - 1])) return null
  let end = footer - 2
  const answerRow = rows.slice(0, footer - 1).findLastIndex(row => /^ {2}Your answer:$/i.test(row))
  const writing = answerRow >= 0 && /\besc Back\b/i.test(rows[footer - 1])
  const typed = writing ? compact(rows.slice(answerRow + 1, footer - 1).join('')) : null
  if (writing) end = answerRow - 1
  while (end > 0 && !rows[end]) end--
  const choices = readOptions(rows, end)
  if (!choices) return null
  const { top, start, options, selected, above, below } = choices

  if (start === top) {
    // A question of the agent: its text stands apart from the choices
    let last = top - 1
    while (last >= 0 && !rows[last]) last--
    let first = last
    while (first > 0 && rows[first - 1]) first--
    const head = QUESTION.exec(rows.slice(Math.max(0, first), last + 1).join(' '))
    if (!head || Number(head[1]) > Number(head[2])) return null
    return {
      type: 'question', index: Number(head[1]), total: Number(head[2]), question: head[3].trim(),
      options: options.map(({ number, label }) => {
        const box = CHECKBOX.exec(label)
        return { number, label: box ? box[2] : label, checked: box ? box[1] !== ' ' : null }
      }),
      selected, above, below, writing, typed
    }
  }

  const question = rows.slice(top, start).join(' ').trim()
  if (writing || above || below || options.length < 2 || !question.endsWith('?')) return null
  // Up to the rule under the title. A command's own text can hold a title and a rule too (agy draws its line
  // breaks as they are), so the first one counts and another one makes it a part. A low pane scrolls the title off
  const rules = rows.slice(0, top).flatMap((row, index) => (/^─{8,}$/u.test(row) && row.length >= cols - 1 ? [index] : []))
  const kindAt = index => Object.keys(TITLES).find(name => TITLES[name].test(rows[index - 1]?.trim() ?? '')) ?? null
  const rule = rules.find(kindAt) ?? rules.at(-1) ?? -1
  const kind = rule > 0 ? kindAt(rule) : null
  const body = rows.slice(rule + 1, top)
  // The real choices stand above these: a choice quotes the command, whose text can look like choices
  if (body.some(row => /^> [1-9]\. /.test(row))) return null
  while (body.length && !body[0]) body.shift()
  while (body.length && !body.at(-1)) body.pop()
  const requested = body.findIndex(row => /^Requesting permission for:$/i.test(row))
  const command = requested >= 0 ? body.slice(requested + 1).join('\n').trim() : null
  const diff = body.map(row => DIFF_ROW.exec(row)).filter(Boolean)
  const file = kind === 'file' && body.length
    ? { cut: body[0].length >= cols, path: body[0].replace(/\s{2,}[+-]\d+(?:\s+[+-]\d+)*$/u, '').trim(), rows: diff.map(([, sign, text]) => ({ sign, text })) } : null
  return {
    type: 'permission', kind, question, selected: String(selected),
    detail: command !== null ? command.split('\n').map(row => row.trim()) : body,
    options: options.map(({ number, label }) => ({ key: String(number), label })),
    partial: kind === null || rules.at(-1) > rule || (command === null && /^Run this command\?$/i.test(question)) || body.some(row => CUT_DIFF.test(row)) || Boolean(command?.endsWith('...')),
    ...(command !== null ? { command } : {}), ...(file ? { file } : {})
  }
}

const str = value => (typeof value === 'string' ? value : '')
const linesOf = value => str(value).replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')

/** All of a file change as the transcript has it, or null for a tool whose input is not known */
function changeOf({ name, args }) {
  if (name === 'write_file' && typeof args?.Content === 'string') return linesOf(args.Content).map(text => ({ sign: '+', text }))
  if (name === 'edit_file' && typeof args?.Target === 'string' && typeof args?.Replacement === 'string') {
    return [...linesOf(args.Target).map(text => ({ sign: '-', text })), ...(args.Replacement ? linesOf(args.Replacement).map(text => ({ sign: '+', text })) : [])]
  }
  return null
}

function limited(prompt, detail) {
  const kept = []
  let size = 0
  for (const line of detail) {
    if (kept.length >= MAX_DETAIL_LINES || size + line.length > MAX_DETAIL_CHARS) return { ...prompt, detail: kept, partial: true }
    kept.push(line)
    size += line.length
  }
  return { ...prompt, detail: kept, partial: false }
}

/**
 * The prompt with the whole command or file change. agy writes the tool call into the transcript before it
 * asks, so what the screen cuts is there. `calls`: the tool calls of the agent's last step. Only a call that
 * agrees with everything the screen shows is used, and only when no other one does. A file change shown whole
 * stays as it is.
 */
function withFullDetail(prompt, calls) {
  if (prompt?.command !== undefined) {
    const shown = compact(prompt.command)
    const cut = shown.endsWith('...') ? shown.slice(0, -3) : null
    const full = new Set(calls.filter(call => call?.name === 'run_command').map(call => str(call.args?.CommandLine)).filter(line => {
      const text = compact(line)
      return text && (text === shown || (cut && text.startsWith(cut)))
    }))
    return full.size === 1 ? limited(prompt, linesOf([...full][0])) : prompt
  }
  if (prompt?.partial && prompt.file?.path && prompt.file.rows.length) {
    const path = compact(prompt.file.path)
    const same = calls.filter(call => {
      const target = compact(call?.args?.Path)
      return prompt.file.cut ? target.startsWith(path) : target === path
    })
    const change = same.length === 1 ? changeOf(same[0]) : null
    if (!change) return prompt
    // The rows in their order (a long one is cut at the pane's edge); removed and added lines may alternate
    const agrees = ['-', '+'].every(sign => {
      const lines = change.filter(line => line.sign === sign)
      let next = 0
      return prompt.file.rows.filter(row => row.sign === sign).every(row => {
        while (next < lines.length && !compact(lines[next].text).startsWith(compact(row.text))) next++
        return next++ < lines.length
      })
    })
    return agrees ? limited(prompt, [str(same[0].args.Path), ...change.map(line => `${line.sign} ${line.text}`)]) : prompt
  }
  return prompt
}

module.exports = { readAntigravityPrompt, withFullDetail, compact, WRITE_IN, ANTIGRAVITY_TERMINAL }
