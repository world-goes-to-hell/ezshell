import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { askClaude, createClaudeCommands, readCommands } from './claudeCommands.js'

const answer = {
  commands: [
    { name: 'q-copy', description: '질문 복사 (user)', argumentHint: '', source: 'user', descriptionEnding: ' (user)' },
    { name: '한글명령', description: '프로젝트 (project)', argumentHint: '[x]', source: 'project', descriptionEnding: ' (project)' },
    { name: 'superpowers:brainstorming', description: '(superpowers) 설계\n먼저', argumentHint: '' },
    { name: 'pdf', description: 'PDF (claude.ai sync)', argumentHint: '', source: 'synced', descriptionEnding: ' (claude.ai sync)' },
    { name: 'code-review', description: '긴 설명', menuDescription: '리뷰', argumentHint: '[' + 'x'.repeat(80) + ']', builtin: true },
    { name: 'clear', description: '새 대화', argumentHint: '', builtin: true },
    { name: '__remote-workflow', description: 'x', builtin: true },
    { name: 'agents', description: '(removed) x', builtin: true },
    { name: 'bad name', description: 'x' }, { name: 'a/b', description: 'x' }, { name: 'esc\u001b', description: 'x' }, null, { name: 3 }
  ]
}

function fakeCli() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: vi.fn() })
  return { child, launch: vi.fn(() => child) }
}

describe('Claude\'s own list of commands', () => {
  it('keeps names, one line of text and where each comes from', () => {
    expect(readCommands(answer)).toEqual([
      { name: '/q-copy', description: '질문 복사', source: 'user' },
      { name: '/한글명령', description: '프로젝트', source: 'project', args: '[x]' },
      { name: '/superpowers:brainstorming', description: '설계 먼저', source: 'plugin' },
      { name: '/pdf', description: 'PDF', source: 'synced' },
      { name: '/code-review', description: '리뷰', source: 'builtin', args: '[' + 'x'.repeat(38) + '…' },
      { name: '/clear', description: '새 대화', source: 'builtin', control: true }
    ])
    expect(readCommands({})).toBeNull()
    expect(readCommands({ commands: [] })).toBeNull()
  })

  it('asks without hooks, MCP servers or a prompt, and ends the CLI', async () => {
    const { child, launch } = fakeCli()
    const list = askClaude({ cwd: 'C:\\repo', env: {}, launch, resolve: () => 'claude.exe' })
    const [file, args, options] = launch.mock.calls[0]
    expect(file).toBe('claude.exe')
    expect(args).toEqual(expect.arrayContaining(['--strict-mcp-config', '--no-session-persistence', '{"disableAllHooks":true}']))
    expect(options).toMatchObject({ cwd: 'C:\\repo', windowsHide: true })
    expect(options.shell).toBeUndefined()
    const sent = String(child.stdin.read()).trim().split('\n').map(line => JSON.parse(line))
    expect(sent.map(message => message.request?.subtype)).toEqual(['initialize'])
    const line = '{"type":"system"}\nnot json\n' + JSON.stringify({ type: 'control_response', response: { subtype: 'success', response: answer } }) + '\n'
    child.stdout.write(line.slice(0, 60))
    child.stdout.write(line.slice(60))
    expect(await list).toHaveLength(6)
    expect(child.stdin.writableEnded).toBe(true)
    child.emit('exit', 0)
  })

  it('answers null when the CLI is missing, refuses, ends or stays silent', async () => {
    expect(await askClaude({ cwd: 'C:\\repo', env: {}, resolve: () => { throw new Error('none') } })).toBeNull()
    const ended = fakeCli()
    const first = askClaude({ cwd: 'C:\\repo', env: {}, launch: ended.launch, resolve: () => 'c' })
    ended.child.emit('exit', 1)
    expect(await first).toBeNull()
    const refused = fakeCli()
    const second = askClaude({ cwd: 'C:\\repo', env: {}, launch: refused.launch, resolve: () => 'c' })
    refused.child.stdout.write('{"type":"control_response","response":{"subtype":"error"}}\n')
    expect(await second).toBeNull()
    const silent = fakeCli()
    expect(await askClaude({ cwd: 'C:\\repo', env: {}, launch: silent.launch, resolve: () => 'c', answerMs: 20 })).toBeNull()
  })

  it('asks once per account and folder, shows an old list at once, and never asks for a network folder', async () => {
    let time = 0
    let version = 0
    const ask = vi.fn(async () => [{ name: '/v' + ++version }])
    const commands = createClaudeCommands({ ask, now: () => time })
    const [one, two] = await Promise.all([commands.list({ cwd: 'C:\\a', env: {} }), commands.list({ cwd: 'C:\\a', env: {} })])
    expect([one, two, ask.mock.calls.length]).toEqual([[{ name: '/v1' }], [{ name: '/v1' }], 1])
    await commands.list({ cwd: 'C:\\a', env: { CLAUDE_CONFIG_DIR: 'C:\\other' } })
    expect(ask).toHaveBeenCalledTimes(2)
    time = 31_000
    expect(await commands.list({ cwd: 'C:\\a', env: {} })).toEqual([{ name: '/v1' }])
    await new Promise(resolve => setTimeout(resolve))
    expect(await commands.list({ cwd: 'C:\\a', env: {} })).toEqual([{ name: '/v3' }])
    expect(await commands.list({ cwd: '\\\\host\\share', env: {} })).toBeNull()
    expect(await commands.list({ cwd: null, env: {} })).toBeNull()
    expect(await commands.list({ cwd: 'C:\\a', env: null })).toBeNull()
    expect(ask).toHaveBeenCalledTimes(3)
  })

  it('waits a minute before asking a CLI that did not answer again', async () => {
    let time = 0
    const ask = vi.fn(async () => null)
    const commands = createClaudeCommands({ ask, now: () => time })
    await commands.list({ cwd: 'C:\\a', env: {} })
    time = 50_000
    expect(await commands.list({ cwd: 'C:\\a', env: {} })).toBeNull()
    expect(ask).toHaveBeenCalledTimes(1)
  })
})
