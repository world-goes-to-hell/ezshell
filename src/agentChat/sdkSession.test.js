import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createSdkSession } from './sdkSession.js'

function fixture(kind, env = {}) {
  const children = []
  const killTrees = vi.fn()
  const session = createSdkSession({ kind, cwd: process.cwd(), env, changed: vi.fn(), killTrees, resolve: () => kind,
    launch(file, args) {
      const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), sent: [],
        args, file, pid: 42, kill: vi.fn(), emitLine(msg) { this.stdout.write(JSON.stringify(msg) + '\n') } })
      proc.stdin.on('data', buf => proc.sent.push(JSON.parse(String(buf))))
      children.push(proc)
      return proc
    }
  })
  const send = text => session.command({ type: 'send', text })
  const read = () => session.command({ type: 'read' })
  const answer = (key, allow, answers) => session.command({ type: 'answer', key, allow, answers })
  return { session, children, send, read, answer, killTrees }
}

describe('local SDK protocol sessions', () => {
  it('refuses API-key overrides before launching', () => {
    expect(() => fixture('claude', { ANTHROPIC_API_KEY: 'fixture' })).toThrow(/API/)
    expect(() => fixture('codex', { OPENAI_API_KEY: 'fixture' })).toThrow(/API/)
  })
  it('keeps a Claude session across turns and asks before tools', () => {
    const { session, children, send, read, answer, killTrees } = fixture('claude')
    send('hello')
    const [auth] = children
    expect(auth.args).toEqual(['auth','status'])
    auth.emitLine({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' })
    auth.emit('close', 0)
    const cli = children[1]
    expect(cli.sent[0].message.content).toBe('hello')
    expect(cli.args).toContain('stream-json')
    cli.emitLine({ type: 'system', session_id: 'one' })
    cli.emitLine({ type: 'control_request', request_id: 'r', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'pwd' } } })
    expect(read().status).toBe('blocked')
    expect(answer('stale', true)).toBeNull()
    answer(read().request.key, false)
    expect(cli.sent.at(-1).response.response.behavior).toBe('deny')
    cli.emitLine({ type: 'stream_event', event: { index: 0, delta: { type: 'text_delta', text: 'part' } } })
    cli.emitLine({ type: 'assistant', message: { content: [{ type: 'text', text: 'full' }] } })
    cli.emitLine({ type: 'result', subtype: 'success', result: 'full' })
    expect(read().messages.map(m => m.text)).toEqual(['hello', 'full'])
    send('again')
    expect(cli.sent.at(-1).session_id).toBe('one')
    cli.emitLine({ type: 'control_request', request_id: 'q', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'why?' }] } } })
    answer(read().request.key, true, { 'why?': 'test' })
    expect(cli.sent.at(-1).response.response.updatedInput.answers).toEqual({ 'why?': 'test' })
    session.command({ type: 'stop' })
    expect(killTrees).toHaveBeenCalledWith([42])
    expect(cli.kill).toHaveBeenCalled()
    expect(read().request).toBeUndefined()
  })
  it('does not forward a prompt without a subscription login', () => {
    const { children, read, send } = fixture('claude')
    send('test')
    children[0].emitLine({ loggedIn: true, authMethod: 'api_key' })
    children[0].emit('close', 0)
    expect(read().status).toBe('error')
    expect(children).toHaveLength(1)
    expect(children[0].sent).toEqual([])
  })
  it('checks the Codex account before starting a thread and never runs a second prompt concurrently', () => {
    const { children, session, read, send, answer } = fixture('codex')
    send('hello')
    const [cli] = children
    const reply = result => cli.emitLine({ id: cli.sent.at(-1).id, result })
    reply({})
    expect(cli.sent.at(-1).method).toBe('account/read')
    reply({ account: { type: 'chatgpt' } })
    expect(cli.sent.at(-1).params.sandbox).toBe('workspace-write')
    reply({ thread: { id: 't' } })
    expect(cli.sent.at(-1).params.input[0].text).toBe('hello')
    reply({ turn: { id: 'turn' } })
    expect(send('busy')).toBeNull()
    cli.emitLine({ method: 'item/fileChange/requestApproval', id: 30, params: { threadId: 't' } })
    const stale = read().request.key
    cli.emitLine({ method: 'serverRequest/resolved', params: { threadId: 't', requestId: 30 } })
    expect(read().status).toBe('working')
    expect(answer(stale, true)).toBeNull()
    cli.emitLine({ method: 'item/commandExecution/requestApproval', id: 31, params: { threadId: 't', command: 'pwd' } })
    answer(read().request.key, true)
    expect(cli.sent.at(-1)).toEqual({ id: 31, result: { decision: 'accept' } })
    cli.emitLine({ method: 'item/agentMessage/delta', params: { threadId: 't', itemId: 'i', delta: 'a' } })
    cli.emitLine({ method: 'item/completed', params: { threadId: 't', item: { type: 'agentMessage', id: 'i', text: 'abc' } } })
    cli.emitLine({ method: 'turn/completed', params: { threadId: 't', turn: { status: 'completed' } } })
    expect(read().messages.map(m => m.text)).toEqual(['hello', 'abc'])
    expect(session.completion.text).toBe('abc')
    expect(read().status).toBe('idle')
    session.dispose()
  })
  it('blocks Codex API credentials and unrecognized requests', () => {
    const { children, read, send } = fixture('codex')
    send('test')
    const [cli] = children
    cli.emitLine({ id: 1, result: {} })
    cli.emitLine({ id: 55, method: 'unknown' })
    expect(cli.sent.at(-1).error.code).toBe(-32601)
    cli.emitLine({ id: 2, result: { account: { type: 'apiKey' } } })
    expect(read().status).toBe('error')
    expect(cli.sent.some(m => m.method === 'turn/start')).toBe(false)
  })
})
