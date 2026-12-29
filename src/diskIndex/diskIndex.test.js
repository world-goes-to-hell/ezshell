import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, test, vi } from 'vitest'
import ipc from './ipc.js'
import client from './client.js'
import setup from './setup.js'

const { registerDiskIndexIpc, PAUSED } = ipc
const { createDiskIndexClient } = client
const { bridgeExitState, parseWhoamiSid, elevatedScript, indexerPath, systemTool } = setup

afterEach(() => vi.useRealTimers())

/** A bridge child process: answers each request line with `reply(request)`, or exits with `exitCode` */
function fakeBridge({ reply = request => ({ id: request.id, ready: true, version: '0.1.0', volumes: [] }), exitCode = null } = {}) {
  const spawned = []
  const spawn = vi.fn(() => {
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.kill = vi.fn(() => { setImmediate(() => child.emit('exit', null)) })
    spawned.push(child)
    if (exitCode !== null) {
      setImmediate(() => {
        child.stdout.end(JSON.stringify({ id: null, error: 'not installed', bridge: exitCode }) + '\n')
        child.emit('exit', exitCode)
      })
    } else {
      let buffer = ''
      child.stdin.on('data', chunk => {
        buffer += chunk
        let at
        while ((at = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, at)
          buffer = buffer.slice(at + 1)
          const answer = reply(JSON.parse(line))
          if (answer !== undefined) child.stdout.write(JSON.stringify(answer) + '\n')
        }
      })
    }
    return child
  })
  return { spawn, spawned }
}

function harness({ locked = false, bridge = fakeBridge(), platform = 'win32', bundled = '0.1.0',
  classify = async target => ({ kind: 'refused', path: target }), isRecentAgentEdit } = {}) {
  const handlers = new Map()
  const state = { locked }
  const reveal = vi.fn()
  const opener = { openFile: vi.fn(() => ({ ok: true })), openFolder: vi.fn(async () => undefined) }
  const enable = vi.fn(async () => ({ success: true }))
  const disable = vi.fn(async () => ({ success: true }))
  const diskSetup = { enable, disable, bundledVersion: async () => bundled }
  const diskClient = createDiskIndexClient({ exePath: 'C:\\app\\ezshell-indexer.exe', spawn: bridge.spawn })
  registerDiskIndexIpc({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    fromMainWindow: event => !!event.fromMain,
    isLocked: () => state.locked,
    platform,
    client: diskClient,
    setup: diskSetup,
    reveal,
    classify,
    isRecentAgentEdit,
    openFile: opener.openFile,
    openFolder: opener.openFolder
  })
  const frame = {}
  const event = { fromMain: true, senderFrame: frame, sender: { mainFrame: frame, isDestroyed: () => false } }
  const call = (name, input, from = event) => handlers.get(name)(from, input)
  return { handlers, state, reveal, enable, disable, call, event, bridge, diskClient, setup: diskSetup, opener }
}

const CHANNELS = ['disk-index-status', 'disk-index-search', 'disk-index-recent', 'disk-index-paths', 'disk-index-enable', 'disk-index-disable', 'disk-index-reveal', 'disk-index-open']

test('every channel refuses a window other than the main one, a frame inside it, and the locked app', async () => {
  const { call, event, state, bridge, enable, disable, reveal } = harness()
  for (const name of CHANNELS) {
    expect(await call(name, { query: 'a' }, { ...event, fromMain: false })).toEqual({ success: false, error: PAUSED })
    expect(await call(name, { query: 'a' }, { ...event, senderFrame: {} })).toEqual({ success: false, error: PAUSED })
    expect(await call(name, { query: 'a' }, { ...event, senderFrame: null })).toEqual({ success: false, error: PAUSED })
  }
  state.locked = true
  for (const name of CHANNELS) expect(await call(name, 'C:\\a.txt')).toEqual({ success: false, error: PAUSED })
  expect(bridge.spawn).not.toHaveBeenCalled()
  expect(enable).not.toHaveBeenCalled()
  expect(disable).not.toHaveBeenCalled()
  expect(reveal).not.toHaveBeenCalled()
})

test('search checks its input before asking the service', async () => {
  const { call, bridge } = harness()
  for (const input of [null, 'main.js', { query: '' }, { query: '   ' }, { query: 'a'.repeat(257) }, { query: 3 },
    { query: 'a', limit: 0 }, { query: 'a', limit: 501 }, { query: 'a', limit: 2.5 }, { query: 'a', folders: 'yes' }]) {
    const result = await call('disk-index-search', input)
    expect(result.success, JSON.stringify(input)).toBe(false)
  }
  expect(bridge.spawn).not.toHaveBeenCalled()
})

