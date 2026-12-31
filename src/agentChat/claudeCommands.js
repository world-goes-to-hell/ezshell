// Every command and skill a Claude Code in a folder has (its own, the user's, the project's, plugins',
// claude.ai's), asked from the CLI itself: the stream-json `initialize` request answers with the list and
// calls no model. Hooks and MCP servers are off for it, and nothing is kept of the session.
const { spawn } = require('node:child_process')
const { executable } = require('./sdkSession.js')
const { isLocalFilePath } = require('../localKeyPath.js')

const ANSWER_MS = 15_000
const EXIT_MS = 3000
// An older list is still shown at once, and read again behind it
const FRESH_MS = 30_000
const RETRY_MS = 60_000
const MAX_ANSWER = 4 * 1024 * 1024
const MAX_LISTS = 20
const MAX_COMMANDS = 1000
const NAME = /^[^\s/\p{C}]{1,120}$/u
const ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--no-session-persistence', '--strict-mcp-config', '--settings', '{"disableAllHooks":true}']

const oneLine = (value, max) => (typeof value === 'string' ? value : '').replace(/[\s\p{C}]+/gu, ' ').trim().slice(0, max)

function sourceOf(command) {
  if (command.builtin === true) return 'builtin'
  if (command.source === 'project' || command.source === 'user') return command.source
  if (command.source === 'synced') return 'synced'
  return command.name.includes(':') ? 'plugin' : 'user'
}

/** The CLI's answer as the composer's list, or null */
function readCommands(answer) {
  if (!Array.isArray(answer?.commands)) return null
  const found = new Map()
  for (const command of answer.commands.slice(0, MAX_COMMANDS)) {
    if (typeof command?.name !== 'string' || !NAME.test(command.name) || command.name.startsWith('__') || found.has(command.name)) continue
    const source = sourceOf(command)
    let description = typeof command.menuDescription === 'string' ? command.menuDescription : typeof command.description === 'string' ? command.description : ''
    // "(plugin) …" and "… (user)": the list has its own label for where a command comes from
    if (typeof command.descriptionEnding === 'string' && command.descriptionEnding && description.endsWith(command.descriptionEnding)) {
      description = description.slice(0, -command.descriptionEnding.length)
    }
    const plugin = `(${command.name.split(':')[0]}) `
    if (source === 'plugin' && description.startsWith(plugin)) description = description.slice(plugin.length)
    if (/^\(removed\)/i.test(description)) continue
    const args = oneLine(command.argumentHint, 200)
    found.set(command.name, {
      name: '/' + command.name, description: oneLine(description, 160), source,
      ...(args && { args: args.length > 40 ? args.slice(0, 39) + '…' : args }),
      // The CLI's own switches (/clear, /model) do nothing in the middle of a message; its skills do
      ...(source === 'builtin' && typeof command.menuDescription !== 'string' && !command.source && { control: true })
    })
  }
  return found.size ? [...found.values()] : null
}

function askClaude({ cwd, env, launch = spawn, resolve = executable, answerMs = ANSWER_MS }) {
  return new Promise(done => {
    let child
    try {
      child = launch(resolve('claude', env), ARGS, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    } catch {
      done(null)
      return
    }
    let text = ''
    let timer = setTimeout(() => finish(null), answerMs)
    let finished = false
    const finish = list => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      done(list)
      // The end of its input ends the CLI
      try { child.stdin.end() } catch { /* already gone */ }
      timer = setTimeout(() => { try { child.kill() } catch { /* already gone */ } }, EXIT_MS)
      timer.unref?.()
    }
    child.on('error', () => finish(null))
    child.on('exit', () => { finish(null); clearTimeout(timer) })
    child.stdin.on('error', () => {})
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      if (finished) return
      text += chunk
      if (text.length > MAX_ANSWER) { finish(null); return }
      const lines = text.split('\n')
      text = lines.pop()
      for (const line of lines) {
        let message
        try { message = JSON.parse(line) } catch { continue }
        if (message?.type !== 'control_response') continue
        finish(message.response?.subtype === 'success' ? readCommands(message.response.response) : null)
        return
      }
    })
    child.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'commands', request: { subtype: 'initialize' } }) + '\n')
  })
}

/** list({ cwd, env }): the commands there, or null (no CLI to ask, or it did not answer) */
function createClaudeCommands({ ask = askClaude, now = Date.now } = {}) {
  const lists = new Map()
  return {
    async list({ cwd, env }) {
      if (!isLocalFilePath(cwd) || !env) return null
      const key = JSON.stringify([env.CLAUDE_CONFIG_DIR ?? null, cwd])
      const kept = lists.get(key) ?? { list: null, at: -Infinity, reading: null }
      lists.delete(key)
      lists.set(key, kept)
      if (lists.size > MAX_LISTS) lists.delete(lists.keys().next().value)
      if (!kept.reading && now() - kept.at > (kept.list ? FRESH_MS : RETRY_MS)) {
        kept.reading = Promise.resolve(ask({ cwd, env })).catch(() => null).then(list => {
          if (list) kept.list = list
          kept.at = now()
          kept.reading = null
          return kept.list
        })
      }
      return kept.list ?? kept.reading ?? null
    }
  }
}

module.exports = { createClaudeCommands, askClaude, readCommands }
