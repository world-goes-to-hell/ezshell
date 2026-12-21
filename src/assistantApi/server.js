// The AI assistant API: a small JSON API through which the user's AI assistant (by way of the user's
// home server on the same Tailscale network) lists the PC's agents, sends one a message and reads
// its replies. Messages go into the agent's inbox the way the user's own do (agentMessages.js),
// never into a shell. Listens either on this PC's Tailscale address, answering only Tailscale
// addresses, or (the public tunnel: ngrok, ngrokTunnel.js) on 127.0.0.1, answering only what the
// tunnel hands on. Every request carries the token made in the settings.
// Design: docs/architecture/assistant-api.md
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.
const http = require('http')
const path = require('path')
const { isTailnetAddress } = require('../remoteAccess/tailnet.js')

const MAX_BODY_BYTES = 32 * 1024
/** Longest a reply is waited for in one request (proxies in between often cut at 100 seconds) */
const MAX_WAIT_SECONDS = 90
/** The same through the public tunnel: the assistant's side often cuts at about a minute */
const TUNNEL_MAX_WAIT_SECONDS = 50
const POLL_MS = 500
/** Requests waiting for a reply at once, all callers together */
const MAX_WAITS = 16
/** Wrong tokens from one address before it is refused for a while */
const MAX_FAILURES = 10
const FAILURE_WINDOW_MS = 5 * 60_000
const BLOCK_MS = 5 * 60_000
/** Callers whose wrong tokens are remembered at once: through the public tunnel there is no end to new addresses */
const MAX_TRACKED_CALLERS = 1000
/** Wrong-token lines written to the log in one minute, all callers together */
const MAX_UNAUTHORIZED_LOGS_PER_MINUTE = 30
/** Messages sent in one minute, all callers together */
const MAX_SENDS_PER_MINUTE = 30
const MESSAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }

/** Only the last folder name leaves the PC, never the path */
function folderName(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return null
  const trimmed = cwd.replace(/[\\/]+$/, '')
  const name = path.win32.basename(trimmed) || path.posix.basename(trimmed)
  return name ? name.slice(0, 120) : null
}

const isLoopback = address => /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/i.test(String(address ?? ''))

/**
 * The caller's address as the tunnel hands it on (the last X-Forwarded-For entry: the tunnel adds
 * the real one after any the caller sent), or null: a request without it did not come through the tunnel
 */
function forwardedAddress(header) {
  const value = Array.isArray(header) ? header[header.length - 1] : header
  const last = String(value ?? '').split(',').pop().trim()
  return /^[0-9a-f.:]{2,45}$/i.test(last) ? last.replace(/^::ffff:/i, '') : null
}

/** OpenAPI description of the three paths, for an assistant that imports one (ChatGPT Actions and the like) */
function openApi(serverUrl, maxWait) {
  const messageId = { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }
  return {
    openapi: '3.1.0',
    info: {
      title: 'ezShell agents',
      version: '1.0.0',
      description: "Message the coding agents (Claude Code, Codex) running in ezShell on the user's PC. List agents, send one a message, then read its replies. An agent may first reply with status \"deferred\" and later again with \"completed\"."
    },
    servers: [{ url: serverUrl }],
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
    security: [{ bearer: [] }],
    paths: {
      '/v1/agents': {
        get: {
          operationId: 'listAgents',
          summary: 'Agents that can take a message now: id, kind, role, status, sleeping, folder name',
          responses: { 200: { description: '{ ok, agents: [...] }' } }
        }
      },
      '/v1/messages': {
        post: {
          operationId: 'sendMessage',
          summary: 'Send a message to one agent. Returns the message id.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['to', 'text'],
                  properties: {
                    to: { type: 'string', description: 'Agent id from listAgents, e.g. claude-1' },
                    text: { type: 'string', minLength: 1, maxLength: 8000 },
                    requestId: { type: 'string', maxLength: 100, description: 'Optional. Retrying with the same id never sends twice.' },
                    urgent: { type: 'boolean', description: 'Interrupt the agent while it works' }
                  }
                }
              }
            }
          },
          responses: { 201: { description: '{ ok, id }' } }
        }
      },
      '/v1/messages/{id}': {
        get: {
          operationId: 'getMessage',
          summary: 'Read state (unread, read, acknowledged, answered) and the replies of a sent message',
          parameters: [
            messageId,
            { name: 'wait', in: 'query', schema: { type: 'integer', minimum: 0, maximum: maxWait }, description: `Seconds to wait for a new reply (at most ${maxWait})` },
            { name: 'since', in: 'query', schema: { type: 'integer', minimum: 0 }, description: 'Number of replies already seen: wait for the next one' }
          ],
          responses: { 200: { description: '{ ok, message: { status, replies: [{ text, status }] } }' } }
        }
      }
    }
  }
}

