const { spawn } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const { createInterface } = require('node:readline')
const { setTimeout: delay } = require('node:timers/promises')

const resultFile = process.argv[2]
const report = value => writeFileSync(resultFile, JSON.stringify(value))
const child = spawn(process.env.EZSHELL_CLI_EXE, [process.env.EZSHELL_AGENT_MCP_SCRIPT], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', EZSHELL_AGENT_SHELL_KIND: 'claude' },
  windowsHide: true, stdio: ['pipe', 'pipe', 'inherit']
})
const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
let id = 0
const send = message => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
async function request(method, params) {
  send({ id: ++id, method, params })
  const reply = await replies.next()
  if (reply.done) throw new Error('The agent MCP closed')
  const { result, error } = JSON.parse(reply.value)
  if (error) throw new Error(error.message)
  return result
}
const tool = (name, args = {}) => request('tools/call', { name, arguments: args })
const resultOf = response => {
  if (response.isError) throw new Error(response.content[0].text)
  return JSON.parse(response.content[0].text)
}

async function run() {
  await request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'tomcat-setup-fixture', version: '1' } })
  send({ method: 'notifications/initialized' })
  const connectDeadline = Date.now() + 35_000
  let identity
  do {
    identity = await tool('list_agents')
    if (identity.isError) await delay(200)
  } while (identity.isError && Date.now() < connectDeadline)
  const { self } = resultOf(identity)
  if (!self) throw new Error('The shell-bound agent did not connect')
  const setup = resultOf(await tool('run_prepare_tomcat'))
  report(setup)
  const approvalDeadline = Date.now() + 30_000
  while (Date.now() < approvalDeadline) {
    const { presets } = resultOf(await tool('run_list'))
    if (presets.some(preset => preset.name === setup.name && preset.status !== 'idle')) {
      report(resultOf(await tool('run_wait', { name: setup.name, seconds: 15 })))
      return
    }
    await delay(200)
  }
  throw new Error('The user did not apply the proposed configuration')
}

const timeout = setTimeout(() => child.kill(), 90_000)
const reportError = error => report({ status: 'error', error: error.message })
child.on('error', reportError)
run().catch(reportError).finally(() => { clearTimeout(timeout); child.stdin.end() })
