// Rocket.Chat REST client for the main process (2026-12-01 user request: send Rocket.Chat messages to an agent).
// The personal access token is only held here and in settings.js. The renderer never sees it.
'use strict'

const { setTimeout: delay } = require('node:timers/promises')

const MAX_PAGE = 100
const MAX_RETRY_429 = 3
const MAX_WAIT_MS = 30_000
const HISTORY_ENDPOINTS = { c: 'channels.history', p: 'groups.history', d: 'im.history' }
const ID_PATTERN = /^[A-Za-z0-9]{1,64}$/

class RocketChatError extends Error {
  constructor(message, { status, code } = {}) {
    super(message)
    this.name = 'RocketChatError'
    this.status = status
    this.code = code
  }
}

// https only: the token travels in headers. Plain http is accepted for a server on this PC (tests).
function normalizeBaseUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null
  let url
  try { url = new URL(value.trim()) } catch { return null }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return null
  if (url.username || url.password || url.search || url.hash) return null
  return url.origin + url.pathname.replace(/\/+$/, '')
}

function isRocketChatId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value)
}

function rocketChatTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return null
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

const label = value => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 200) : ''
const countOf = value => Math.max(0, Math.min(1_000_000, Math.trunc(Number(value)) || 0))

// X-RateLimit-Reset is the epoch ms when the window opens again
function rateLimitWait(response, nowMs) {
  const reset = Number(response.headers.get('x-ratelimit-reset'))
  const retryAfter = Number(response.headers.get('retry-after'))
  let wait = 5000
  if (Number.isFinite(reset) && reset > 0) wait = reset - nowMs
  else if (Number.isFinite(retryAfter) && retryAfter > 0) wait = retryAfter * 1000
  return Math.min(Math.max(wait, 1000), MAX_WAIT_MS) + 200
}

// Only the fields the panel needs. `link` stays in main (attachment download, phase 2) and is not sent to the renderer.
function normalizeMessage(raw) {
  const attachments = Array.isArray(raw.attachments)
    ? raw.attachments.filter(item => item && typeof item === 'object').slice(0, 20).map(item => ({
      title: label(item.title || item.description || item.text),
      kind: item.image_url || item.image_type ? 'image' : 'file',
      link: String(item.title_link || item.image_url || '')
    }))
    : []
  return {
    id: String(raw._id),
    ts: rocketChatTime(raw.ts),
    user: label(raw.u?.username),
    name: label(raw.u?.name),
    text: typeof raw.msg === 'string' ? raw.msg.slice(0, 65_536) : '',
    system: typeof raw.t === 'string' ? raw.t : null,
    threadId: typeof raw.tmid === 'string' ? raw.tmid : null,
    attachments
  }
}

function createRocketChatClient({
  baseUrl, userId, token,
  fetchImpl = globalThis.fetch,
  sleep = (ms, signal) => delay(ms, undefined, { signal }),
  now = Date.now,
  timeoutMs = 15_000,
  signal
}) {
  const base = normalizeBaseUrl(baseUrl)
  if (!base) throw new RocketChatError('서버 주소는 https:// 로 시작해야 합니다.', { code: 'bad-url' })
  if (!isRocketChatId(userId) || typeof token !== 'string' || !token) {
    throw new RocketChatError('유저 ID와 토큰이 필요합니다.', { code: 'no-credentials' })
  }

  async function get(endpoint, params = {}) {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) query.set(key, String(value))
    }
    const url = `${base}/api/v1/${endpoint}${query.size ? `?${query}` : ''}`
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted()
      let response
      try {
        const timeout = AbortSignal.timeout(timeoutMs)
        response = await fetchImpl(url, {
          headers: { 'X-User-Id': userId, 'X-Auth-Token': token, Accept: 'application/json' },
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          credentials: 'omit',
          cache: 'no-store',
          // A redirect would carry the token headers to another origin
          redirect: 'error'
        })
      } catch {
        throw new RocketChatError('로켓챗 서버에 연결하지 못했습니다.', { code: 'network' })
      }
      if (response.status === 429 && attempt < MAX_RETRY_429) {
        await sleep(rateLimitWait(response, now()), signal)
        continue
      }
      if (response.status === 401) throw new RocketChatError('토큰이 올바르지 않거나 만료되었습니다.', { status: 401, code: 'unauthorized' })
      if (!response.ok) throw new RocketChatError(`로켓챗 요청이 실패했습니다 (${response.status}).`, { status: response.status, code: 'http' })
      let body
      try {
        body = await response.json()
      } catch {
        throw new RocketChatError('로켓챗 응답을 읽지 못했습니다.', { code: 'bad-response' })
      }
      if (!body || typeof body !== 'object' || Array.isArray(body) || body.success === false) {
        throw new RocketChatError('로켓챗 응답을 확인하지 못했습니다.', { code: 'bad-response' })
      }
      return body
    }
  }

  return {
    // Checks the credentials and tells whose account this is
    async me() {
      const body = await get('me')
      if (body._id !== userId || !label(body.username)) throw new RocketChatError('로켓챗 계정을 확인하지 못했습니다.', { code: 'bad-response' })
      return { id: body._id, username: label(body.username), name: label(body.name) }
    },

    // The rooms I am in, unread first. unread/alert come from my subscription, so reading history does not change them.
    async listRooms() {
      const body = await get('subscriptions.get')
      const rooms = (Array.isArray(body.update) ? body.update : [])
        .filter(item => item && Object.hasOwn(HISTORY_ENDPOINTS, item.t) && isRocketChatId(item.rid) && item.open !== false)
        .map(item => ({
          id: item.rid,
          type: item.t,
          name: label(item.name),
          displayName: label(item.fname || item.name),
          unread: countOf(item.unread),
          mentions: countOf(item.userMentions) + countOf(item.groupMentions),
          alert: item.alert === true,
          updatedAt: rocketChatTime(item._updatedAt) ?? ''
        }))
      const hot = room => (room.unread > 0 || room.mentions > 0 || room.alert ? 1 : 0)
      return rooms.sort((a, b) => hot(b) - hot(a) || b.updatedAt.localeCompare(a.updatedAt) || a.displayName.localeCompare(b.displayName))
    },

    // One page of a room's history, oldest first. Page back with latest = the previous page's oldest ts (exclusive).
    // The server may cap count lower than asked, so "more" is only known by getting an empty page.
    async history(room, { count = 50, latest, oldest, inclusive = false } = {}) {
      const endpoint = Object.hasOwn(HISTORY_ENDPOINTS, room?.type) ? HISTORY_ENDPOINTS[room.type] : null
      if (!endpoint || !isRocketChatId(room.id)) throw new RocketChatError('지원하지 않는 방입니다.', { code: 'bad-room' })
      const limit = Math.min(Math.max(Math.trunc(count) || 50, 1), MAX_PAGE)
      const body = await get(endpoint, {
        roomId: room.id,
        count: limit,
        latest,
        oldest,
        inclusive: inclusive ? 'true' : undefined
      })
      const messages = (Array.isArray(body.messages) ? body.messages : [])
        .slice(0, limit)
        .filter(item => item && isRocketChatId(item._id) && rocketChatTime(item.ts))
        .map(normalizeMessage)
        .sort((a, b) => a.ts.localeCompare(b.ts))
      return { messages, oldestTs: messages[0]?.ts ?? null }
    }
  }
}

module.exports = { createRocketChatClient, normalizeBaseUrl, isRocketChatId, rocketChatTime, RocketChatError }