test('recent accepts a missing query and checks query and limit before asking the service', async () => {
  const replies = vi.fn(request => ({ id: request.id, results: [] }))
  const { call, bridge, diskClient } = harness({ bridge: fakeBridge({ reply: replies }) })
  for (const input of [null, [], 'doc', { query: 3 }, { query: 'a'.repeat(257) }, { query: 'a\0b' }, { limit: 0 }, { limit: 501 }, { limit: 1.5 },
    { hideAgentFiles: 'true' }]) {
    expect(await call('disk-index-recent', input)).toMatchObject({ success: false })
  }
  expect(bridge.spawn).not.toHaveBeenCalled()
  expect(await call('disk-index-recent', { limit: 2 })).toMatchObject({ success: true, results: [] })
  expect(replies).toHaveBeenCalledWith(expect.objectContaining({ op: 'recent', query: '', limit: 2 }))
  diskClient.close()
})

test('recent tells the app when an old service needs an update', async () => {
  const { call, diskClient } = harness({ bridge: fakeBridge({ reply: request => ({ id: request.id, error: 'unknown op' }) }) })
  expect(await call('disk-index-recent', {})).toMatchObject({ success: false, state: 'update' })
  diskClient.close()
})

test('recent can hide agent artifacts and observed edits before limiting results and allowed paths', async () => {
  const hit = path => ({ path, kind: 'added', time: 1700000000000 })
  const agentFiles = [
    hit('C:\\Users\\me\\.CoDeX\\sessions\\fresh.jsonl'),
    hit('D:\\work\\.claude\\settings.local.json'),
    hit('C:\\Users\\me\\.claude.json'),
    hit('D:\\work\\edited-by-agent.txt')
  ]
  const keep = [hit('D:\\work\\claude-notes.txt'), hit('D:\\work\\.codex-example\\manual.txt')]
  const reply = vi.fn(request => ({ id: request.id, results: [...agentFiles, ...keep].slice(0, request.limit) }))
  const { call, diskClient } = harness({
    bridge: fakeBridge({ reply }),
    isRecentAgentEdit: (path, time) => path === agentFiles[3].path && time === agentFiles[3].time
  })
  expect(await call('disk-index-recent', { limit: 2 })).toEqual({ success: true, results: agentFiles.slice(0, 2) })
  expect(await call('disk-index-recent', { limit: 2, hideAgentFiles: true })).toEqual({ success: true, results: keep })
  expect(reply).toHaveBeenLastCalledWith(expect.objectContaining({ op: 'recent', limit: 500 }))
  expect(await call('disk-index-paths', { paths: [agentFiles[0].path], mode: 'recent' })).toMatchObject({ success: false })
  expect(await call('disk-index-paths', { paths: [keep[0].path], mode: 'recent' })).toMatchObject({ success: true })
  diskClient.close()
})

test('recent allows only validated paths in the latest list for open, reveal, copy and handoff', async () => {
  const first = { path: 'C:\\Users\\me\\first.txt', kind: 'added', time: 1700000000000 }
  const second = { path: 'C:\\Users\\me\\second.txt', kind: 'changed', time: 1700000100000 }
  const search = { path: 'D:\\letter.txt', folder: false }
  const paths = (call, list, mode = 'recent') => call('disk-index-paths', { paths: list, mode })
  const { call, reveal, diskClient } = harness({ bridge: fakeBridge({ reply: request => ({ id: request.id,
    results: request.op === 'search' ? [search] : request.query ? [second] : [first, { ...first, path: '\\\\server\\share\\name' }, { ...first, kind: 'other' }] }) }) })
  expect(await paths(call, [first.path])).toMatchObject({ success: false })
  expect(await call('disk-index-search', { query: 'a' })).toMatchObject({ success: true })
  expect(await call('disk-index-recent', {})).toEqual({ success: true, results: [first] })
  expect(await paths(call, [first.path, search.path])).toMatchObject({ success: false })
  expect(await paths(call, [first.path])).toEqual({ success: true, paths: [first.path] })
  expect(await paths(call, [search.path], 'search')).toEqual({ success: true, paths: [search.path] })
  expect(await call('disk-index-open', { path: first.path, how: 'explorer', mode: 'recent' })).toMatchObject({ success: true })
  expect(await call('disk-index-recent', { query: 'second' })).toMatchObject({ success: true, results: [second] })
  expect(await paths(call, [first.path])).toMatchObject({ success: false })
  expect(await call('disk-index-reveal', first.path)).toMatchObject({ success: false })
  expect(reveal.mock.calls).toEqual([[first.path]])
  diskClient.close()
})