function bearerOf(header) {
  const match = /^Bearer\s+(\S+)$/i.exec(String(header ?? ''))
  return match ? match[1] : null
}

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) {
      reject(new HttpError(415, 'Content-Type 은 application/json 이어야 합니다.'))
      return
    }
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      if (size > MAX_BODY_BYTES) return
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        chunks.length = 0
        // Answered at once; the rest of the upload is read and dropped, and cut off if it never ends (handle)
        reject(new HttpError(413, '요청 본문이 너무 큽니다.'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object')
        resolve(value)
      } catch {
        reject(new HttpError(400, '본문이 올바른 JSON 객체가 아닙니다.'))
      }
    })
    req.on('error', reject)
  })
}

/**
 * @param {object} options
 * @param {{ tokenMatches(token: string): boolean }} options.config
 * @param {object} options.messages agentMessages: assistantAgents, sendFromAssistant, assistantMessageResult
 * @param {() => boolean} options.isLocked
 * @param {() => boolean} [options.isEnabled] switched off in the settings: nothing is served even if still listening
 * @param {(event: string, detail?: object) => void} [options.log] what was done, never the text
 */
function createAssistantApiServer({ config, messages, isLocked, isEnabled = () => true, log = () => {}, now = Date.now, isAllowedAddress = isTailnetAddress, pollMs = POLL_MS }) {
  let server = null
  /** The server while it is starting to listen: stop() closes this one too */
  let pending = null
  /**
   * How it was started. `hosts`: the Host names it answers, `<address>:<port>` it listens on or the
   * tunnel's public name: another Host is a name pointed at it (DNS rebinding), not the home server
   * or the tunnel. `tunnel`: behind the tunnel on 127.0.0.1, the caller known from X-Forwarded-For.
   */
  let listening = null
  const failures = new Map()
  const waits = new Set()
  let sends = []
  let unauthorizedLogs = []

  const send = (res, status, body) => {
    if (res.headersSent || res.destroyed) return
    res.writeHead(status, HEADERS)
    res.end(JSON.stringify(body))
  }

  function isBlocked(address) {
    const entry = failures.get(address)
    if (!entry) return false
    if (entry.blockedUntil > now()) return true
    if (entry.blockedUntil || now() - entry.firstAt > FAILURE_WINDOW_MS) failures.delete(address)
    return false
  }

  function countFailure(address) {
    if (!failures.has(address) && failures.size >= MAX_TRACKED_CALLERS) {
      const at = now()
      for (const [key, entry] of failures) if (!(entry.blockedUntil > at) && at - entry.firstAt > FAILURE_WINDOW_MS) failures.delete(key)
      // Still full: the caller is refused all the same (401), just not remembered
      if (failures.size >= MAX_TRACKED_CALLERS) return
    }
    const entry = failures.get(address) ?? { count: 0, firstAt: now(), blockedUntil: 0 }
    entry.count += 1
    if (entry.count >= MAX_FAILURES) entry.blockedUntil = now() + BLOCK_MS
    failures.set(address, entry)
  }

  function listAgents() {
    return messages.assistantAgents()
      .map(agent => ({
        id: agent.id,
        kind: agent.kind,
        role: agent.role ?? null,
        status: agent.status ?? 'unknown',
        sleeping: agent.sleeping === true,
        folder: folderName(agent.cwd)
      }))
  }

  async function sendMessage(req, address) {
    const body = await readJson(req)
    // The API token may have been replaced while the client was uploading the body.
    if (!config.tokenMatches(bearerOf(req.headers.authorization))) throw new HttpError(401, '토큰이 바뀌었습니다.')
    if (body.urgent !== undefined && typeof body.urgent !== 'boolean') throw new HttpError(400, 'urgent 는 true 또는 false 여야 합니다.')
    const at = now()
    sends = sends.filter(time => at - time < 60_000)
    // Counted only when a new message is made: a retry of one already taken gets its id back
    const admit = () => sends.length < MAX_SENDS_PER_MINUTE
    let result
    try {
      result = messages.sendFromAssistant({ to: body.to, text: body.text, requestId: body.requestId, urgent: body.urgent }, { admit })
    } catch (error) {
      log('send', { address, to: typeof body.to === 'string' ? body.to.slice(0, 64) : null, ok: false })
      // Locked while the body came in, the run's message cap, the rate: told apart so a client knows to retry
      const status = error.code === 'LOCKED' || isLocked() ? 423 : error.code === 'RATE' ? 429 : error.code === 'LIMIT' ? 503 : 400
      throw new HttpError(status, error.message)
    }
    if (!result.duplicate) sends.push(at)
    log('send', { address, to: body.to, chars: body.text.length, ok: true, ...(result.duplicate ? { duplicate: true } : {}) })
    return result
  }

  /** The message's state now, or once a reply past the first `since` arrives (at most `wait` seconds) */
  function readMessage(req, res, id, query) {
    if (!MESSAGE_ID.test(id)) throw new HttpError(404, '메시지를 찾을 수 없습니다.')
    const first = messages.assistantMessageResult(id)
    if (!first) throw new HttpError(404, '메시지를 찾을 수 없습니다.')
    const wait = Math.min(maxWait(), Math.max(0, Number.parseInt(query.get('wait') ?? '0', 10) || 0))
    const since = Math.max(0, Number.parseInt(query.get('since') ?? '0', 10) || 0)
    const isDone = result => result.replies.length > since || result.status === 'acknowledged'
    if (!wait || isDone(first)) return send(res, 200, { ok: true, message: first })
    if (waits.size >= MAX_WAITS) throw new HttpError(429, '답장을 기다리는 요청이 너무 많습니다. wait 없이 다시 확인해 주세요.')
    const deadline = now() + wait * 1000
    const entry = {}
    const finish = ({ revoked = false } = {}) => {
      clearInterval(entry.timer)
      waits.delete(entry)
      // The token it came with was replaced: nothing more goes to it
      if (revoked) return send(res, 401, { ok: false, error: '토큰이 바뀌었습니다.' })
      if (isLocked() || !isEnabled()) return send(res, 423, { ok: false, error: 'PC 의 ezShell 이 잠겼습니다.' })
      const result = messages.assistantMessageResult(id)
      if (!result) return send(res, 404, { ok: false, error: '메시지를 찾을 수 없습니다.' })
      send(res, 200, { ok: true, message: result })
    }
    entry.finish = finish
    entry.timer = setInterval(() => {
      const result = messages.assistantMessageResult(id)
      if (!result || isDone(result) || now() >= deadline || isLocked() || !isEnabled()) finish()
    }, pollMs)
    waits.add(entry)
    res.on('close', () => {
      clearInterval(entry.timer)
      waits.delete(entry)
    })
  }

  const maxWait = () => (listening?.tunnel ? TUNNEL_MAX_WAIT_SECONDS : MAX_WAIT_SECONDS)

  async function route(req, res, address, url) {
    const parts = url.pathname.split('/').filter(Boolean)
    if (parts[0] !== 'v1') throw new HttpError(404, '없는 주소입니다.')
    if (parts.length === 2 && parts[1] === 'agents') {
      if (req.method !== 'GET') throw new HttpError(405, 'GET 만 받습니다.')
      log('agents', { address })
      return send(res, 200, { ok: true, agents: listAgents() })
    }
    if (parts.length === 2 && parts[1] === 'messages') {
      if (req.method !== 'POST') throw new HttpError(405, 'POST 만 받습니다.')
      const result = await sendMessage(req, address)
      return send(res, 201, { ok: true, id: result.id })
    }
    if (parts.length === 3 && parts[1] === 'messages') {
      if (req.method !== 'GET') throw new HttpError(405, 'GET 만 받습니다.')
      return readMessage(req, res, parts[2], url.searchParams)
    }
    throw new HttpError(404, '없는 주소입니다.')
  }

  async function handle(req, res) {
    const current = listening
    if (!current) return send(res, 503, { ok: false, error: '닫히는 중입니다.' })
    // Through the tunnel every caller arrives on 127.0.0.1: it is told apart by the address the
    // tunnel forwards, so that wrong tokens from one caller do not lock out the others
    const address = current.tunnel
      ? (isLoopback(req.socket.remoteAddress) ? forwardedAddress(req.headers['x-forwarded-for']) : null)
      : (isAllowedAddress(req.socket.remoteAddress) ? String(req.socket.remoteAddress ?? '').replace(/^::ffff:/i, '') : null)
    // Anything not from Tailscale (or, on the tunnel, not handed on by it) gets nothing, not even an error
    if (!address) {
      req.socket.destroy()
      return
    }
    // A page in a browser has no business here: the token would be the only thing between it and the agents
    if (req.headers.origin !== undefined || !current.hosts.has(String(req.headers.host ?? '').toLowerCase())) return send(res, 403, { ok: false, error: '브라우저 요청이나 다른 이름으로 온 요청은 받지 않습니다.' })
    const url = new URL(req.url || '/', 'http://localhost')
    // Read without the token, so an assistant can import it; it tells nothing about the PC but the address
    if (url.pathname === '/openapi.json' && req.method === 'GET') {
      if (isLocked() || !isEnabled()) return send(res, 423, { ok: false, error: 'PC 의 ezShell 이 잠겨 있거나 AI 비서 API 가 꺼져 있습니다.' })
      return send(res, 200, openApi(current.url, maxWait()))
    }
    if (isBlocked(address)) return send(res, 429, { ok: false, error: '토큰을 여러 번 틀려 잠시 막았습니다.' })
    if (!config.tokenMatches(bearerOf(req.headers.authorization))) {
      countFailure(address)
      const at = now()
      unauthorizedLogs = unauthorizedLogs.filter(time => at - time < 60_000)
      if (unauthorizedLogs.length < MAX_UNAUTHORIZED_LOGS_PER_MINUTE) {
        unauthorizedLogs.push(at)
        log('unauthorized', { address })
      }
      return send(res, 401, { ok: false, error: '토큰이 맞지 않습니다.' })
    }
    failures.delete(address)
    if (isLocked() || !isEnabled()) return send(res, 423, { ok: false, error: 'PC 의 ezShell 이 잠겨 있거나 AI 비서 API 가 꺼져 있습니다.' })
    try {
      await route(req, res, address, url)
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      if (status === 413) res.once('finish', () => setTimeout(() => { if (!req.readableEnded) req.destroy() }, 1000).unref())
      send(res, status, { ok: false, error: status === 500 ? '요청을 처리하지 못했습니다.' : error.message })
    }
  }

  /**
   * `publicHost`: the tunnel's public name as callers send it in Host (`<name>.ngrok-free.dev`, with
   * `:<port>` unless 443). Given, it listens behind the tunnel: on 127.0.0.1 only, never anywhere else.
   * Resolves with the port it listens on (port 0 picks a free one), or null if stopped while starting.
   */
  function start({ host, port, publicHost = null }) {
    if (server) return Promise.resolve()
    const tunnel = typeof publicHost === 'string' && publicHost.length > 0
    if (tunnel && host !== '127.0.0.1') return Promise.reject(new Error('공개 터널은 127.0.0.1 에서만 엽니다.'))
    return new Promise((resolve, reject) => {
      const created = http.createServer((req, res) => {
        handle(req, res).catch(() => send(res, 500, { ok: false, error: '요청을 처리하지 못했습니다.' }))
      })
      created.requestTimeout = (MAX_WAIT_SECONDS + 30) * 1000
      pending = created
      created.once('error', error => {
        if (pending === created) pending = null
        reject(error)
      })
      created.listen(port, host, () => {
        created.removeAllListeners('error')
        created.on('error', () => { /* per-connection errors are not fatal */ })
        created.on('clientError', (_error, socket) => socket.destroy())
        // Stopped while it was starting: it stays closed
        if (pending !== created) {
          created.close()
          resolve(null)
          return
        }
        pending = null
        server = created
        if (tunnel) {
          const name = publicHost.toLowerCase()
          // On 443 a caller may name the port or leave it out
          const hosts = name.endsWith(':443') ? [name, name.slice(0, -4)] : name.includes(':') ? [name] : [name, `${name}:443`]
          listening = { tunnel: true, hosts: new Set(hosts), url: `https://${hosts.find(item => !item.endsWith(':443'))}` }
        } else {
          const own = `${host.includes(':') ? `[${host}]` : host}:${port}`
          listening = { tunnel: false, hosts: new Set([own.toLowerCase()]), url: `http://${own}` }
        }
        resolve(created.address().port)
      })
    })
  }

  /** `revoked`: the token was replaced, and the requests still waiting are refused rather than answered */
  function stop({ revoked = false } = {}) {
    for (const entry of [...waits]) entry.finish({ revoked })
    pending = null
    if (!server) return
    const closing = server
    server = null
    listening = null
    closing.close()
    closing.closeAllConnections()
  }

  function revokeToken() {
    for (const entry of [...waits]) entry.finish({ revoked: true })
  }

  return { start, stop, revokeToken, isRunning: () => server !== null }
}

module.exports = { createAssistantApiServer, folderName, forwardedAddress, MAX_WAIT_SECONDS, TUNNEL_MAX_WAIT_SECONDS }
