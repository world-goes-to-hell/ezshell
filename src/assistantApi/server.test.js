import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAssistantApiServer, folderName } from './server.js'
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
    server.stop({ revoked: true })
    expect((await waiting).status).toBe(401)
  })

  it('refuses other paths and methods', async () => {
    expect((await call('GET', '/v1/nothing')).status).toBe(404)
    expect((await call('POST', '/v1/agents', { body: {} })).status).toBe(405)
    expect((await call('GET', '/v1/messages')).status).toBe(405)
  })
})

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