test('a recent reply received after the window locks cannot expose or authorize its paths', async () => {
  const path = 'C:\\Users\\me\\secret.txt'
  const { call, diskClient, state } = harness({ bridge: fakeBridge({ reply: request => {
    state.locked = true
    return { id: request.id, results: [{ path, time: 1700000000000, kind: 'added' }] }
  } }) })
  expect(await call('disk-index-recent', {})).toEqual({ success: false, error: PAUSED })
  state.locked = false
  expect(await call('disk-index-paths', { paths: [path], mode: 'recent' })).toMatchObject({ success: false })
  diskClient.close()
})

test('reveal opens only a local path the last search returned', async () => {
  const results = [{ path: 'C:\\Users\\me\\a.txt', folder: false }, { path: 'D:\\work', folder: true }]
  const bridge = fakeBridge({ reply: request => request.op === 'search'
    ? { id: request.id, results, total: 2, truncated: false, ms: 3 }
    : { id: request.id, ready: true, version: '0.1.0', volumes: [] } })
  const { call, reveal } = harness({ bridge })
  // Nothing searched yet
  expect(await call('disk-index-reveal', 'C:\\Users\\me\\a.txt')).toMatchObject({ success: false })
  expect(await call('disk-index-search', { query: 'a' })).toMatchObject({ success: true, results, total: 2 })
  for (const path of ['\\\\server\\share\\a.txt', '\\\\.\\pipe\\ezshell-indexer', '\\\\?\\C:\\Users\\me\\a.txt', 'C:\\Windows\\notepad.exe',
    'file:///C:/Users/me/a.txt', '/etc/passwd', 'C:\\Users\\me\\a.txt\u0000', 42, null]) {
    expect(await call('disk-index-reveal', path), String(path)).toMatchObject({ success: false })
  }
  expect(reveal).not.toHaveBeenCalled()
  expect(await call('disk-index-reveal', 'C:\\Users\\me\\a.txt')).toEqual({ success: true })
  expect(await call('disk-index-reveal', 'D:\\work')).toEqual({ success: true })
  expect(reveal.mock.calls).toEqual([['C:\\Users\\me\\a.txt'], ['D:\\work']])
})

test('status reports the service state from the bridge exit code', async () => {
  expect(bridgeExitState(3)).toBe('off')
  expect(bridgeExitState(4)).toBe('stopped')
  expect(bridgeExitState(5)).toBe('refused')
  expect(bridgeExitState(6)).toBe('lost')
  expect(bridgeExitState(1)).toBe('error')
  for (const [code, state] of [[3, 'off'], [4, 'stopped'], [5, 'refused']]) {
    const { call } = harness({ bridge: fakeBridge({ exitCode: code }) })
    expect(await call('disk-index-status')).toMatchObject({ success: true, state })
  }
})

test('status says indexing, ready or that the service needs the bundled version', async () => {
  const volumes = [{ root: 'C:\\', entries: 10, ready: true }, { root: 'D:\\', entries: 0, ready: false }]
  const indexing = harness({ bridge: fakeBridge({ reply: request => ({ id: request.id, ready: false, version: '0.1.0', volumes }) }) })
  expect(await indexing.call('disk-index-status')).toEqual({ success: true, state: 'indexing', update: false, volumes })
  const ready = harness({ bridge: fakeBridge({ reply: request => ({ id: request.id, ready: true, version: '0.1.0', volumes: [volumes[0]] }) }) })
  expect(await ready.call('disk-index-status')).toMatchObject({ state: 'ready', update: false })
  const older = harness({ bundled: '0.2.0' })
  expect(await older.call('disk-index-status')).toMatchObject({ state: 'ready', update: true })
  expect(await harness({ platform: 'darwin' }).call('disk-index-status')).toEqual({ success: true, state: 'unsupported' })
  const missing = harness()
  missing.setup.exists = () => false
  expect(await missing.call('disk-index-status')).toEqual({ success: true, state: 'missing' })
  expect(missing.bridge.spawn).not.toHaveBeenCalled()
})

test('enable and disable run the elevated setup and report a cancelled prompt', async () => {
  const { call, enable, disable } = harness()
  expect(await call('disk-index-enable')).toEqual({ success: true })
  expect(await call('disk-index-disable')).toEqual({ success: true })
  expect(enable).toHaveBeenCalledOnce()
  expect(disable).toHaveBeenCalledOnce()
  expect(await harness({ platform: 'linux' }).call('disk-index-enable')).toMatchObject({ success: false })
})

