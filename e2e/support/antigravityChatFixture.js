const fs = require('node:fs')
const path = require('node:path')

const { EZSHELL_TEST_AGY_PROFILE: profile, EZSHELL_TEST_AGY_PANE: pane, EZSHELL_TEST_AGY_SETTINGS: settings } = process.env
const file = name => path.join(profile, `${pane}-agy-${name}`)
const session = pane === '1' ? 'c718ff33-8123-4022-9d6b-a5378ef4b2e0' : '730cf911-aeca-4a90-b73c-441b81967e8b'
const decoy = path.join(profile, 'outside-transcript.jsonl')
const logs = path.join(process.env.USERPROFILE, '.gemini', 'antigravity-cli', 'brain', session, '.system_generated', 'logs')
const transcript = path.join(logs, 'transcript_full.jsonl')
const { statusLine } = JSON.parse(fs.readFileSync(settings, 'utf8'))
fs.writeFileSync(file('status-command'), statusLine.command)
const rule = '─'.repeat(24)
const osc = state => `\x1b]7501;state=${state}:app=antigravity\x07`
let assigned = false
let blocked = false
let modelPicker = false
// The prompts of the real agy 1.6.5 (src/ipc/fixtures/antigravity-prompts/screens.json)
let prompt = null
const COMMAND = 'node -e "console.log(1)" && git status --short && echo the-end-of-the-command'
const QUESTIONS = [
  { question: 'Which color?', is_multi_select: false, options: ['Red - Warm', 'Green - Calm'] },
  { question: 'Which fruits?', is_multi_select: true, options: ['Apple', 'Banana', 'Cherry'] }
]
let draft = ''
let keysRead = 0
let step = 0
const reports = []
let reportsRead = 0

function drawPrompt() {
  const choice = (text, at) => `${prompt.selected === at + 1 ? '> ' : '  '}${at + 1}. ${text}`
  const asked = QUESTIONS[prompt.index]
  const lines = prompt.kind === 'command'
    ? ['Command', '─'.repeat(process.stdout.columns), '', 'Requesting permission for:', '   node -e "console.log(1)" && git...', '', 'Run this command?',
        ...['Yes, run command', 'Yes, and always allow (Persist to settings.json)', 'No, cancel'].map(choice), '', '  ↑/↓ Navigate · tab Amend']
    : ['Question', '─'.repeat(process.stdout.columns), '', `Question ${prompt.index + 1}/2: ${asked.question}`, '',
        ...[...asked.options.map((option, at) => (asked.is_multi_select ? `[${prompt.boxes.includes(at + 1) ? 'x' : ' '}] ` : '') + option), 'Write-in...'].map(choice), '',
        ...(prompt.writing ? ['  Your answer:', '  ' + prompt.text, '', '  enter Submit All · esc Back'] : ['  ↑/↓ Navigate · enter Select · esc Skip'])]
  process.stdout.write('\x1b[2J\x1b[H' + [...lines, 'esc to cancel   ⚑ 1 needs you'].join('\r\n'))
}

function ask(next) {
  prompt = { selected: 1, boxes: [], writing: false, text: '', ...next }
  drawPrompt()
  process.stdout.write(osc('blocked:kind=' + (prompt.kind === 'command' ? 'permission' : 'question')))
}

function endPrompt(result) {
  fs.appendFileSync(file('answers'), JSON.stringify(result) + '\n')
  prompt = null
  draw()
  process.stdout.write(osc('idle'))
  report('idle')
}

