import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createFunnel, explain, isPublishing, readStatus, servePorts } from './funnel.js'

const NAME = 'pc.tail1234.ts.net'
const TARGET = 'http://127.0.0.1:8723'
// As `tailscale status --json` gives it (trimmed), with Funnel allowed
const STATUS = { BackendState: 'Running', Self: { DNSName: `${NAME}.`, CapMap: { https: null, funnel: null } }, CertDomains: [NAME] }
// A user's own background serve on 8443, as `tailscale serve status --json` shows it
const USER_SERVE = { TCP: { 8443: { HTTPS: true } }, Web: { [`${NAME}:8443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } } }
const published = (port, target = TARGET) => ({
  Foreground: {
    abc123: {
      TCP: { [port]: { HTTPS: true } },
      Web: { [`${NAME}:${port}`]: { Handlers: { '/': { Proxy: target } } } },
      AllowFunnel: { [`${NAME}:${port}`]: true }
    }
  }
})

let root
let pidFile
let status
let serve
let children
let exits

function fakeChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.pid = 4321
  child.killed = false
  child.kill = () => {
    child.killed = true
    setTimeout(() => child.emit('exit', null, 'SIGTERM'), 0)
  }
  return child
}

function makeFunnel(extra = {}) {
  return createFunnel({
    pidFile,
    onExit: detail => exits.push(detail),
    run: async (args) => JSON.stringify(args[0] === 'status' ? status : serve()),
    spawn: (file, args) => {
      const child = fakeChild()
      child.file = file
      child.args = args
      children.push(child)
      return child
    },
    programs: () => ['C:\\Program Files\\Tailscale\\tailscale.exe'],
    exists: () => true,
    nameOf: async () => null,
    openTimeoutMs: 300,
    checkEveryMs: 10,
    ...extra
  })
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-funnel-test-'))
  pidFile = path.join(root, 'assistant-funnel.json')
  status = STATUS
  children = []
  exits = []
  // Nothing served until the child has started, then its funnel
  serve = () => (children.length && !children[children.length - 1].killed ? published(10000) : {})
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('reading Tailscale', () => {
  it('reads the name, HTTPS and Funnel from the status', () => {
    expect(readStatus(STATUS)).toEqual({ running: true, name: NAME, https: true, funnel: true })
    // As measured on a tailnet without Funnel
    expect(readStatus({ ...STATUS, Self: { DNSName: `${NAME}.`, CapMap: { https: null, 'https://tailscale.com/cap/ssh': null } } }).funnel).toBe(false)
    expect(readStatus({ BackendState: 'NeedsLogin', Self: {} })).toEqual({ running: false, name: null, https: false, funnel: false })
  })

  it('counts the ports taken by background and foreground serve alike', () => {
    expect([...servePorts({ ...USER_SERVE, ...published(10000) })].sort((a, b) => a - b)).toEqual([8443, 10000])
    expect([...servePorts({})]).toEqual([])
  })

  it('knows its own funnel only when it is public and goes to its target', () => {
    expect(isPublishing(published(10000), `${NAME}:10000`, TARGET)).toBe(true)
    expect(isPublishing(published(10000, 'http://127.0.0.1:9999'), `${NAME}:10000`, TARGET)).toBe(false)
    const tailnetOnly = published(10000)
    delete tailnetOnly.Foreground.abc123.AllowFunnel
    expect(isPublishing(tailnetOnly, `${NAME}:10000`, TARGET)).toBe(false)
  })

  it('tells why the program stopped or waits, from what it printed', () => {
    const noFunnel = explain('\nFunnel is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/funnel?node=abc\n')
    expect(noFunnel.code).toBe('NO_PERMISSION')
    expect(noFunnel.url).toBe('https://login.tailscale.com/f/funnel?node=abc')
    expect(explain('sending serve config: updating config: listener already exists for port 8443').code).toBe('PORT_IN_USE')
    expect(explain('Press Ctrl+C to exit.')).toBeNull()
  })
})

describe('opening the funnel', () => {
  it('runs `tailscale funnel` in the foreground to 127.0.0.1 and answers with the public name', async () => {
    const funnel = makeFunnel()
    expect(await funnel.open({ port: 10000, target: TARGET })).toEqual({ publicHost: `${NAME}:10000` })
    expect(children).toHaveLength(1)
    expect(children[0].args).toEqual(['funnel', '--https=10000', TARGET])
    expect(children[0].args).not.toContain('--bg')
    expect(JSON.parse(fs.readFileSync(pidFile, 'utf8'))).toEqual({ pid: 4321 })
    expect(funnel.isOpen()).toBe(true)
  })

  it('names 443 without the port', async () => {
    serve = () => (children.length ? published(443) : {})
    expect(await makeFunnel().open({ port: 443, target: TARGET })).toEqual({ publicHost: NAME })
  })

  it('leaves a port someone already serves alone, without starting anything', async () => {
    serve = () => USER_SERVE
    await expect(makeFunnel().open({ port: 8443, target: TARGET })).rejects.toMatchObject({ code: 'PORT_IN_USE' })
    expect(children).toHaveLength(0)
  })

  it('stops and shows the link when Funnel is not allowed (the program waits rather than ends)', async () => {
    serve = () => ({})
    const funnel = makeFunnel()
    const opening = funnel.open({ port: 10000, target: TARGET })
    await new Promise(resolve => setTimeout(resolve, 20))
    children[0].stdout.emit('data', '\nFunnel is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/funnel?node=xyz\n')
    await expect(opening).rejects.toMatchObject({ code: 'NO_PERMISSION', url: 'https://login.tailscale.com/f/funnel?node=xyz' })
    expect(children[0].killed).toBe(true)
    expect(funnel.isOpen()).toBe(false)
  })

  it('passes on tailscaled refusing the port', async () => {
    serve = () => ({})
    const opening = makeFunnel().open({ port: 10000, target: TARGET })
    await new Promise(resolve => setTimeout(resolve, 20))
    children[0].stderr.emit('data', 'sending serve config: updating config: listener already exists for port 10000')
    children[0].emit('exit', 1, null)
    await expect(opening).rejects.toMatchObject({ code: 'PORT_IN_USE' })
  })

  it('refuses what it should not do: other ports, other targets, no HTTPS, Tailscale off', async () => {
    await expect(makeFunnel().open({ port: 8080, target: TARGET })).rejects.toMatchObject({ code: 'BAD_PORT' })
    await expect(makeFunnel().open({ port: 10000, target: 'http://0.0.0.0:8723' })).rejects.toMatchObject({ code: 'BAD_TARGET' })
    status = { ...STATUS, CertDomains: [] }
    await expect(makeFunnel().open({ port: 10000, target: TARGET })).rejects.toMatchObject({ code: 'NO_HTTPS' })
    status = { ...STATUS, BackendState: 'Stopped' }
    await expect(makeFunnel().open({ port: 10000, target: TARGET })).rejects.toMatchObject({ code: 'NOT_RUNNING' })
    expect(children).toHaveLength(0)
  })

  it('gives up when the funnel never shows', async () => {
    serve = () => ({})
    await expect(makeFunnel().open({ port: 10000, target: TARGET })).rejects.toMatchObject({ code: 'TIMEOUT' })
    expect(children[0].killed).toBe(true)
  })
})

describe('after it is up', () => {
  it('ends only its own child when closed, and does not report that as a stop', async () => {
    const funnel = makeFunnel()
    await funnel.open({ port: 10000, target: TARGET })
    funnel.close()
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(children[0].killed).toBe(true)
    expect(exits).toHaveLength(0)
    expect(fs.existsSync(pidFile)).toBe(false)
    expect(funnel.isOpen()).toBe(false)
  })

  it('reports a funnel that stopped by itself', async () => {
    const funnel = makeFunnel()
    await funnel.open({ port: 10000, target: TARGET })
    children[0].stdout.emit('data', 'tailscale is stopped')
    children[0].emit('exit', 1, null)
    expect(exits).toHaveLength(1)
    expect(exits[0].error.code).toBe('NOT_RUNNING')
    expect(funnel.isOpen()).toBe(false)
  })

  it('ends a funnel a crashed app left behind, only if it is Tailscale', async () => {
    fs.writeFileSync(pidFile, JSON.stringify({ pid: 999999 }))
    const asked = []
    await makeFunnel({ nameOf: async (pid) => { asked.push(pid); return 'bash' } }).open({ port: 10000, target: TARGET })
    expect(asked).toEqual([999999])
    // Its own pid is kept now
    expect(JSON.parse(fs.readFileSync(pidFile, 'utf8'))).toEqual({ pid: 4321 })
  })
})
