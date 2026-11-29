import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createAgentMessages } from './agentMessages.js'

// The message list has a cap (500) and is handed over across updates: at the cap the oldest handled mail
// makes room, so sending does not stop for good (2026-11-29 report). Mail still waiting is kept.
let root
let messages
const clients = []
const woken = []
const urgent = []

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-agent-cap-test-'))
  woken.length = 0
  urgent.length = 0
})

afterEach(async () => {
  await Promise.all(clients.splice(0).map(client => client.close()))
  messages?.stop()
  messages = undefined
  fs.rmSync(root, { recursive: true, force: true })
})

async function agent(kind, shellId) {
  const { env } = messages.register(kind, shellId, root, {})
  const client = new Client({ name: 'ezshell-test', version: '1' })
  clients.push(client)
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [env.EZSHELL_AGENT_MCP_SCRIPT],
    env: { ...process.env, EZSHELL_AGENT_PIPE: env.EZSHELL_AGENT_PIPE, EZSHELL_AGENT_TOKEN: env.EZSHELL_AGENT_TOKEN },
    stderr: 'pipe'
  }))
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args })
    return { error: result.isError ? result.content[0].text : null, ...(result.isError ? {} : JSON.parse(result.content[0].text)) }
  }
  await vi.waitFor(async () => expect((await call('list_agents')).self).toBe(env.EZSHELL_AGENT_ID))
  return { id: env.EZSHELL_AGENT_ID, call }
}

async function pair(options = {}) {
  messages = createAgentMessages({
    ...options,
    notify: () => {},
    isLocked: () => false,
    onInboxChanged: shell => woken.push(shell),
    onUrgentMessage: request => urgent.push(request)
  })
  await messages.ready()
  const lead = await agent('claude', 'local:1')
  const worker = await agent('codex', 'local:2')
  woken.length = 0
  return { lead, worker }
}

describe('agent message cap', () => {
  it('drops the oldest handled message at the cap and keeps sending', async () => {
    const { lead, worker } = await pair()
    const first = await lead.call('send_message', { to: worker.id, text: '처음' })
    await worker.call('acknowledge_message', { message_id: first.id })
    for (let index = 1; index < 500; index++) await lead.call('send_message', { to: worker.id, text: `메시지 ${index}` })
    const next = await lead.call('send_message', { to: worker.id, text: '한도 다음' })
    expect(next.error).toBeNull()
    const inbox = (await worker.call('read_inbox')).messages
    expect(inbox).toHaveLength(500)
    expect(inbox.some(message => message.id === first.id)).toBe(false)
    expect(inbox.at(-1).id).toBe(next.id)
  }, 60_000)

  // docs/plan/2026-11-29-agent-message-storage.md: the count is the user's, and a full list of mail still
  // waiting does not stop sending (the disk keeps what the list drops)
  it('follows the count the user set and keeps sending while every message still waits', async () => {
    const saved = []
    const { lead, worker } = await pair({ messageLimit: () => 3, onMessageSaved: (message, places) => saved.push({ message, places }) })
    const sent = []
    for (let index = 0; index < 5; index++) sent.push(await lead.call('send_message', { to: worker.id, text: `메시지 ${index}` }))
    expect(sent.every(result => result.error === null)).toBe(true)
    expect((await worker.call('read_inbox')).messages).toHaveLength(5)
    // Only handled ones make room: two acknowledged go, the three taken but not answered stay and can be answered
    await worker.call('acknowledge_message', { message_id: sent[0].id })
    await worker.call('acknowledge_message', { message_id: sent[1].id })
    const next = await lead.call('send_message', { to: worker.id, text: '다음' })
    expect(next.error).toBeNull()
    expect(messages.snapshot().messageCount).toBe(4)
    expect(messages.messagesBefore(null, 10).messages.map(message => message.text)).toEqual(['다음', '메시지 4', '메시지 3', '메시지 2'])
    expect((await worker.call('reply_to_message', { message_id: sent[2].id, text: '답' })).error).toBeNull()
    expect([...messages.keptMessageIds()]).not.toContain(sent[2].id)
    // Every send and every change went to the store, with the run id and the sender's folder
    const stored = saved.filter(({ message }) => message.id === next.id)
    expect(stored[0].message).toMatchObject({ runId: expect.any(String), text: '다음' })
    expect(stored[0].places.fromCwd).toBe(root)
    expect(saved.filter(({ message }) => message.id === sent[0].id).map(({ message }) => [Boolean(message.seenAt), message.read])).toEqual([[false, false], [true, false], [true, true]])
  }, 60_000)
})