function answerPrompt(data) {
  const number = /^[1-9]$/.test(data) ? Number(data) : null
  if (prompt.kind === 'command') {
    if (number && number <= 3) endPrompt(number)
    return
  }
  const asked = QUESTIONS[prompt.index]
  if (prompt.writing && data !== '\r') prompt.text += data.replace(/\x1b\[20[01]~/g, '')
  else if (prompt.index === 0 && number) return ask({ kind: 'question', index: 1, first: asked.options[number - 1] })
  else if (number === 4) Object.assign(prompt, { selected: 4, writing: true })
  else if (number) Object.assign(prompt, { selected: number, boxes: prompt.boxes.includes(number) ? prompt.boxes.filter(box => box !== number) : [...prompt.boxes, number] })
  else if (data === '\r') {
    const second = [...prompt.boxes.sort().map(box => asked.options[box - 1]), ...(prompt.text ? [prompt.text] : [])].join(', ')
    record('MODEL', 'GENERIC', `Created At: now\nA1: ${prompt.first}\nA2: ${second}`)
    return endPrompt([prompt.first, second])
  }
  drawPrompt()
}

function draw() {
  if (draft === '/model') {
    process.stdout.write('\x1b[2J\x1b[H' + [rule, '> /model', rule, '> /model  Set a model',
      '  ↑/↓ Navigate · enter Select · tab Complete', 'esc to cancel     Gemini Neon · high'].join('\r\n') + '\x1b[2;9H')
    return
  }
  const prompt = blocked ? 'Choose how to proceed\r\n> 1. Continue\r\n  2. Cancel\r\n' : ''
  const row = blocked ? 6 : 3
  const footer = blocked ? '↑/↓ Navigate · enter Select · esc Skip' : `${draft ? '' : '? for shortcuts  '}Gemini 3.8 Flash · high`
  process.stdout.write(`\x1b[2J\x1b[Hfixture ready: antigravity ${pane}\r\n${prompt}${rule}\r\n> ${draft}\r\n${rule}\r\n${footer}\x1b[${row};${3 + draft.length}H`)
}

function report(state) {
  const sequence = reports.push(state)
  const request = file(`status-request-${sequence}`)
  fs.writeFileSync(request + '.tmp', JSON.stringify({
    product: 'antigravity', cwd: process.cwd(), session_id: assigned ? session : '', conversation_id: assigned ? session : '',
    transcript_path: decoy, agent_state: state,
    model: { id: 'gemini-4-neon-high', display_name: 'Gemini Neon (High)', effort: 'high', quota_bucket: 'gemini-5h' },
    context_window: { context_window_size: 1048576, used_percentage: 14.24 },
    quota: { '3p-5h': { remaining_fraction: 1 }, 'gemini-5h': { remaining_fraction: 0.75, reset_time: new Date(Date.now() + 7200000).toISOString() },
      'gemini-weekly': { remaining_fraction: 0.4, reset_time: new Date(Date.now() + 400000000).toISOString() } }
  }))
  fs.renameSync(request + '.tmp', request)
}

function record(source, type, content, fields) {
  fs.mkdirSync(logs, { recursive: true })
  fs.appendFileSync(transcript, JSON.stringify({
    step_index: step++, source, type, content, status: 'DONE', created_at: new Date().toISOString(), ...fields
  }) + '\n')
}

function takeKey(data) {
  if (prompt) return answerPrompt(data)
  if (modelPicker) {
    if (data === '\x1b') {
      modelPicker = false
      draw()
    }
    return
  }
  if (blocked) {
    if (data === '1') {
      fs.writeFileSync(file('confirmed'), data)
      blocked = false
      draw()
      process.stdout.write(osc('idle'))
      report('idle')
    }
    return
  }
  if (data.startsWith('\x1b[200~') && data.endsWith('\x1b[201~')) {
    draft = data.slice(6, -6)
    draw()
    return
  }
  if (data !== '\r' || !draft) return
  if (draft === '/model') {
    draft = ''
    modelPicker = true
    process.stdout.write('\x1b[2J\x1b[HSelect a model\r\nKeyboard: ↑/↓ Navigate  enter Select  esc Go Back\r\nGemini Neon · high')
    return
  }
  fs.appendFileSync(file('received'), JSON.stringify(draft) + '\n')
  assigned = true
  record('USER_EXPLICIT', 'USER_INPUT', draft)
  draft = ''
  draw()
  process.stdout.write(osc('working'))
  report('working')
}

process.stdout.write('\x1b]7501;?\x07\x1b[?2004h')
draw()
fs.writeFileSync(file('ready'), '')
process.stdout.write(osc('idle'))
report('idle')
setInterval(() => {
  const result = file(`status-result-${reportsRead + 1}`)
  if (fs.existsSync(result)) {
    const [code, stdout, stderr] = fs.readFileSync(result, 'utf8').trimEnd().split(/\r?\n/)
    fs.appendFileSync(file('reports'), JSON.stringify({ state: reports[reportsRead++], code: Number(code), stdout, stderr }) + '\n')
  }
  if (fs.existsSync(file('keys'))) {
    const bytes = fs.readFileSync(file('keys'), 'utf8')
    const complete = bytes.lastIndexOf('\n') + 1
    for (const line of bytes.slice(keysRead, complete).split('\n').filter(Boolean)) takeKey(JSON.parse(line))
    keysRead = complete
  }
  if (!fs.existsSync(file('action'))) return
  const action = fs.readFileSync(file('action'), 'utf8')
  if (!action) return
  fs.unlinkSync(file('action'))
  if (action === 'finish') {
    record('MODEL', 'PLANNER_RESPONSE', `Answer from Antigravity pane ${pane}.`)
    process.stdout.write(osc('idle'))
    report('idle')
  } else if (action === 'block') {
    blocked = true
    draw()
    process.stdout.write(osc('blocked:kind=question'))
    // Real 1.5.4 may leave the status line idle without tool_confirmation_pending during a question.
    report('idle')
  } else if (action === 'ask-command') {
    record('MODEL', 'PLANNER_RESPONSE', '', { tool_calls: [{ name: 'run_command', args: { CommandLine: COMMAND } }] })
    ask({ kind: 'command' })
  } else if (action === 'ask-question') {
    record('MODEL', 'PLANNER_RESPONSE', '', { tool_calls: [{ name: 'ask_question', args: { questions: QUESTIONS } }] })
    ask({ kind: 'question', index: 0 })
  } else if (action === 'draft') {
    draft = 'typed in the terminal'
    draw()
  } else if (action === 'clear') {
    draft = ''
    draw()
  } else if (action === 'exit') {
    fs.writeFileSync(file('ended'), '')
    process.stdout.write(osc('idle') + '\x1b[?2004l')
    process.exit(0)
  }
}, 40)