test('the client times out after 3 seconds, ends that bridge and starts a new one for the next request', async () => {
  let answer = false
  const bridge = fakeBridge({ reply: request => answer ? { id: request.id, ready: true, version: '0.1.0', volumes: [] } : undefined })
  const diskClient = createDiskIndexClient({ exePath: 'x.exe', spawn: bridge.spawn, timeoutMs: 50 })
  await expect(diskClient.request('status')).rejects.toMatchObject({ state: 'timeout' })
  expect(bridge.spawned[0].kill).toHaveBeenCalled()
  answer = true
  await expect(diskClient.request('status')).resolves.toMatchObject({ ready: true })
  expect(bridge.spawn).toHaveBeenCalledTimes(2)
  diskClient.close()
})

test('the client matches answers to requests by id and spawns the bridge hidden', async () => {
  const bridge = fakeBridge({ reply: request => ({ id: request.id, echo: request.query }) })
  const diskClient = createDiskIndexClient({ exePath: 'C:\\app\\ezshell-indexer.exe', spawn: bridge.spawn })
  const [a, b] = await Promise.all([diskClient.request('search', { query: 'one' }), diskClient.request('search', { query: 'two' })])
  expect([a.echo, b.echo]).toEqual(['one', 'two'])
  expect(bridge.spawn).toHaveBeenCalledOnce()
  expect(bridge.spawn.mock.calls[0][0]).toBe('C:\\app\\ezshell-indexer.exe')
  expect(bridge.spawn.mock.calls[0][1]).toEqual(['bridge'])
  expect(bridge.spawn.mock.calls[0][2]).toMatchObject({ windowsHide: true })
  diskClient.close()
})

