const { LIMITS, clip, oneLine, text, timeOf } = require('./items.js')
const { createTurnUsage } = require('./turnUsage.js')
const { askQuestionsOf, LIMITS: ASK_LIMITS } = require('./askQuestions.js')
const { withFullDetail } = require('../ipc/antigravityPrompts.js')

// Antigravity CLI's compact and full JSONL logs use the same step schema. The USER_REQUEST
// wrapper is also recognized by Orca's Antigravity session scanner (MIT).
// https://github.com/stablyai/orca/blob/main/src/main/ai-vault/session-scanner-antigravity-parser.ts
const REQUEST_OPEN = '<USER_REQUEST>'
const REQUEST_END = /<\/USER_REQUEST>(?=\s*(?:<ADDITIONAL_METADATA>|$))/
const TOOL_SUMMARY_KEYS = [
  'toolSummary', 'CommandLine', 'AbsolutePath', 'TargetFile', 'Path', 'DirectoryPath',
  'Query', 'query', 'Pattern', 'SearchPath', 'URL', 'Url', 'url', 'Description'
]

function userText(content) {
  const prompt = text(content).trim()
  if (!prompt.startsWith(REQUEST_OPEN)) return prompt
  // A truncated envelope must not expose the attached metadata as the user's words.
  const end = REQUEST_END.exec(prompt)
  return end ? prompt.slice(REQUEST_OPEN.length, end.index).trim() : ''
}

function toolCall(call) {
  const name = oneLine(text(call?.name))
  if (!name) return null
  const value = TOOL_SUMMARY_KEYS.map(key => call.args?.[key]).find(value => text(value).trim())
  // The transcript declares calls here. The separate GENERIC rows can contain arbitrary tool output
  // without a call ID. Render the invocation summary without pretending to follow its execution.
  return { name, summary: oneLine(value), input: '', result: '' }
}

// A number key answers, and the choice after the last is agy's own "Write-in..."
const MAX_CHOICES = 8

/** agy's ask_question as the question card's questions, or null (the compact log keeps its input as text) */
function askedQuestions(call) {
  if (call?.name !== 'ask_question' || !Array.isArray(call.args?.questions)) return null
  return askQuestionsOf({
    questions: call.args.questions.map(entry => ({
      question: entry?.question,
      multiSelect: entry?.is_multi_select === true,
      options: Array.isArray(entry?.options) && entry.options.length <= MAX_CHOICES ? entry.options.map(option => {
        // "Red - Warm, vibrant primary color"
        const value = text(option)
        const at = value.indexOf(' - ')
        return at > 0 && at <= ASK_LIMITS.label ? { label: value.slice(0, at), description: value.slice(at + 3) } : { label: value }
      }) : null
    }))
  })
}

/** "A1: Red", one line per answered question */
function givenAnswers(content, count) {
  const given = new Map([...text(content).matchAll(/^A(\d{1,2}): (.+)$/gmu)].map(match => [Number(match[1]), clip(match[2], ASK_LIMITS.answer)]))
  return Array.from({ length: count }, (_, index) => given.get(index + 1) ?? null)
}

const tokens = value => Number.isSafeInteger(value) && value > 0 ? value : 0

function createAntigravityParser() {
  const turns = createTurnUsage()
  // The tool calls of the last step, until a later step says they ended; the questions among them
  let calls = []
  let asked = []

  function feed(line, { older = false } = {}) {
    const items = []
    const step = line?.step_index
    if (!Number.isSafeInteger(step) || step < 0) return { items }
    const time = timeOf(line.created_at)
    if (!older && line.source === 'MODEL' && line.type === 'GENERIC' && calls.length) {
      // Results carry no call id: with several calls in the step only one with answers is the question's
      const isDone = line.status === 'DONE' && /^A1: /m.test(text(line.content))
      if (asked.length && (isDone || calls.length === 1)) {
        const item = asked.shift()
        items.push({ ...item, tool: { ...item.tool, result: isDone ? 'answered' : '', answers: givenAnswers(isDone ? line.content : '', item.tool.question.questions.length),
          ...(isDone ? {} : { isError: true }) } })
      }
      if (calls.length === 1) calls = []
    } else if (!older && (line.type === 'USER_INPUT' || line.type === 'PLANNER_RESPONSE')) {
      // The conversation went on: a question without a result was not answered
      for (const item of asked) items.push({ ...item, tool: { ...item.tool, result: '', isError: true } })
      asked = []
      calls = []
    }
    if (line.source === 'USER_EXPLICIT' && line.type === 'USER_INPUT') {
      const prompt = userText(line.content)
      const hasImage = Array.isArray(line.media) && line.media.some(entry => /^image\//i.test(text(entry?.mime_type)))
      if (prompt || hasImage) {
        const item = { id: `agy-user:${step}`, kind: 'user', time, text: clip(prompt, LIMITS.text), ...(hasImage ? { hasImage } : {}) }
        turns.start(item, { older })
        items.push(item)
      }
    } else if (line.source === 'MODEL' && line.type === 'PLANNER_RESPONSE') {
      const thinking = text(line.thinking)
      if (thinking.trim()) items.push({ id: `agy-thinking:${step}`, kind: 'thinking', time, text: clip(thinking, LIMITS.thinking) })
      const answer = text(line.content)
      if (answer.trim()) items.push({ id: `agy-assistant:${step}`, kind: 'assistant', time, text: clip(answer, LIMITS.text) })
      if (Array.isArray(line.tool_calls)) {
        line.tool_calls.forEach((call, index) => {
          const tool = toolCall(call)
          if (!tool) return
          const question = older ? null : askedQuestions(call)
          const item = { id: `tool:agy-${step}-${index}`, kind: 'tool', time, tool: question ? { name: tool.name, summary: '', input: '', question } : tool }
          items.push(item)
          if (question) asked.push(item)
        })
        if (!older) calls = line.tool_calls
      }

      const uncached = tokens(line.input_tokens)
      const cached = tokens(line.cache_read_tokens)
      const output = tokens(line.output_tokens)
      // Saved steps report uncached input and cache reads separately. Chat's input includes both.
      const input = uncached + cached
      if (input || output) {
        const owner = turns.add(step, { input, cached, output }, { older, at: time })
        if (owner) items.push(owner)
      }
    }
    return { items }
  }

  return {
    feed,
    /** The questions of an ask_question not answered yet, or null */
    question: itemId => asked.find(item => item.id === itemId)?.tool.question ?? null,
    /** The prompt on screen with what the screen cuts, from the tool call that waits for it */
    approval: prompt => withFullDetail(prompt, calls),
    beginOlder: turns.beginOlder, endOlder: turns.endOlder
  }
}

module.exports = { createAntigravityParser }
