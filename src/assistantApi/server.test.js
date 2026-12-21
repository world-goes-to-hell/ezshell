import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAssistantApiServer, folderName, forwardedAddress } from './server.js'
import { createAssistantApiConfig } from './config.js'

const ID = '11111111-2222-3333-4444-555555555555'
let root
let config
let token
let server
let port
let locked
let allowed
let sent
let result
let logged
let enabled
const seenRequests = new Set()

function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address()
      probe.close(() => resolve(free))
    })
  })
}

// Which agents may be reached is agentMessages' to decide (agentMessageAssistant.test.js): here it hands over two
const messages = {
  assistantAgents: () => [
    { id: 'claude-1', kind: 'claude', active: true, status: 'idle', cwd: 'C:\\work\\ezshell', role: '리뷰어', shellId: 'local:1' },
    { id: 'codex-2', kind: 'codex', active: true, status: 'busy', cwd: '/home/me/api/', sleeping: true, shellId: 'local:2' }
  ],
  sendFromAssistant(request, { admit }) {
    if (request.to === 'full') throw Object.assign(new Error('이번 실행의 메시지 한도에 도달했습니다.'), { code: 'LIMIT' })
    if (request.to !== 'claude-1') throw new Error('메시지를 받을 실행 중인 에이전트를 찾을 수 없습니다.')
    const duplicate = seenRequests.has(request.requestId)
    if (!duplicate && !admit()) throw Object.assign(new Error('1분에 보낼 수 있는 메시지 수를 넘었습니다.'), { code: 'RATE' })
    if (request.requestId) seenRequests.add(request.requestId)
    sent.push(request)
    return { id: ID, duplicate }
  },
  assistantMessageResult: id => (id === ID ? result : null)
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-assistant-api-test-'))
  config = createAssistantApiConfig({ filePath: path.join(root, 'assistant-api.json') })
  token = config.newToken()
  locked = false
  allowed = true
  sent = []
  logged = []
  enabled = true
  seenRequests.clear()
  result = { id: ID, to: 'claude-1', status: 'unread', readAt: null, sentAt: 1, replies: [] }
  server = createAssistantApiServer({
    config, messages, isLocked: () => locked, isEnabled: () => enabled, isAllowedAddress: () => allowed, pollMs: 20,
    log: (event, detail) => logged.push({ event, ...detail })
  })
  port = await freePort()
  await server.start({ host: '127.0.0.1', port })
})

afterEach(() => {
  server.stop()
  fs.rmSync(root, { recursive: true, force: true })
})

function call(method, pathname, { body, auth = token, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body)
    const req = http.request({
      host: '127.0.0.1', port, method, path: pathname,
      headers: {
        ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
        ...(data !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
        ...headers
      }
    }, (res) => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') }))
    })
    req.on('error', reject)
    if (data !== null) req.write(data)
    req.end()
  })
}

describe('who may call', () => {
  it('refuses a missing or wrong token, and blocks an address after ten wrong ones', async () => {
    expect((await call('GET', '/v1/agents', { auth: null })).status).toBe(401)
    expect((await call('GET', '/v1/agents', { auth: 'f'.repeat(64) })).status).toBe(401)
    for (let i = 0; i < 8; i++) await call('GET', '/v1/agents', { auth: 'wrong' })
    expect((await call('GET', '/v1/agents')).status).toBe(429)
    expect(logged.filter(item => item.event === 'unauthorized')).toHaveLength(10)
  })

  it('stops taking the old token once a new one is made', async () => {
    const fresh = config.newToken()
    expect((await call('GET', '/v1/agents')).status).toBe(401)
    expect((await call('GET', '/v1/agents', { auth: fresh })).status).toBe(200)
  })

  it('refuses browser requests even with the token', async () => {
    const response = await call('GET', '/v1/agents', { headers: { Origin: 'https://evil.example' } })
    expect(response.status).toBe(403)
  })

  it('answers nothing to an address outside Tailscale', async () => {
    allowed = false
    await expect(call('GET', '/v1/agents')).rejects.toThrow()
  })

  it('answers 423 while the app is locked or the API is switched off', async () => {
    locked = true
    expect((await call('GET', '/v1/agents')).status).toBe(423)
    locked = false
    enabled = false
    expect((await call('GET', '/v1/agents')).status).toBe(423)
  })

  it('refuses a request that names another host (a name pointed at this address)', async () => {
    expect((await call('GET', '/v1/agents', { headers: { Host: `rebind.example:${port}` } })).status).toBe(403)
  })
})

