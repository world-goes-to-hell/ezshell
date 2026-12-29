const { askQuestionsOf, LIMITS: ASK_LIMITS } = require('../agentChat/askQuestions.js')

// A chat frame from a linked PC is input: only what the chat draws is taken from it, typed and capped.
// A field that was not sent stays absent ("unchanged"), one sent as null stays null ("cleared").
const MAX_ITEMS = 5000
const MAX_TEXT = 200_000
const MAX_DIFF = 20_000
// What one frame can make the window hold: the newest items up to this many characters
const MAX_FRAME_CHARS = 8_000_000
const ITEM_KINDS = new Set(['user', 'assistant', 'thinking', 'tool', 'notice', 'output'])
const AGENT_KINDS = new Set(['claude', 'codex', 'antigravity'])
const STATES = new Set(['waiting', 'live', 'ended'])
const STATUSES = new Set(['idle', 'starting', 'working', 'blocked', 'error', 'unknown'])

const text = (value, max = MAX_TEXT) => (typeof value === 'string' ? value.slice(0, max) : undefined)
const list = (value, max) => (Array.isArray(value) ? value.slice(0, max) : [])
const lines = (value, max) => list(value, max).filter((line) => typeof line === 'string').map((line) => line.slice(0, 2000))
/** Every character of long lines, over more rows: a cut command must not pass for the whole of it */
const wholeLines = (value) => list(value, 2000).filter((line) => typeof line === 'string').flatMap((line) => line.match(/[^]{1,2000}/g) ?? [''])
/** Diff lines up to a total length */
function diffLines(value) {
  const kept = []
  let length = 0
  for (const line of lines(value, 2000)) {
    length += line.length
    if (length > MAX_DIFF) break
    kept.push(line)
  }
  return kept
}
const questionSize = (question) => (question ? JSON.stringify(question).length : 0)
const sizeOf = (item) => (item.text?.length ?? 0) + (item.tool
  ? item.tool.summary.length + item.tool.input.length + (item.tool.result?.length ?? 0) + (item.tool.diff?.reduce((sum, line) => sum + line.length, 0) ?? 0)
    + questionSize(item.tool.question)
  : 0)

/** Claude's questions, taken apart and put together again as this PC's own transcript reader does */
function cleanQuestion(question) {
  const strings = (value) => value === undefined || typeof value === 'string'
  const shaped = Array.isArray(question?.questions) && question.questions.every((entry) => typeof entry?.question === 'string'
    && strings(entry.header) && Array.isArray(entry.options)
    && entry.options.every((option) => typeof option?.label === 'string' && strings(option.description) && strings(option.preview)))
  return shaped ? askQuestionsOf(question) ?? undefined : undefined
}
function newestWithin(items, budget) {
  let length = 0
  let start = items.length
  while (start > 0 && length + sizeOf(items[start - 1]) <= budget) length += sizeOf(items[--start])
  return items.slice(start)
}
/** Without the keys that have nothing */
const compact = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined))

const isNumber = Number.isFinite
const SUBAGENT_STATUSES = new Set(['starting', 'running', 'completed', 'error', 'stopped', 'unknown'])
const MAX_SUBAGENTS = 64

function cleanLimit(limit) {
  if (!limit || ![limit.before, limit.after, limit.used].every(isNumber)) return undefined
  return { before: limit.before, after: limit.after, used: limit.used, reset: limit.reset === true }
}

/** The tokens of one question, numbers only */
function cleanUsage(usage) {
  if (!usage || ![usage.input, usage.cached, usage.output].every(isNumber)) return undefined
  const limits = compact({ fiveHour: cleanLimit(usage.limits?.fiveHour), sevenDay: cleanLimit(usage.limits?.sevenDay) })
  return compact({
    input: usage.input,
    cached: usage.cached,
    output: usage.output,
    durationMs: isNumber(usage.durationMs) ? usage.durationMs : undefined,
    limits: Object.keys(limits).length ? limits : undefined
  })
}

