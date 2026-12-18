import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createAgentMessages } from './agentMessages.js'

// The AI assistant API (src/assistantApi/) sends through the user's inbox path and reads back the replies
let root
let messages
let locked
const clients = []

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-agent-assistant-test-'))
  locked = false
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

async function start() {
  messages = createAgentMessages({ notify: () => {}, isLocked: () => locked })
  await messages.ready()
  return agent('claude', 'local:1')
}

it('delivers to the agent marked as from the assistant, and follows it from unread to the replies', async () => {
  const worker = await start()
  const { id } = messages.sendFromAssistant({ to: worker.id, text: '오늘 빌드 상태 알려 줘' })
  expect(messages.assistantMessageResult(id)).toMatchObject({ id, to: worker.id, status: 'unread', readAt: null, replies: [] })

  const inbox = (await worker.call('read_inbox')).messages
  expect(inbox.find(message => message.id === id)).toMatchObject({ from: 'user', via: 'assistant', text: '오늘 빌드 상태 알려 줘' })
  expect(messages.assistantMessageResult(id).status).toBe('read')

  expect((await worker.call('reply_to_message', { message_id: id, text: '빌드는 통과했습니다', status: 'deferred' })).error).toBeNull()
  await worker.call('reply_to_message', { message_id: id, text: '배포까지 끝났습니다', status: 'completed' })
  const result = messages.assistantMessageResult(id)
  expect(result.status).toBe('answered')
  expect(result.replies.map(({ text, status }) => ({ text, status }))).toEqual([
    { text: '빌드는 통과했습니다', status: 'deferred' },
    { text: '배포까지 끝났습니다', status: 'completed' }
  ])
})

it('shows the assistant only its own messages', async () => {
  const worker = await start()
  const { id } = messages.sendAsUser({ to: worker.id, text: '사용자가 직접 보낸 글' })
  expect(messages.assistantMessageResult(id)).toBeNull()
  expect(messages.assistantMessageResult('no-such-id')).toBeNull()
  const inbox = (await worker.call('read_inbox')).messages
  expect(inbox.find(message => message.id === id).via).toBeUndefined()
})

it('refuses while locked, to no agent and to the pseudo parties', async () => {
  const worker = await start()
  expect(() => messages.sendFromAssistant({ to: 'user', text: '나에게' })).toThrow('찾을 수 없습니다')
  expect(() => messages.sendFromAssistant({ to: 'ezShell', text: '앱에게' })).toThrow('찾을 수 없습니다')
  expect(() => messages.sendFromAssistant({ to: 'codex-99', text: '없는 에이전트' })).toThrow('찾을 수 없습니다')
  expect(() => messages.sendFromAssistant({ to: worker.id, text: '' })).toThrow('1~8000자')
  locked = true
  expect(() => messages.sendFromAssistant({ to: worker.id, text: '잠긴 동안' })).toThrow('잠금')
})

it('takes a retried request once', async () => {
  const worker = await start()
  const first = messages.sendFromAssistant({ to: worker.id, text: '한 번만', requestId: 'req-1' })
  const again = messages.sendFromAssistant({ to: worker.id, text: '한 번만', requestId: 'req-1' })
  expect(again.id).toBe(first.id)
  expect(() => messages.sendFromAssistant({ to: worker.id, text: '다른 글', requestId: 'req-1' })).toThrow('같은 요청 ID')
})

it('reaches Claude Code and Codex in the app\'s terminals only', async () => {
  const worker = await start()
  const other = await agent('antigravity', 'local:2')
  expect(messages.canReceiveUserMessage(other.id)).toBe(true)
  expect(messages.assistantAgents().map(item => item.id)).toEqual([worker.id])
  expect(() => messages.sendFromAssistant({ to: other.id, text: '다른 종류' })).toThrow('찾을 수 없습니다')
})

it('asks to admit only a new message, and marks a locked refusal', async () => {
  const worker = await start()
  let asked = 0
  const admit = () => { asked += 1; return asked < 2 }
  const first = messages.sendFromAssistant({ to: worker.id, text: '처음', requestId: 'a' }, { admit })
  expect(first.duplicate).toBe(false)
  expect(messages.sendFromAssistant({ to: worker.id, text: '처음', requestId: 'a' }, { admit })).toEqual({ id: first.id, duplicate: true })
  expect(asked).toBe(1)
  expect(() => messages.sendFromAssistant({ to: worker.id, text: '두 번째', requestId: 'b' }, { admit })).toThrow(expect.objectContaining({ code: 'RATE' }))
  locked = true
  expect(() => messages.sendFromAssistant({ to: worker.id, text: '잠금' })).toThrow(expect.objectContaining({ code: 'LOCKED' }))
})