describe('agents', () => {
  it('lists the agents that can take a message, with the folder name only', async () => {
    const response = await call('GET', '/v1/agents')
    expect(response).toEqual({
      status: 200,
      body: {
        ok: true,
        agents: [
          { id: 'claude-1', kind: 'claude', role: '리뷰어', status: 'idle', sleeping: false, folder: 'ezshell' },
          { id: 'codex-2', kind: 'codex', role: null, status: 'busy', sleeping: true, folder: 'api' }
        ]
      }
    })
    expect(JSON.stringify(response.body)).not.toContain('work')
  })
})

describe('messages', () => {
  it('sends through the assistant path and logs no text', async () => {
    const response = await call('POST', '/v1/messages', { body: { to: 'claude-1', text: '배포 상태 알려 줘', requestId: 'r1', urgent: true } })
    expect(response).toEqual({ status: 201, body: { ok: true, id: ID } })
    expect(sent).toEqual([{ to: 'claude-1', text: '배포 상태 알려 줘', requestId: 'r1', urgent: true }])
    expect(JSON.stringify(logged)).not.toContain('배포')
  })

  it('passes on why a message was refused, with a status a client can act on', async () => {
    const response = await call('POST', '/v1/messages', { body: { to: 'codex-9', text: '안녕' } })
    expect(response.status).toBe(400)
    expect(response.body.error).toContain('찾을 수 없습니다')
    expect((await call('POST', '/v1/messages', { body: { to: 'full', text: '안녕' } })).status).toBe(503)
  })

  it('counts new messages against the minute only: a retry still gets its id', async () => {
    for (let i = 0; i < 30; i++) {
      expect((await call('POST', '/v1/messages', { body: { to: 'claude-1', text: `${i}`, requestId: `r${i}` } })).status).toBe(201)
    }
    expect((await call('POST', '/v1/messages', { body: { to: 'claude-1', text: 'new', requestId: 'r30' } })).status).toBe(429)
    expect(await call('POST', '/v1/messages', { body: { to: 'claude-1', text: '0', requestId: 'r0' } })).toEqual({ status: 201, body: { ok: true, id: ID } })
  })

  it('takes JSON objects only', async () => {
    expect((await call('POST', '/v1/messages', { body: 'not json' })).status).toBe(400)
    expect((await call('POST', '/v1/messages', { body: [1] })).status).toBe(400)
    expect((await call('POST', '/v1/messages', { body: { to: 'claude-1', text: 'x', urgent: 'yes' } })).status).toBe(400)
    expect((await call('POST', '/v1/messages', { body: { to: 'claude-1', text: 'x'.repeat(40_000) } })).status).toBe(413)
  })

  it('reads a message now, and waits for a reply when asked', async () => {
    expect((await call('GET', `/v1/messages/${ID}`)).body.message.status).toBe('unread')
    expect((await call('GET', '/v1/messages/22222222-2222-3333-4444-555555555555')).status).toBe(404)
    expect((await call('GET', '/v1/messages/not-an-id')).status).toBe(404)

    const waiting = call('GET', `/v1/messages/${ID}?wait=5`)
    setTimeout(() => { result = { ...result, status: 'answered', replies: [{ id: 'r', text: '완료', sentAt: 2, status: 'completed' }] } }, 100)
    const response = await waiting
    expect(response.body.message.replies.map(reply => reply.text)).toEqual(['완료'])

    // `since`: the replies already seen are not waited for again
    const next = call('GET', `/v1/messages/${ID}?wait=5&since=1`)
    setTimeout(() => { result = { ...result, replies: [...result.replies, { id: 's', text: '추가', sentAt: 3, status: null }] } }, 100)
    expect((await next).body.message.replies).toHaveLength(2)
  })

  it('refuses the waiting requests when the token is replaced', async () => {
    const waiting = call('GET', `/v1/messages/${ID}?wait=5`)
    await new Promise(resolve => setTimeout(resolve, 100))
    const replacement = config.newToken()
    server.revokeToken()
    expect((await waiting).status).toBe(401)
    expect((await call('GET', '/v1/agents', { auth: replacement })).status).toBe(200)
  })

  it('rejects a message when the token changes between the headers and the body', async () => {
    const matched = config.tokenMatches
    let received
    const authorized = new Promise(resolve => { received = resolve })
    config.tokenMatches = value => {
      const valid = matched(value)
      received()
      return valid
    }
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/v1/messages',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } })
    const status = new Promise((resolve, reject) => {
      req.on('response', res => { res.resume(); resolve(res.statusCode) })
      req.on('error', reject)
    })
    req.flushHeaders()
    await authorized
    config.newToken()
    server.revokeToken()
    req.end(JSON.stringify({ to: 'claude-1', text: 'old request' }))
    expect(await status).toBe(401)
    expect(sent).toEqual([])
  })

  it('refuses other paths and methods', async () => {
    expect((await call('GET', '/v1/nothing')).status).toBe(404)
    expect((await call('POST', '/v1/agents', { body: {} })).status).toBe(405)
    expect((await call('GET', '/v1/messages')).status).toBe(405)
  })
})