const cleanSubagents = (agents) => list(agents, MAX_SUBAGENTS)
  .filter((agent) => agent && typeof agent.id === 'string' && agent.id)
  .map((agent) => ({
    id: agent.id.slice(0, 500),
    name: text(agent.name, 80) ?? '',
    task: text(agent.task, 2400) ?? '',
    status: SUBAGENT_STATUSES.has(agent.status) ? agent.status : 'unknown',
    startedAt: isNumber(agent.startedAt) ? agent.startedAt : null,
    finishedAt: isNumber(agent.finishedAt) ? agent.finishedAt : null,
    result: text(agent.result, 6000) ?? ''
  }))

function cleanTool(tool) {
  if (!tool || typeof tool !== 'object') return undefined
  const question = cleanQuestion(tool.question)
  return compact({
    question,
    answers: question && Array.isArray(tool.answers)
      ? question.questions.map((_, index) => text(tool.answers[index], ASK_LIMITS.answer + 1) ?? null)
      : undefined,
    name: text(tool.name, 200) ?? '',
    summary: text(tool.summary, 2000) ?? '',
    input: text(tool.input, 20_000) ?? '',
    result: text(tool.result, 20_000),
    diff: Array.isArray(tool.diff) ? diffLines(tool.diff) : undefined,
    isError: tool.isError === true ? true : undefined
  })
}

function cleanItem(item) {
  if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id || !ITEM_KINDS.has(item.kind)) return null
  return compact({
    id: item.id.slice(0, 200),
    kind: item.kind,
    time: Number.isFinite(item.time) ? item.time : null,
    sentAt: Number.isFinite(item.sentAt) ? item.sentAt : undefined,
    text: text(item.text),
    hasImage: item.hasImage === true ? true : undefined,
    isError: item.isError === true ? true : undefined,
    inboxNotice: item.inboxNotice === true ? true : undefined,
    usage: cleanUsage(item.usage),
    tool: cleanTool(item.tool)
  })
}

function cleanApproval(approval) {
  if (!approval || typeof approval !== 'object' || typeof approval.signature !== 'string') return null
  const detail = wholeLines(approval.detail)
  return compact({
    question: text(approval.question, 4000) ?? null,
    detail: detail.slice(0, 200),
    options: list(approval.options, 20)
      .filter((option) => option && typeof option.key === 'string' && typeof option.label === 'string')
      .map((option) => compact({ key: option.key.slice(0, 4), label: option.label.slice(0, 500), phoneBlocked: option.phoneBlocked === true ? true : undefined })),
    selected: text(approval.selected, 4) ?? null,
    signature: approval.signature.slice(0, 20_000),
    partial: approval.partial === true || detail.length > 200 ? true : undefined,
    usesTerminalInput: approval.usesTerminalInput === true ? true : undefined,
    terminalOnly: approval.terminalOnly === 'folder-trust' ? 'folder-trust' : undefined
  })
}

function cleanChatFrame(frame) {
  if (!frame || typeof frame !== 'object') return {}
  const has = (key) => Object.hasOwn(frame, key)
  return compact({
    reset: frame.reset === true ? true : undefined,
    older: frame.older === true ? true : undefined,
    gone: frame.gone === true ? true : undefined,
    items: Array.isArray(frame.items) ? newestWithin(list(frame.items, MAX_ITEMS).map(cleanItem).filter(Boolean), MAX_FRAME_CHARS) : undefined,
    kind: AGENT_KINDS.has(frame.kind) ? frame.kind : undefined,
    state: STATES.has(frame.state) ? frame.state : undefined,
    status: has('status') ? (STATUSES.has(frame.status) ? frame.status : null) : undefined,
    title: has('title') ? text(frame.title, 200) ?? null : undefined,
    hasOlder: has('hasOlder') ? frame.hasOlder === true : undefined,
    approval: has('approval') ? cleanApproval(frame.approval) : undefined,
    subagents: Array.isArray(frame.subagents) ? cleanSubagents(frame.subagents) : undefined
  })
}

module.exports = { cleanChatFrame }
