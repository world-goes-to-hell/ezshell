import { describe, it, expect, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createLocalShells } from './localShell.js'

// Resuming a past session from the agent history panel (src/agentHistory)
const ID = '01a1ec18-9b8a-71c1-839d-2e31c010300f'
const BYPASS = '--dangerously-bypass-approvals-and-sandbox'

function launchArgs({ platform, agent, resume, messaging = true, mode, restoring, codexMode, rendererMode }) {
  const spawn = vi.fn(() => ({ write() {}, resize() {}, kill() {}, onData() {}, onExit() {} }))
  const shells = createLocalShells({
    spawn,
    send: () => {},
    agents: messaging ? { register: () => ({ env: {}, close() {} }), codexHookMode: () => mode } : undefined,
    shell: platform === 'win32' ? { file: 'powershell.exe', args: ['-NoLogo'], name: 'PowerShell' } : { file: '/bin/zsh', args: ['-l'], name: 'zsh' },
    cwd: platform === 'win32' ? 'C:\\' : '/',
    env: {},
    platform
  })
  const { id } = shells.open({ agent, resume, restoring, codexMode: rendererMode }, { codexMode })
  shells.close(id)
  return spawn.mock.calls[0][1]
}

const launch = options => launchArgs(options).at(-1)

describe('opening a new Codex from quick capture', () => {
  it.each(['win32', 'linux'])('maps the trusted launch mode to fixed CLI arguments on %s', platform => {
    const options = { platform, agent: 'codex' }
    const normal = launch(options)
    const bypass = launch({ ...options, codexMode: 'bypass' })
    expect(bypass).toContain('--help')
    expect(bypass).toContain('--no-daemon')
    expect(bypass).toContain('mcp_servers.ezshell-cli-mcp.command=')
    expect(bypass).toContain(BYPASS)
    expect(normal).not.toContain(BYPASS)
    expect(launch({ ...options, rendererMode: 'bypass' })).toBe(normal)
    expect(launch({ ...options, codexMode: 'unsafe; arbitrary' })).toBe(normal)
    expect(launch({ ...options, resume: ID, codexMode: 'bypass' })).toBe(launch({ ...options, resume: ID }))
    expect(launch({ ...options, restoring: true, codexMode: 'bypass' })).toBe(launch({ ...options, restoring: true }))
    expect(launch({ platform, agent: 'claude', codexMode: 'bypass' })).toBe(launch({ platform, agent: 'claude' }))
  })

  it.each([
    [[`  ${BYPASS}`, '      Skip command confirmation.'], BYPASS],
    [['  --help', `      Mentioning ${BYPASS} in the description is not an option.`], '']
  ])('passes only capabilities supported in the installed launcher help %j', (help, expected) => {
    const win = process.platform === 'win32'
    const folder = mkdtempSync(path.join(tmpdir(), 'ezshell-auto-cli-'))
    try {
      const fakeCodex = win
        ? ['@echo off', 'if "%~1"=="--help" (', ...help.map(line => `  echo ${line}`), '  exit /b 0', ')', 'echo.argv: %*'].join('\r\n') + '\r\n'
        : ['#!/bin/sh', 'if [ "$1" = "--help" ]; then', ...help.map(line => `  printf "%s\\n" '${line}'`),
          '  exit 0', 'fi', 'printf "argv: %s\\n" "$*"'].join('\n') + '\n'
      writeFileSync(path.join(folder, win ? 'codex.cmd' : 'codex'), fakeCodex, { mode: 0o700 })
      const system = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
      const executable = win ? path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '/bin/sh'
      const launchScript = launch({ platform: process.platform, agent: 'codex', codexMode: 'bypass', messaging: false })
      const args = win ? ['-NoProfile', '-NonInteractive', '-Command', launchScript] : ['-c', launchScript]
      const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'path'))
      env.PATH = [folder, ...(win ? [system] : ['/usr/bin', '/bin'])].join(path.delimiter)
      const output = execFileSync(executable, args, { cwd: folder, env, encoding: 'utf8', timeout: 5000, windowsHide: true })
      expect(output.trim()).toBe(`argv: ${expected}`.trimEnd())
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})

describe('usage of a Claude typed into a shell', () => {
  it('gives every shell its token and forgets it when the shell closes', () => {
    const spawn = vi.fn(() => ({ write() {}, resize() {}, kill() {}, onData() {}, onExit() {} }))
    const forgetShell = vi.fn()
    const shells = createLocalShells({
      spawn, send: () => {},
      agents: { registerShell: id => ({ EZSHELL_SHELL_TOKEN: 'token-of-' + id, EZSHELL_AGENT_SETTINGS: 'C:\\s.json' }), forgetShell },
      shell: { file: 'powershell.exe', args: ['-NoLogo'], name: 'PowerShell' }, cwd: 'C:\\', env: {}, platform: 'win32'
    })
    const { id } = shells.open({})
    const [, args, options] = spawn.mock.calls[0]
    expect(options.env).toMatchObject({ EZSHELL_SHELL_TOKEN: 'token-of-' + id, EZSHELL_AGENT_SETTINGS: 'C:\\s.json' })
    expect(args.at(-1)).toContain('function global:claude')
    shells.close(id)
    expect(forgetShell).toHaveBeenCalledWith(id)
  })
})

describe('resuming an agent session', () => {
  it('passes the Claude session as --resume, keeping the messaging config', () => {
    expect(launch({ platform: 'win32', agent: 'claude', resume: ID })).toContain(`& $cli --resume ${ID} --mcp-config`)
    expect(launch({ platform: 'linux', agent: 'claude', resume: ID })).toBe(`exec claude --resume ${ID} --mcp-config "$EZSHELL_AGENT_MCP_CONFIG" --settings "$EZSHELL_AGENT_SETTINGS"`)
  })

  it('gives a Claude the usage status line of this run (agentUsageReport.js)', () => {
    expect(launch({ platform: 'win32', agent: 'claude' })).toContain('--settings "$env:EZSHELL_AGENT_SETTINGS"')
    expect(launch({ platform: 'linux', agent: 'codex' })).not.toContain('--settings')
  })

  it('puts the Codex resume subcommand before its options', () => {
    const windows = launch({ platform: 'win32', agent: 'codex', resume: ID })
    expect(windows).toContain(`& $cli resume ${ID} @ezShellArgs -c "mcp_servers.ezshell-cli-mcp.command=`)
    const posix = launch({ platform: 'linux', agent: 'codex', resume: ID })
    expect(posix).toContain(`exec codex resume ${ID} --no-daemon "$@"`)
    expect(posix).toContain(`*) exec codex resume ${ID} "$@"`)
    expect(launch({ platform: 'linux', agent: 'codex', resume: ID, messaging: false })).toBe(`exec codex resume ${ID}`)
  })

  it('starts a new session when there is nothing to resume', () => {
    expect(launch({ platform: 'linux', agent: 'claude', messaging: false })).toBe('exec claude')
  })

  it('adds Codex hooks before approval on manual launches and waits for approval on restore', () => {
    const settings = { platform: 'win32', agent: 'codex', resume: ID }
    expect(launch({ ...settings, mode: 'pending' })).toContain('Get-EzShellCodexHookArgs $cli $false')
    expect(launch({ ...settings, mode: 'pending', restoring: true })).not.toContain('Get-EzShellCodexHookArgs')
    expect(launch({ ...settings, mode: 'approved', restoring: true })).toContain('Get-EzShellCodexHookArgs $cli $true')
    expect(launch({ ...settings, mode: 'disabled' })).not.toContain('Get-EzShellCodexHookArgs')
    expect(launch({ ...settings, platform: 'linux', mode: 'pending' })).toContain('hooks.SessionStart=')
  })

  it('refuses anything but a session id, and resuming without an agent', () => {
    expect(() => launchArgs({ platform: 'linux', agent: 'claude', resume: `${ID}; rm -rf ~` })).toThrow()
    expect(() => launchArgs({ platform: 'win32', agent: 'codex', resume: '--help' })).toThrow()
    expect(() => launchArgs({ platform: 'linux', agent: undefined, resume: ID })).toThrow()
  })
})

function restartHarness(kind, platform, args, profile, launchReplacement) {
  const ptys = []
  const spawn = vi.fn(() => {
    const pty = { pid: 31 + ptys.length, resize() {}, write() {}, kill: vi.fn(), onData(handler) { this.emit = handler }, onExit(handler) { this.exit = handler } }
    if (ptys.length) {
      if (launchReplacement) launchReplacement(pty)
      else queueMicrotask(() => pty.emit('\x1b[?2004h\x1b[2J\x1b[H' + (kind === 'claude' ? '──────────────────\r\n> ' : '› ')))
    }
    ptys.push(pty)
    return pty
  })
  const restoreRoles = vi.fn()
  const readArguments = vi.fn(async () => args ?? null)
  const shells = createLocalShells({ spawn, send() {}, platform, cwd: process.cwd(), env: {},
    shell: { file: platform === 'win32' ? 'powershell.exe' : '/bin/sh', args: [], name: 'shell' },
    agents: { register: (_kind, id, _cwd, env) => ({ env: { ...env, EZSHELL_AGENT_ID: `${kind}-${id}` }, close() {} }), captureRoles: () => restoreRoles },
    claudeProfileRoot: id => id === profile && profile ? process.cwd() : undefined,
    timedProcessTree: async () => new Map([[31, { name: 'powershell.exe', parent: 10 }], [32, { name: `${kind}.exe`, parent: 31 }]]),
    readArguments
  })
  const { id } = shells.open({ agent: kind, claudeProfileId: profile, cols: 116, rows: 34 })
  const agentId = `${kind}-${id}`
  ptys[0].emit(`\x1b]7501;state=idle:app=${kind}\x07`)
  return { shells, id, agentId, spawn, ptys, restoreRoles, readArguments }
}

describe('restarting the live conversation in place', () => {
  it.each(['win32', 'linux'])('carries verified Codex launch flags on %s using its own shell', async platform => {
    const { shells, id, agentId, spawn, ptys, readArguments, restoreRoles } = restartHarness('codex', platform,
      [BYPASS, '-m', 'gpt-6', '-c', 'arbitrary=override', 'A folder named --yolo', '--', '--search'])
    const sessionOf = idToVerify => idToVerify === agentId ? ID : null
    expect(shells.restartAgentStatus(id, () => null)).toContain('대화 ID')
    expect(shells.restartAgentStatus(id, sessionOf)).toBeNull()
    const opened = await shells.restartAgent(id, sessionOf, () => true)
    expect(opened.id).not.toBe(id)
    expect(readArguments).toHaveBeenCalledWith(32)
    expect(spawn.mock.calls[1][1].at(-1)).toContain(`${BYPASS} -m gpt-6`)
    expect(spawn.mock.calls[1][1].at(-1)).toContain(`resume ${ID}`)
    expect(spawn.mock.calls[1][1].at(-1)).not.toMatch(/arbitrary=override|--search|--yolo/)
    expect(spawn.mock.calls[1][2]).toMatchObject({ cwd: process.cwd(), cols: 116, rows: 34 })
    expect(restoreRoles).toHaveBeenCalledWith(`codex-${opened.id}`)
    expect(ptys[0].kill).not.toHaveBeenCalled()
    await expect(shells.restartAgent(id, sessionOf, () => true)).rejects.toThrow('바꾸는 중')
  })

  it('uses the verified Claude hook session and original profile', async () => {
    const profileId = '01a1ec18-9b8a-71c1-839d-2e31c0103010'
    const { shells, id, agentId, spawn } = restartHarness('claude', 'win32',
      ['--dangerously-skip-permissions', '--model', 'opus'], profileId)
    shells.reportAgentHook(id, agentId, { kind: 'claude', event: 'SessionStart', sessionId: ID, startedAt: Date.now() })
    const opened = await shells.restartAgent(id, () => null, () => true)
    expect(shells.claudeProfileOf(opened.id)).toBe(profileId)
    expect(spawn.mock.calls[1][1].at(-1)).toContain(`--resume ${ID} --dangerously-skip-permissions --model opus`)
    expect(spawn.mock.calls[1][2].env.CLAUDE_CONFIG_DIR).toBe(process.cwd())
  })

  it('rechecks activity and main-window access before spawning', async () => {
    const { shells, id, agentId, ptys, spawn, readArguments } = restartHarness('codex', 'win32')
    const sessionOf = () => ID
    readArguments.mockImplementationOnce(async () => {
      shells.reportAgentHook(id, agentId, { kind: 'codex', event: 'UserPromptSubmit', sessionId: ID, startedAt: Date.now() })
      return []
    })
    await expect(shells.restartAgent(id, sessionOf, () => true)).rejects.toThrow('작업이나 확인 요청')
    shells.reportAgentHook(id, agentId, { kind: 'codex', event: 'Stop', sessionId: ID, startedAt: Date.now() })
    await expect(shells.restartAgent(id, sessionOf, () => false)).rejects.toThrow('잠금 해제')
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(ptys[0].kill).not.toHaveBeenCalled()
  })

  it.each([0, 32])('keeps the original shell when the replacement exits before the composer (PTY PID %i)', async pid => {
    const { shells, id, ptys, restoreRoles } = restartHarness('codex', 'win32', [], undefined, pty => {
      pty.pid = pid
      queueMicrotask(() => pty.exit({ exitCode: -1 }))
    })
    await expect(shells.restartAgent(id, () => ID, () => true)).rejects.toThrow('시작 중에 종료')
    expect(shells.list()).toMatchObject([{ id, exited: false }])
    expect(ptys[0].kill).not.toHaveBeenCalled()
    expect(restoreRoles).not.toHaveBeenCalled()
  })

  it('keeps the original Claude when opening the replacement asks to trust the folder', async () => {
    const { shells, id, agentId, ptys, restoreRoles } = restartHarness('claude', 'win32', [], undefined, pty => {
      queueMicrotask(() => pty.emit('\x1b[?2004h\x1b[2J\x1b[H' + [
        '─'.repeat(70), ' Accessing workspace:', '', ' C:\\temp\\fresh-workspace', '',
        ' Quick safety check: Is this a project you created or one you trust?', '',
        ' Security guide', '', ' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel'
      ].join('\r\n')))
    })
    shells.reportAgentHook(id, agentId, { kind: 'claude', event: 'SessionStart', sessionId: ID, startedAt: Date.now() })
    await expect(shells.restartAgent(id, () => null, () => true)).rejects.toThrow('시작 확인')
    expect(shells.list()).toMatchObject([{ id, exited: false }])
    expect(ptys[0].kill).not.toHaveBeenCalled()
    expect(ptys[1].kill).toHaveBeenCalledOnce()
    expect(restoreRoles).not.toHaveBeenCalled()
  })
})