it('gives the OpenAPI description on the Tailscale address too, with its own address and full wait', async () => {
  const response = await call('GET', '/openapi.json', { auth: null })
  expect(response.body.servers).toEqual([{ url: `http://127.0.0.1:${port}` }])
  expect(response.body.paths['/v1/messages/{id}'].get.parameters.find(item => item.name === 'wait').schema.maximum).toBe(90)
})

describe('through the public tunnel (ngrok, on 127.0.0.1)', () => {
  const PUBLIC = 'quiet-otter-12.ngrok-free.app'
  // As the tunnel hands a request on: the public name in Host, the caller in X-Forwarded-For
  const viaTunnel = (method, pathname, { from = '203.0.113.7', headers = {}, ...rest } = {}) =>
    call(method, pathname, { ...rest, headers: { Host: PUBLIC, ...(from ? { 'X-Forwarded-For': from } : {}), ...headers } })

  beforeEach(async () => {
    server.stop()
    // The Tailscale address check is not what lets these in
    server = createAssistantApiServer({ config, messages, isLocked: () => locked, isEnabled: () => enabled, isAllowedAddress: () => false, pollMs: 20, log: (event, detail) => logged.push({ event, ...detail }) })
    port = await freePort()
    await server.start({ host: '127.0.0.1', port, publicHost: PUBLIC })
  })

  it('answers what the tunnel hands on under the public name, and nothing else', async () => {
    expect((await viaTunnel('GET', '/v1/agents')).status).toBe(200)
    // Not through the tunnel: no forwarded caller
    await expect(viaTunnel('GET', '/v1/agents', { from: null })).rejects.toThrow()
    expect((await viaTunnel('GET', '/v1/agents', { headers: { Host: `127.0.0.1:${port}` } })).status).toBe(403)
    expect((await viaTunnel('GET', '/v1/agents', { headers: { Origin: 'https://evil.example' } })).status).toBe(403)
  })

  it('blocks wrong tokens by the forwarded caller, not the whole tunnel', async () => {
    for (let i = 0; i < 10; i++) await viaTunnel('GET', '/v1/agents', { auth: 'wrong', from: '198.51.100.1' })
    expect((await viaTunnel('GET', '/v1/agents', { from: '198.51.100.1' })).status).toBe(429)
    expect((await viaTunnel('GET', '/v1/agents', { from: '203.0.113.7' })).status).toBe(200)
    expect(logged.filter(item => item.event === 'unauthorized').every(item => item.address === '198.51.100.1')).toBe(true)
  })

  it('gives the OpenAPI description without the token, with the public address and the shorter wait', async () => {
    const response = await viaTunnel('GET', '/openapi.json', { auth: null })
    expect(response.status).toBe(200)
    expect(response.body.servers).toEqual([{ url: `https://${PUBLIC}` }])
    expect(Object.keys(response.body.paths)).toEqual(['/v1/agents', '/v1/messages', '/v1/messages/{id}'])
    const wait = response.body.paths['/v1/messages/{id}'].get.parameters.find(item => item.name === 'wait')
    expect(wait.schema.maximum).toBe(50)
    locked = true
    expect((await viaTunnel('GET', '/openapi.json', { auth: null })).status).toBe(423)
  })

  it('opens on 127.0.0.1 only', async () => {
    const other = createAssistantApiServer({ config, messages, isLocked: () => false })
    await expect(other.start({ host: '0.0.0.0', port: await freePort(), publicHost: PUBLIC })).rejects.toThrow()
    expect(other.isRunning()).toBe(false)
  })

  it('takes either form of the name on 443', async () => {
    server.stop()
    port = await freePort()
    await server.start({ host: '127.0.0.1', port, publicHost: 'quiet-otter-12.ngrok-free.app:443' })
    expect((await viaTunnel('GET', '/v1/agents', { headers: { Host: 'quiet-otter-12.ngrok-free.app' } })).status).toBe(200)
    expect((await viaTunnel('GET', '/v1/agents', { headers: { Host: 'QUIET-OTTER-12.ngrok-free.app:443' } })).status).toBe(200)
    expect((await viaTunnel('GET', '/openapi.json', { auth: null })).body.servers).toEqual([{ url: 'https://quiet-otter-12.ngrok-free.app' }])
  })
})

