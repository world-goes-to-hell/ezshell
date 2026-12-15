import { EventEmitter } from 'node:events'
import { expect, it } from 'vitest'
import { registerContainerIpc } from './ipc.js'
import { createContainerLogs } from './logs.js'

function fixture() {
  let handler
  const calls = []
  const conn = new EventEmitter()
  conn.exec = (command, callback) => {
    const call = { command }
    calls.push(call)
    const stream = new EventEmitter()
    stream.stderr = new EventEmitter()
    stream.end = data => { call.input = data }
    callback(null, stream)
    const ok = command.includes('sudo ') && call.input !== 'wrong\n'
    if (!ok) stream.stderr.emit('data', Buffer.from('permission denied'))
    else stream.emit('data', Buffer.from(command.includes('docker ps') ? '{"Names":"web"}' : '2026-01-01T00:00:00Z hello\n'))
    stream.emit('exit', ok ? 0 : 1)
    stream.emit('close')
  }
  const connectionOf = () => conn
  const panel = registerContainerIpc({
    ipcMain: { handle: (_, fn) => { handler = fn } },
    connectionOf, fromMainWindow: () => true, isLocked: () => false
  })
  const logs = createContainerLogs({ connectionOf, sudoFor: panel.sudoFor })
  return { calls, conn, panel, logs, list: options => handler({}, { sessionId: 'tab', ...options }) }
}

it('uses sudo only on request and releases it on demand', async () => {
  const { calls, list } = fixture()
  expect(await list()).toEqual({ kind: 'no-permission' })
  expect(await list({ sudo: true })).toMatchObject({ kind: 'list', sudo: true })
  expect(calls[1].command).toContain('timeout 5 sudo -n -- docker ps')
  expect(await list({ sudo: false })).toEqual({ kind: 'no-permission' })
})

it('uses stdin only, for refreshes and logs of listed names on this connection', async () => {
  const { calls, panel, conn, list, logs } = fixture()
  const password = "abc'$xyz"
  await list({ sudo: true, password })
  await list({ all: true })
  expect(await logs.read('tab', 'web')).toMatchObject({ text: 'hello\n' })
  expect(calls[1].command).toContain('docker ps -a')
  expect(calls[2].command).toContain('sudo -S -p \'\' -- docker logs')
  for (const call of calls) {
    expect(call.input).toBe(password + '\n')
    expect(call.command).not.toContain(password)
  }
  expect(panel.sudoFor('tab', 'other')).toBeUndefined()
  expect(panel.sudoFor('other', 'web')).toBeUndefined()
  conn.emit('close')
  expect(await list()).toEqual({ kind: 'no-permission' })
})

it('never retries rejected passwords or restores credentials after lock', async () => {
  const { list, panel, calls } = fixture()
  await list({ sudo: true, password: 'wrong' })
  await list()
  expect(calls[1].command).not.toContain('sudo')
  const pending = list({ sudo: true, password: 'valid' })
  panel.clear()
  expect(await pending).toMatchObject({ kind: 'error' })
  expect(panel.isKnown('tab', 'web')).toBe(false)
})
