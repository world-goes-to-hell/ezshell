import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerAssistantApi } from './controller.js'

const AUTHTOKEN = '2abcDEFghiJKLmnoPQRstuVWXyz_0123456789abcdEFGH'
const PUBLIC_HOST = 'quiet-otter-12.ngrok-free.app'
const PUBLIC_URL = `https://${PUBLIC_HOST}`

/** Stands in for ngrokTunnel.js */
function fakeTunnel() {
  const tunnel = {
    opened: [],
    forwarded: [],
    closes: 0,
    failWith: null,
    state: 'off',
    availability: () => ({ ok: true }),
    async open({ authtoken }) {
      tunnel.opened.push(authtoken)
      if (tunnel.failWith) throw tunnel.failWith
      tunnel.state = 'online'
      return { url: PUBLIC_URL, host: PUBLIC_HOST }
    },
    async forward(target) { tunnel.forwarded.push(target) },
    async close() {
      tunnel.closes += 1
      tunnel.state = 'off'
    },
    status: () => ({ state: tunnel.state, url: tunnel.state === 'off' ? null : PUBLIC_URL, error: null })
  }
  return tunnel
}

/** Reversible and recognisable, like safeStorage's output is opaque */
const sealer = {
  available: true,
  isAvailable: () => sealer.available,
  seal: text => Buffer.from(`sealed:${text}`).toString('base64'),
  unseal: sealed => Buffer.from(sealed, 'base64').toString().replace(/^sealed:/, '')
}

function getViaTunnel(port, token) {
  return new Promise((resolve, reject) => {
    const headers = { Host: PUBLIC_HOST, 'X-Forwarded-For': '203.0.113.9' }
    if (token) headers.Authorization = `Bearer ${token}`
    http.get({ host: '127.0.0.1', port, path: token ? '/v1/agents' : '/openapi.json', headers }, res => {
      let body = ''
      res.on('data', chunk => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body) }))
    }).on('error', reject)
  })
}

let root
let handlers
let tunnel
let locked
let opened
let api
const frame = {}
const event = { senderFrame: frame, sender: { mainFrame: frame } }
const invoke = (channel, ...args) => handlers.get(channel)(event, ...args)

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-assistant-controller-test-'))
  handlers = new Map()
  tunnel = fakeTunnel()
  locked = false
  opened = []
  sealer.available = true
  api = registerAssistantApi({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    userDataPath: root,
    isLocked: () => locked,
    messages: { assistantAgents: () => [] },
    fromMainWindow: () => true,
    networkInterfaces: () => ({}),
    sealer,
    openExternal: url => { opened.push(url) },
    tunnel
  })
})