it('reads the forwarded caller as the tunnel puts it, and nothing that is not an address', () => {
  expect(forwardedAddress('100.84.246.105')).toBe('100.84.246.105')
  // A proxy appends: the last entry is the one the nearest (the tunnel) put
  expect(forwardedAddress('6.6.6.6, 203.0.113.7')).toBe('203.0.113.7')
  expect(forwardedAddress('2001:db8::1')).toBe('2001:db8::1')
  expect(forwardedAddress(undefined)).toBeNull()
  expect(forwardedAddress('<script>')).toBeNull()
})

it('picks a free port when given port 0 and says which', async () => {
  const other = createAssistantApiServer({ config, messages, isLocked: () => false })
  const picked = await other.start({ host: '127.0.0.1', port: 0, publicHost: 'quiet-otter-12.ngrok-free.app' })
  try {
    expect(picked).toBeGreaterThan(0)
    // fetch() will not set Host
    const status = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: picked, path: '/openapi.json', headers: { Host: 'quiet-otter-12.ngrok-free.app', 'X-Forwarded-For': '203.0.113.9' } }, res => {
        res.resume()
        resolve(res.statusCode)
      }).on('error', reject)
    })
    expect(status).toBe(200)
  } finally {
    other.stop()
  }
})

it('remembers at most so many callers with wrong tokens, and keeps refusing the rest', async () => {
  const at = { now: 0 }
  const other = createAssistantApiServer({ config, messages, isLocked: () => false, isAllowedAddress: () => false, now: () => at.now })
  const picked = await other.start({ host: '127.0.0.1', port: 0, publicHost: 'quiet-otter-12.ngrok-free.app' })
  const ask = from => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: picked, path: '/v1/agents', agent: false, headers: { Host: 'quiet-otter-12.ngrok-free.app', 'X-Forwarded-For': from, Authorization: 'Bearer wrong' } }, res => {
      res.resume()
      resolve(res.statusCode)
    }).on('error', reject)
  })
  try {
    for (let i = 0; i < 1005; i++) await ask(`10.${Math.floor(i / 256)}.${i % 256}.1`)
    expect(await ask('203.0.113.200')).toBe(401)
  } finally {
    other.stop()
  }
}, 30_000)

it('keeps only the last folder name', () => {
  expect(folderName('C:\\Users\\me\\project\\')).toBe('project')
  expect(folderName('/srv/app')).toBe('app')
  expect(folderName('')).toBeNull()
})

it('stays closed when stopped while it was starting', async () => {
  const other = createAssistantApiServer({ config, messages, isLocked: () => false })
  const otherPort = await freePort()
  const starting = other.start({ host: '127.0.0.1', port: otherPort })
  other.stop()
  await starting
  expect(other.isRunning()).toBe(false)
  await new Promise(resolve => setTimeout(resolve, 50))
  await expect(fetch(`http://127.0.0.1:${otherPort}/v1/agents`)).rejects.toThrow()
})