test('setup reads the user SID, quotes the elevated command and finds the indexer', () => {
  expect(parseWhoamiSid('"desktop\\me","S-1-5-21-1-2-3-1001"\r\n')).toBe('S-1-5-21-1-2-3-1001')
  expect(parseWhoamiSid('"nt authority\\system","S-1-5-18"')).toBeNull()
  expect(parseWhoamiSid('garbage')).toBeNull()
  const script = elevatedScript("C:\\Users\\o'brien\\ezShell\\resources\\ezshell-indexer.exe", 'install --user S-1-5-21-1-2-3-1001')
  expect(script).toContain("-FilePath 'C:\\Users\\o''brien\\ezShell\\resources\\ezshell-indexer.exe'")
  expect(script).toContain("-ArgumentList 'install --user S-1-5-21-1-2-3-1001'")
  expect(script).toContain('-Verb RunAs')
  expect(script).toContain('NativeErrorCode -eq 1223')
  expect(() => elevatedScript('C:\\x.exe', 'install --user S-1-5-21-1-2;calc')).toThrow()
  expect(indexerPath({ packaged: true, resourcesPath: 'C:\\app\\resources', appPath: 'C:\\app\\resources\\app.asar' })).toBe('C:\\app\\resources\\ezshell-indexer.exe')
  expect(indexerPath({ packaged: false, resourcesPath: 'x', appPath: 'D:\\repo' }).replace(/\//g, '\\')).toBe('D:\\repo\\native\\indexer\\target\\release\\ezshell-indexer.exe')
})

test('a second enable or disable while the UAC prompt is open is refused', async () => {
  const { call, enable, setup: diskSetup } = harness()
  let finish
  diskSetup.enable = vi.fn(() => new Promise(resolve => { finish = resolve }))
  const first = call('disk-index-enable')
  await new Promise(resolve => setImmediate(resolve))
  expect(await call('disk-index-enable')).toMatchObject({ success: false })
  expect(await call('disk-index-disable')).toMatchObject({ success: false })
  finish({ success: true })
  expect(await first).toEqual({ success: true })
  expect(diskSetup.enable).toHaveBeenCalledOnce()
  expect(enable).not.toHaveBeenCalled()
  expect(await call('disk-index-disable')).toEqual({ success: true })
})

test('every PowerShell single quote in the path is doubled and system tools run from System32', () => {
  const script = elevatedScript(String.raw`C:\Users\O` + '\u2019Brien\u2018x\u201A\u201B' + String.raw`\ezshell-indexer.exe`, 'uninstall')
  expect(script).toContain(String.raw`-FilePath 'C:\Users\O` + '\u2019\u2019Brien\u2018\u2018x\u201A\u201A\u201B\u201B' + String.raw`\ezshell-indexer.exe'`)
  expect(systemTool('whoami.exe', { SystemRoot: String.raw`C:\Windows` })).toBe(String.raw`C:\Windows\System32\whoami.exe`)
  expect(systemTool(String.raw`WindowsPowerShell\v1.0\powershell.exe`, { SystemRoot: String.raw`D:\WIN` }))
    .toBe(String.raw`D:\WIN\System32\WindowsPowerShell\v1.0\powershell.exe`)
  // A planted or odd value falls back to the usual folder
  for (const SystemRoot of [undefined, String.raw`.\evil`, String.raw`C:\Users\me\bin`, String.raw`\\server\share`]) {
    expect(systemTool('whoami.exe', { SystemRoot })).toBe(String.raw`C:\Windows\System32\whoami.exe`)
  }
})

test('open runs ezShell for viewable files, Explorer for binaries and folders, and only for paths the last search returned', async () => {
  const results = [
    { path: 'C:\\w\\notes.md', folder: false }, { path: 'C:\\w\\tool.exe', folder: false },
    { path: 'C:\\w\\dir', folder: true }, { path: 'C:\\w\\gone.txt', folder: false }
  ]
  const bridge = fakeBridge({ reply: request => request.op === 'search'
    ? { id: request.id, results, total: 4, truncated: false, ms: 1 }
    : { id: request.id, ready: true, version: '0.1.0', volumes: [] } })
  const kinds = { 'C:\\w\\notes.md': 'viewable', 'C:\\w\\tool.exe': 'binary', 'C:\\w\\dir': 'folder', 'C:\\w\\gone.txt': 'missing' }
  const { call, reveal, opener } = harness({ bridge, classify: async target => ({ kind: kinds[target] ?? 'refused', path: target }) })
  expect(await call('disk-index-open', { path: 'C:\\w\\notes.md' })).toMatchObject({ success: false })
  await call('disk-index-search', { query: 'w' })
  expect(await call('disk-index-open', { path: 'C:\\w\\notes.md' })).toEqual({ success: true, opened: 'ezshell' })
  expect(opener.openFile).toHaveBeenCalledWith('C:\\w\\notes.md')
  expect(await call('disk-index-open', { path: 'C:\\w\\tool.exe' })).toMatchObject({ success: true, opened: 'explorer', unsupported: true })
  expect(reveal).toHaveBeenCalledWith('C:\\w\\tool.exe')
  expect(await call('disk-index-open', { path: 'C:\\w\\dir' })).toEqual({ success: true, opened: 'folder' })
  expect(opener.openFolder).toHaveBeenCalledWith('C:\\w\\dir')
  expect(await call('disk-index-open', { path: 'C:\\w\\gone.txt' })).toMatchObject({ success: false })
  // Explorer on request, even for a file ezShell could open
  expect(await call('disk-index-open', { path: 'C:\\w\\notes.md', how: 'explorer' })).toEqual({ success: true, opened: 'explorer' })
  for (const input of [{ path: 'C:\\Windows\\notepad.exe' }, { path: '\\\\server\\s\\a.txt' }, { path: 'C:\\w\\notes.md', how: 'run' }, 'C:\\w\\notes.md', null]) {
    expect(await call('disk-index-open', input), JSON.stringify(input)).toMatchObject({ success: false })
  }
  expect(opener.openFile).toHaveBeenCalledOnce()
})

test('each window can open only the paths of its own latest answer', async () => {
  const bridge = fakeBridge({ reply: request => ({ id: request.id, results: [{ path: `C:\\${request.query}.txt`, folder: false }], total: 1 }) })
  const { call, event, reveal, diskClient } = harness({ bridge })
  const frame = {}
  const other = { fromMain: true, senderFrame: frame, sender: { mainFrame: frame, isDestroyed: () => false } }
  await call('disk-index-search', { query: 'mine' })
  await call('disk-index-search', { query: 'theirs' }, other)
  expect(await call('disk-index-reveal', 'C:\\theirs.txt')).toMatchObject({ success: false })
  expect(await call('disk-index-reveal', 'C:\\mine.txt')).toEqual({ success: true })
  expect(await call('disk-index-paths', { paths: ['C:\\mine.txt'], mode: 'search' }, other)).toMatchObject({ success: false })
  expect(await call('disk-index-paths', { paths: ['C:\\theirs.txt'], mode: 'search' }, other)).toMatchObject({ success: true })
  expect(reveal).toHaveBeenCalledOnce()
  expect(event.sender).not.toBe(other.sender)
  diskClient.close()
})