afterEach(() => {
  api.stop()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('the ngrok tunnel mode', () => {
  it('is chosen only after the user agrees that ngrok can read what passes', async () => {
    expect(await invoke('assistant-api-set-mode', 'ngrok')).toMatchObject({ success: false })
    expect(await invoke('assistant-api-set-mode', 'lan', true)).toMatchObject({ success: false })
    const chosen = await invoke('assistant-api-set-mode', 'ngrok', true)
    expect(chosen).toMatchObject({ success: true, mode: 'ngrok' })
    expect(chosen.ngrok.consentAt).toBeTypeOf('number')
    // Agreed once: switching back and forth does not ask again
    await invoke('assistant-api-set-mode', 'tailnet')
    expect(await invoke('assistant-api-set-mode', 'ngrok')).toMatchObject({ success: true, mode: 'ngrok' })
  })

  it('keeps the authtoken sealed, never hands it back, and refuses to keep it unsealed', async () => {
    sealer.available = false
    expect(await invoke('assistant-api-set-ngrok-authtoken', AUTHTOKEN)).toMatchObject({ success: false, error: expect.stringContaining('safeStorage') })
    sealer.available = true
    expect(await invoke('assistant-api-set-ngrok-authtoken', 'not a token')).toMatchObject({ success: false })
    const saved = await invoke('assistant-api-set-ngrok-authtoken', `  ${AUTHTOKEN}\n`)
    expect(saved.ngrok.hasAuthtoken).toBe(true)
    expect(JSON.stringify(saved)).not.toContain(AUTHTOKEN)
    expect(fs.readFileSync(path.join(root, 'assistant-api.json'), 'utf8')).not.toContain(AUTHTOKEN)
    expect((await invoke('assistant-api-set-ngrok-authtoken', null)).ngrok.hasAuthtoken).toBe(false)
  })

  it('opens the tunnel to a free port on 127.0.0.1, and closes both when locked', async () => {
    await invoke('assistant-api-set-mode', 'ngrok', true)
    await invoke('assistant-api-set-ngrok-authtoken', AUTHTOKEN)
    const on = await invoke('assistant-api-set-enabled', true)
    expect(on).toMatchObject({ success: true, isRunning: true, url: PUBLIC_URL, openApiUrl: `${PUBLIC_URL}/openapi.json` })
    expect(on.token).toMatch(/^[0-9a-f]{64}$/)
    expect(tunnel.opened).toEqual([AUTHTOKEN])
    const [target] = tunnel.forwarded
    expect(target).toMatch(/^127\.0\.0\.1:\d+$/)
    const local = Number(target.split(':')[1])
    const described = await getViaTunnel(local)
    expect(described.status).toBe(200)
    expect(described.body.servers).toEqual([{ url: PUBLIC_URL }])

    locked = true
    const closesBefore = tunnel.closes
    api.stop()
    expect(tunnel.closes).toBeGreaterThan(closesBefore)
    await expect(getViaTunnel(local)).rejects.toThrow()
    locked = false
    await api.start()
    expect(tunnel.opened).toEqual([AUTHTOKEN, AUTHTOKEN])
  })

  it('rotates the API token without closing or reopening the ngrok endpoint', async () => {
    await invoke('assistant-api-set-mode', 'ngrok', true)
    await invoke('assistant-api-set-ngrok-authtoken', AUTHTOKEN)
    const on = await invoke('assistant-api-set-enabled', true)
    const closes = tunnel.closes
    const port = Number(tunnel.forwarded[0].split(':')[1])
    const renewed = await invoke('assistant-api-new-token')
    expect(renewed).toMatchObject({ isRunning: true, url: PUBLIC_URL })
    expect(tunnel.closes).toBe(closes)
    expect(tunnel.opened).toEqual([AUTHTOKEN])
    expect((await getViaTunnel(port, on.token)).status).toBe(401)
    expect((await getViaTunnel(port, renewed.token)).status).toBe(200)
  })

  it('says what is missing instead of opening', async () => {
    await invoke('assistant-api-set-mode', 'ngrok', true)
    const on = await invoke('assistant-api-set-enabled', true)
    expect(on).toMatchObject({ isRunning: false, url: null, error: expect.stringContaining('authtoken') })
    expect(tunnel.opened).toEqual([])
  })

  it('tries again by itself when ngrok could not be reached, and not on a wrong authtoken', async () => {
    vi.useFakeTimers()
    try {
      await invoke('assistant-api-set-mode', 'ngrok', true)
      await invoke('assistant-api-set-ngrok-authtoken', AUTHTOKEN)
      tunnel.failWith = Object.assign(new Error('ngrok 에 연결하지 못했습니다.'), { code: 'NETWORK' })
      const on = await invoke('assistant-api-set-enabled', true)
      expect(on).toMatchObject({ isRunning: false, error: expect.stringContaining('연결하지 못했습니다') })
      tunnel.failWith = null
      await vi.advanceTimersByTimeAsync(30_000)
      await vi.waitFor(() => expect(tunnel.opened).toHaveLength(2))

      tunnel.failWith = Object.assign(new Error('ngrok authtoken 이 맞지 않습니다.'), { code: 'BAD_AUTHTOKEN' })
      await invoke('assistant-api-set-ngrok-authtoken', AUTHTOKEN)
      await vi.advanceTimersByTimeAsync(60_000)
      // The status look does not send a wrong authtoken again either
      await invoke('assistant-api-status')
      expect(tunnel.opened).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens again when locked and unlocked while the tunnel was still opening', async () => {
    await invoke('assistant-api-set-mode', 'ngrok', true)
    await invoke('assistant-api-set-ngrok-authtoken', AUTHTOKEN)
    await invoke('assistant-api-set-enabled', false)
    let release
    const slowOpen = tunnel.open
    tunnel.open = async (options) => {
      await new Promise(resolve => { release = resolve })
      return slowOpen(options)
    }
    // Switched on: the tunnel is opening
    const first = invoke('assistant-api-set-enabled', true)
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    locked = true
    api.stop()
    locked = false
    const second = api.start()
    tunnel.open = slowOpen
    release()
    await first
    await second
    expect((await invoke('assistant-api-status')).isRunning).toBe(true)
  })

  it('opens only the pages it knows, by name, and not while locked', async () => {
    locked = true
    expect(await invoke('assistant-api-open-page', 'ngrok-authtoken')).toMatchObject({ success: false })
    locked = false
    expect(await invoke('assistant-api-open-page', 'https://evil.example')).toMatchObject({ success: false })
    expect(await invoke('assistant-api-open-page', 'ngrok-authtoken')).toEqual({ success: true })
    expect(opened).toEqual(['https://dashboard.ngrok.com/get-started/your-authtoken'])
  })
})
