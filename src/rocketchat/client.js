// Rocket.Chat REST client for the main process (2026-12-01 user request: send Rocket.Chat messages to an agent).
// The main process keeps the access token for settings, REST, and the room stream.
'use strict'

const { setTimeout: delay } = require('node:timers/promises')
const { uploadUrl, readUpload, saveUpload, imagePreviewType, MAX_FILE_BYTES } = require('./attachments.js')

const MAX_PAGE = 100
const SYNC_OVERLAP_MS = 2000
const MAX_RETRY_429 = 3
const MAX_WAIT_MS = 30_000
const UPLOAD_TIMEOUT_MS = 120_000
const MAX_TEXT = 65_536
const MAX_AVATAR_BYTES = 512 * 1024
const HISTORY_ENDPOINTS = { c: 'channels.history', p: 'groups.history', d: 'im.history' }
const MEMBER_ENDPOINTS = { c: 'channels.members', p: 'groups.members', d: 'im.members' }
const ID_PATTERN = /^[A-Za-z0-9]{1,64}$/
const REACTION_PATTERN = /^:[A-Za-z0-9_+.-]{1,64}:$/
const MENTION_QUERY = /^[\p{L}\p{N}\p{M}_.-]{0,64}$/u

class RocketChatError extends Error {
  constructor(message, { status, code, retryIn } = {}) {
    super(message)
    this.name = 'RocketChatError'
    this.status = status
    this.code = code
    this.retryIn = retryIn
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

function isRocketChatReaction(value) {
  return typeof value === 'string' && REACTION_PATTERN.test(value)
}

const isMentionQuery = value => typeof value === 'string' && MENTION_QUERY.test(value)

function rocketChatTime(value) {
  let time
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)) time = Date.parse(value)
  else if (Number.isSafeInteger(value?.$date)) time = value.$date
  const date = new Date(time)
  const year = date.getUTCFullYear()
  return year >= 0 && year <= 9999 ? date.toISOString() : null
}

const roomSyncCursor = time => new Date(time - SYNC_OVERLAP_MS).toISOString()

const label = value => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 200) : ''
const countOf = value => Math.max(0, Math.min(1_000_000, Math.trunc(Number(value)) || 0))

function normalizeRoom(item, previous) {
  const type = item?.t ?? previous?.type
  if (!Object.hasOwn(HISTORY_ENDPOINTS, type) || !isRocketChatId(item?.rid)) return null
  const name = typeof item.name === 'string' ? label(item.name) : previous?.name ?? ''
  const lastSeen = rocketChatTime(item.ls) ?? previous?.lastSeen ?? ''
  const unread = item.unread === undefined ? previous?.unread ?? 0 : countOf(item.unread)
  const mentions = item.userMentions === undefined && item.groupMentions === undefined ? previous?.mentions ?? 0
    : countOf(item.userMentions) + countOf(item.groupMentions)
  const nowRead = lastSeen > (previous?.lastSeen ?? '') && unread === 0 && mentions === 0
  return {
    id: item.rid, type, name,
    subscriptionId: isRocketChatId(item._id) ? item._id : previous?.subscriptionId,
    parentId: item.prid === undefined ? previous?.parentId ?? null : isRocketChatId(item.prid) ? item.prid : null,
    encrypted: typeof item.encrypted === 'boolean' ? item.encrypted : previous?.encrypted ?? false,
    archived: typeof item.archived === 'boolean' ? item.archived : previous?.archived ?? false,
    displayName: typeof item.fname === 'string' ? label(item.fname) || name : previous?.displayName || name,
    lastSeen, unread, mentions,
    hasUnreadThreads: Array.isArray(item.tunread) ? item.tunread.length > 0 : previous?.hasUnreadThreads ?? false,
    alert: typeof item.alert === 'boolean' ? item.alert : !nowRead && (previous?.alert ?? false),
    updatedAt: rocketChatTime(item._updatedAt) ?? previous?.updatedAt ?? ''
  }
}

const hot = room => (room.unread > 0 || room.mentions > 0 || room.alert ? 1 : 0)
const sortRooms = rooms => rooms.sort((a, b) => hot(b) - hot(a) || b.updatedAt.localeCompare(a.updatedAt) ||
  a.displayName.localeCompare(b.displayName))

function validateMessageText(text, { allowEmpty = false } = {}) {
  if (typeof text !== 'string' || (!allowEmpty && !text.trim())) return '보낼 메시지를 입력해 주세요.'
  if (text.length > MAX_TEXT) return '메시지가 너무 깁니다.'
  return null
}

function sendRejection(status, errorType) {
  if (status === 429) return '메시지 전송이 제한되었습니다. 잠시 후 다시 시도해 주세요.'
  if (errorType === 'error-message-size-exceeded') return '로켓챗 서버가 허용하는 메시지 길이를 초과했습니다.'
  if (status === 403 || ['error-not-allowed', 'error-room-archived', 'error-user-muted'].includes(errorType)) {
    return '이 방에 메시지를 보낼 권한이 없습니다.'
  }
  return null
}

function attachmentRejection(status, errorType) {
  if (status === 413 || ['error-file-too-large', 'error-file-too-big'].includes(errorType)) {
    return '로켓챗 서버의 첨부 용량 한도를 초과했습니다.'
  }
  if (status === 415 || errorType === 'error-invalid-file-type') return '로켓챗 서버에서 허용하지 않는 파일 형식입니다.'
  return sendRejection(status, errorType)
}

function messageChangeRejection(action, status, errorType) {
  if (status === 429) return '메시지 요청이 제한되었습니다. 잠시 후 다시 시도해 주세요.'
  if (errorType === 'error-message-editing-blocked') return '서버에서 정한 메시지 수정 시간이 지났습니다.'
  if (errorType === 'error-message-size-exceeded') return '로켓챗 서버가 허용하는 메시지 길이를 초과했습니다.'
  if (status === 403 || ['error-action-not-allowed', 'error-not-allowed', 'error-room-archived', 'error-user-muted'].includes(errorType)) {
    return `서버의 메시지 ${action} 설정 또는 권한을 확인해 주세요.`
  }
  if (errorType === 'error-app-prevented-deleting') return '로켓챗 앱이 메시지 삭제를 차단했습니다.'
  return null
}

const fileIdOf = message => message?.file?._id ?? message?.files?.[0]?._id
const ambiguousWrite = error => error.code === 'network' || error.code === 'bad-response' || error.status >= 500

// X-RateLimit-Reset is the epoch ms when the window opens again
function rateLimitWait(response, nowMs, ceiling = MAX_WAIT_MS) {
  const reset = Number(response.headers.get('x-ratelimit-reset'))
  const retryAfter = Number(response.headers.get('retry-after'))
  let wait = 5000
  if (Number.isFinite(reset) && reset > 0) wait = reset - nowMs
  else if (Number.isFinite(retryAfter) && retryAfter > 0) wait = retryAfter * 1000
  return Math.min(Math.max(wait, 1000), ceiling) + 200
}

function missingSendMethod(error) {
  const code = error?.error
  const reason = error?.reason || error?.message
  return code === 'method-not-found' || code === 'error-method-not-found' ||
    ((code === 404 || code === '404') && typeof reason === 'string' && /\bmethod\b.*\b(?:not found|does not exist)\b/i.test(reason))
}

function socketSendError(error) {
  const code = error?.error
  const status = code === 'too-many-requests' || code === 'error-too-many-requests' ? 429
    : typeof code === 'number' || typeof code === 'string' ? Number(code) : undefined
  const rejected = sendRejection(status, code)
  if (rejected || (status >= 400 && status < 500)) {
    const wait = error?.details?.timeToReset
    return new RocketChatError(rejected ?? '로켓챗에서 메시지 전송을 거부했습니다.', {
      status, code: 'send-rejected',
      ...(status === 429 && { retryIn: wait > 0 && Number.isFinite(wait) ? Math.min(wait + 200, 300_000) : 3000 })
    })
  }
  return new RocketChatError('메시지 전송 응답을 확인하지 못했습니다.', { code: 'bad-response' })
}

function normalizeMentions(raw) {
  if (!Array.isArray(raw)) return []
  const mentions = new Map()
  for (const member of raw.slice(0, 100)) {
    const username = member?.username
    if (!username || !isMentionQuery(username)) continue
    const key = username.toLowerCase()
    if (mentions.get(key)?.name) continue
    const name = key === 'all' || key === 'here' ? '' : label(member.name).trim()
    mentions.set(key, { username, name })
  }
  return [...mentions.values()]
}

// Attachment links stay in main. The renderer sees only a display name and kind.
function normalizeMessage(raw, username, userId) {
  const sender = raw.u
  const updatedAt = rocketChatTime(raw._updatedAt)
  const mentions = normalizeMentions(raw.mentions)
  const items = Array.isArray(raw.attachments) ? raw.attachments.slice(0, 20).filter(item => item && typeof item === 'object') : []
  const quotes = []
  let body = typeof raw.msg === 'string' ? raw.msg.slice(0, MAX_TEXT) : ''
  const text = body
  const attachments = items.flatMap(item => {
    if (typeof item.message_link === 'string' && typeof item.text === 'string') {
      const prefix = `[ ](${item.message_link})`
      if (body.startsWith(prefix + '\n')) body = body.slice(prefix.length + 1)
      quotes.push({ name: label(item.author_name), text: item.text.slice(0, MAX_TEXT) })
      return []
    }
    const link = [item.title_link, item.image_url, item.video_url, item.audio_url].find(value => typeof value === 'string' && value) ?? ''
    return [{
      title: label(item.title || item.description || item.text),
      kind: item.image_url || item.image_type ? 'image' : 'file',
      link,
      ...(typeof item.image_url === 'string' && item.image_url && item.image_url !== link && { previewLink: item.image_url }),
      ...(Number.isSafeInteger(item.size) && item.size >= 0 && { size: item.size })
    }]
  })
  return {
    id: String(raw._id),
    ts: rocketChatTime(raw.ts),
    ...(updatedAt && { updatedAt }),
    user: label(sender?.username),
    name: label(sender?.name),
    mine: sender?._id ? sender._id === userId : Boolean(username && sender?.username === username),
    text,
    system: typeof raw.t === 'string' ? raw.t : null,
    threadId: typeof raw.tmid === 'string' && raw.tmid ? raw.tmid : null,
    ...(raw.tcount !== undefined && { replyCount: countOf(raw.tcount) }),
    ...(quotes.length && { quotes, body }),
    attachments,
    ...(mentions.length && { mentions }),
    reactions: Object.entries(raw.reactions ?? {}).flatMap(([emoji, reaction]) => {
      if (!isRocketChatReaction(emoji) || !Array.isArray(reaction?.usernames) || !reaction.usernames.length) return []
      return [{ emoji, count: reaction.usernames.length, mine: reaction.usernames.includes(username) }]
    })
  }
}

function createRocketChatClient({
  baseUrl, userId, token, username,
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

  async function openAttachment(link, requestTimeout = timeoutMs) {
    const url = uploadUrl(base, link)
    if (!url) throw new RocketChatError('로켓챗의 원본 첨부파일 주소를 확인하지 못했습니다.')
    signal?.throwIfAborted()
    const timeout = AbortSignal.timeout(requestTimeout)
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
    const response = await fetchImpl(url.href, {
      headers: { 'X-User-Id': userId, 'X-Auth-Token': token, Accept: '*/*' },
      signal: requestSignal, credentials: 'omit', cache: 'no-store', redirect: 'error'
    })
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      const reason = response.status === 401 || response.status === 403
        ? '첨부파일에 접근할 권한이 없습니다.' : '첨부파일을 내려받지 못했습니다.'
      throw new RocketChatError(reason, { status: response.status })
    }
    return { response, requestSignal }
  }

  async function request(endpoint, { params = {}, post, rejectWrite = sendRejection, trackTime = false,
    requestTimeout = timeoutMs, retryRateLimit = true } = {}) {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) query.set(key, String(value))
    }
    const url = `${base}/api/v1/${endpoint}${query.size ? `?${query}` : ''}`
    const writing = post !== undefined
    const multipart = post instanceof FormData
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted()
      const startedAt = trackTime ? now() : 0
      let response
      try {
        const timeout = AbortSignal.timeout(requestTimeout)
        response = await fetchImpl(url, {
          headers: { 'X-User-Id': userId, 'X-Auth-Token': token, Accept: 'application/json',
            ...(writing && !multipart && { 'Content-Type': 'application/json' }) },
          ...(writing && { method: 'POST', body: multipart ? post : JSON.stringify(post) }),
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          credentials: 'omit',
          cache: 'no-store',
          // A redirect would carry the token headers to another origin
          redirect: 'error'
        })
      } catch {
        throw new RocketChatError('로켓챗 서버에 연결하지 못했습니다.', { code: 'network' })
      }
      if (!writing && retryRateLimit && response.status === 429 && attempt < MAX_RETRY_429) {
        await sleep(rateLimitWait(response, now()), signal)
        continue
      }
      if (response.status === 401) throw new RocketChatError('토큰이 올바르지 않거나 만료되었습니다.', { status: 401, code: 'unauthorized' })
      const body = response.ok || writing ? await response.json().catch(() => null) : null
      const rejection = writing && rejectWrite(response.status, body?.errorType)
      if (rejection) throw new RocketChatError(rejection, {
        status: response.status, code: 'send-rejected',
        ...(response.status === 429 && { retryIn: rateLimitWait(response, now(), 300_000) })
      })
      if (!response.ok) throw new RocketChatError(`로켓챗 요청이 실패했습니다 (${response.status}).`, { status: response.status, code: 'http' })
      if (!body || typeof body !== 'object' || Array.isArray(body) || body.success === false) {
        throw new RocketChatError('로켓챗 응답을 확인하지 못했습니다.', { code: 'bad-response' })
      }
      if (!trackTime) return body
      // Use the server clock and overlap requests so changes during a read can be picked up on the next one.
      const responseTime = Date.parse(response.headers.get('date') ?? '')
      const clock = Number.isFinite(responseTime) ? responseTime - Math.max(0, now() - startedAt) : startedAt
      return { body, syncSince: roomSyncCursor(clock) }
    }
  }
  const get = (endpoint, params) => request(endpoint, { params })

  function checkedMessage(response, roomId, id) {
    const raw = response.message
    if (raw?._id !== id || raw.rid !== roomId || !rocketChatTime(raw.ts) || typeof raw.msg !== 'string') {
      throw new RocketChatError('대화의 메시지를 확인하지 못했습니다.', { code: 'bad-response' })
    }
    return raw
  }

  async function getMessage(roomId, id) {
    if (!isRocketChatId(roomId) || !isRocketChatId(id)) throw new RocketChatError('대화의 메시지를 확인해 주세요.')
    return checkedMessage(await get('chat.getMessage', { msgId: id }), roomId, id)
  }

  function confirmedMessage(raw, threadId) {
    if (raw.u?._id !== userId || (raw.tmid || null) !== threadId) {
      throw new RocketChatError('보낸 메시지의 응답을 확인하지 못했습니다.', { code: 'bad-response' })
    }
    return normalizeMessage(raw, username, userId)
  }

  function checkedAttachment(response, room, threadId, fileId) {
    const raw = response.message
    const attached = fileIdOf(raw)
    if (!isRocketChatId(raw?._id) || !isRocketChatId(attached) || (fileId && attached !== fileId)) {
      throw new RocketChatError('보낸 첨부파일을 확인하지 못했습니다.', { code: 'bad-response' })
    }
    return confirmedMessage(checkedMessage(response, room.id, raw._id), threadId)
  }

  async function recoverAttachment(room, threadId, fileId) {
    if (fileId) {
      try {
        const history = await get(HISTORY_ENDPOINTS[room.type], { roomId: room.id, count: 50, showThreadMessages: true })
        const found = Array.isArray(history.messages) && history.messages.find(message =>
          message.rid === room.id && fileIdOf(message) === fileId && message.u?._id === userId && (message.tmid || null) === threadId)
        if (found) return checkedAttachment({ message: found }, room, threadId, fileId)
      } catch (error) {
        if (signal?.aborted || error.status === 401) throw error
      }
    }
    throw new RocketChatError('전송 여부를 확인하지 못했습니다. 대화 기록에서 파일을 확인해 주세요.')
  }

  async function publishAttachment(endpoint, post, room, threadId, delivery, requestTimeout) {
    try {
      const result = await request(endpoint, { post, requestTimeout, rejectWrite: attachmentRejection })
      return checkedAttachment(result, room, threadId, delivery.fileId)
    } catch (error) {
      if (signal?.aborted || !ambiguousWrite(error)) throw error
      delivery.uncertain = true
      return recoverAttachment(room, threadId, delivery.fileId)
    }
  }

  return {
    async sendAttachment(room, file, text, threadId, delivery) {
      if (delivery.uncertain) return recoverAttachment(room, threadId, delivery.fileId)
      const roomId = room.id
      if (!delivery.fileId) {
        const form = new FormData()
        form.append('file', new Blob([file.data], { type: file.type }), file.name)
        try {
          const result = await request('rooms.media/' + roomId, { post: form, requestTimeout: UPLOAD_TIMEOUT_MS, rejectWrite: attachmentRejection })
          if (!isRocketChatId(result.file?._id)) {
            throw new RocketChatError('업로드한 첨부파일을 확인하지 못했습니다.', { code: 'bad-response' })
          }
          delivery.fileId = result.file._id
        } catch (error) {
          // Older servers use the single-step endpoint. Try it only if the upload route is absent.
          if (error.status !== 404) throw error
          if (text.trim()) form.append('msg', text)
          if (threadId) form.append('tmid', threadId)
          return publishAttachment('rooms.upload/' + roomId, form, room, threadId, delivery, UPLOAD_TIMEOUT_MS)
        }
      }
      const post = { msg: text, ...(threadId && { tmid: threadId }) }
      return publishAttachment('rooms.mediaConfirm/' + roomId + '/' + delivery.fileId, post, room, threadId, delivery)
    },

    async downloadAttachment(link, limit = MAX_FILE_BYTES) {
      try {
        const { response } = await openAttachment(link)
        return await readUpload(response, limit)
      } catch (error) {
        if (error instanceof RocketChatError) throw error
        throw new RocketChatError(error?.message === 'too-large' ? '첨부파일이 전송 크기 한도를 넘었습니다.' : '첨부파일을 내려받지 못했습니다.',
          { code: error?.message === 'too-large' ? 'too-large' : undefined })
      }
    },

    async saveAttachment(link, destination, canSave) {
      const { response, requestSignal } = await openAttachment(link, UPLOAD_TIMEOUT_MS)
      await saveUpload(response, destination, requestSignal, canSave)
    },

    async downloadAvatar({ user, roomId }) {
      const validUser = typeof user === 'string' && /^[\p{L}\p{N}_.@:+-]{1,200}$/u.test(user) && user !== '.' && user !== '..'
      const target = roomId ? (isRocketChatId(roomId) && `room/${roomId}`) : (validUser && encodeURIComponent(user))
      if (!target) return null
      signal?.throwIfAborted()
      const timeout = AbortSignal.timeout(Math.min(timeoutMs, 5000))
      const response = await fetchImpl(`${base}/avatar/${target}?size=64`, {
        headers: { 'X-User-Id': userId, 'X-Auth-Token': token, Accept: 'image/png,image/jpeg,image/webp,image/gif,image/avif' },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        credentials: 'omit', cache: 'no-store', redirect: 'error'
      })
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        return null
      }
      const data = await readUpload(response, MAX_AVATAR_BYTES)
      const type = imagePreviewType(data)
      return type ? { type, data: Uint8Array.from(data).buffer } : null
    },

    // Checks the credentials and tells whose account this is
    async me() {
      const body = await get('me')
      if (body._id !== userId || !label(body.username)) throw new RocketChatError('로켓챗 계정을 확인하지 못했습니다.', { code: 'bad-response' })
      return { id: body._id, username: label(body.username), name: label(body.name) }
    },

    // The rooms I am in, unread first. unread/alert come from my subscription, so reading history does not change them.
    async listRooms() {
      const body = await get('subscriptions.get')
      return sortRooms((Array.isArray(body.update) ? body.update : []).map(item => normalizeRoom(item)).filter(Boolean))
    },

    async findMentionMembers(room, filter) {
      if (!isRocketChatId(room.id) || !Object.hasOwn(MEMBER_ENDPOINTS, room.type) || !isMentionQuery(filter)) {
        throw new RocketChatError('멘션 검색어를 확인해 주세요.')
      }
      const result = await request(MEMBER_ENDPOINTS[room.type], {
        params: { roomId: room.id, count: 25, ...(filter && room.type !== 'd' && { filter }) },
        retryRateLimit: false, requestTimeout: 6000
      })
      if (!Array.isArray(result.members)) throw new RocketChatError('대화 참여자 목록을 확인하지 못했습니다.')
      const query = filter.toLowerCase()
      const matches = new Map()
      for (const member of result.members.slice(0, 25)) {
        const user = member?.username
        if (!user || !isMentionQuery(user) || user === username || member._id === userId || ['all', 'here'].includes(user.toLowerCase())) continue
        const name = label(member.name)
        if (user.toLowerCase().includes(query) || name.toLowerCase().includes(query)) matches.set(user, { username: user, name })
      }
      return [...matches.values()].sort((a, b) => Number(b.username.toLowerCase().startsWith(query)) - Number(a.username.toLowerCase().startsWith(query))).slice(0, 8)
    },

    async openDirectRoom(peer) {
      if (typeof peer !== 'string' || !/^[^\s,\x00-\x1f\x7f]{1,200}$/.test(peer) || peer === username) {
        throw new RocketChatError('이 대화의 상대를 다시 선택해 주세요.')
      }
      const { room } = await request('im.create', {
        post: { username: peer },
        rejectWrite(status, code) {
          if (status === 429) return '잠시 후 1:1 채팅을 다시 열어 주세요.'
          if (status === 403 || code === 'error-not-allowed') return '로켓챗에서 1:1 채팅을 시작할 권한이 없습니다.'
          if (code === 'error-invalid-user') return '로켓챗에서 상대 계정을 찾지 못했습니다.'
          return null
        }
      })
      const id = room?.rid ?? room?._id
      if (room?.t !== 'd' || !isRocketChatId(id) || (room._id !== undefined && room._id !== id) ||
          !Array.isArray(room.usernames) || room.usernames.length !== 2 ||
          !room.usernames.includes(peer) || !room.usernames.includes(username)) {
        throw new RocketChatError('서버에서 상대와의 1:1 채팅을 확인하지 못했습니다.', { code: 'bad-response' })
      }
      return id
    },

    async markRoomRead(roomId) {
      if (!isRocketChatId(roomId)) throw new RocketChatError('열린 대화를 다시 확인해 주세요.')
      // The ezShell transcript includes thread replies in chronological order.
      await request('subscriptions.read', { post: { rid: roomId, readThreads: true }, rejectWrite: () => null })
    },

    async threadRoot(roomId, id) {
      const raw = await getMessage(roomId, id)
      if (raw.t || raw.tmid || raw._hidden) throw new RocketChatError('스레드의 원본 메시지를 확인하지 못했습니다.')
      return normalizeMessage(raw, username, userId)
    },

    async threadMessages(roomId, rootId, offset) {
      if (!isRocketChatId(roomId) || !isRocketChatId(rootId) || !Number.isSafeInteger(offset) || offset < 0) {
        throw new RocketChatError('스레드를 다시 열어 주세요.')
      }
      const count = 50
      const result = await request('chat.getThreadMessages', {
        params: { tmid: rootId, offset, count, sort: JSON.stringify({ ts: -1, _id: -1 }) }, retryRateLimit: false
      })
      if (!Array.isArray(result.messages) || (result.offset !== undefined && result.offset !== offset)) {
        throw new RocketChatError('스레드 답글을 확인하지 못했습니다.')
      }
      const page = result.messages.slice(0, count)
      const messages = page.filter(raw => raw?.rid === roomId && raw.tmid === rootId && isRocketChatId(raw._id) &&
        rocketChatTime(raw.ts) && !raw.t && !raw._hidden).map(raw => normalizeMessage(raw, username, userId))
      const next = offset + page.length
      const total = Number.isSafeInteger(result.total) && result.total >= 0 ? result.total : null
      return { messages, nextOffset: page.length && (total === null || next < total) ? next : null }
    },

    async findReply(roomId, id) {
      try {
        const result = await request('chat.getMessage', { params: { msgId: id }, retryRateLimit: false })
        const raw = checkedMessage(result, roomId, id)
        return raw.t || raw._hidden ? null : normalizeMessage(raw, username, userId)
      } catch {
        return null
      }
    },

    async search(roomId, query, offset) {
      const count = 50
      const result = await request('chat.search', { params: { roomId, searchText: query, count, offset }, retryRateLimit: false })
      if (!Array.isArray(result.messages)) throw new RocketChatError('로켓챗 검색 결과를 확인하지 못했습니다.')
      const page = result.messages.slice(0, count)
      return {
        nextOffset: page.length ? offset + page.length : null,
        messages: page.filter(raw => raw?.rid === roomId && isRocketChatId(raw._id) && rocketChatTime(raw.ts) && !raw.t && !raw._hidden)
          .map(raw => normalizeMessage(raw, username, userId))
      }
    },

    async sendMessage(roomId, id, text, threadId = null, { sendOverSocket, onUnsupported } = {}) {
      if (!isRocketChatId(roomId) || !isRocketChatId(id) || (threadId !== null && !isRocketChatId(threadId))) {
        throw new RocketChatError('메시지를 보낼 방과 스레드를 확인해 주세요.')
      }
      const invalid = validateMessageText(text)
      if (invalid) throw new RocketChatError(invalid)
      try {
        const message = { _id: id, rid: roomId, msg: text, ...(threadId && { tmid: threadId }) }
        const pending = sendOverSocket?.(message)
        if (pending) {
          const result = await pending
          if (!result.error) return confirmedMessage(checkedMessage({ message: result.result }, roomId, id), threadId)
          if (!missingSendMethod(result.error)) throw socketSendError(result.error)
          onUnsupported?.()
        }
        signal?.throwIfAborted()
        const result = await request('chat.sendMessage', { post: { message, previewUrls: [] } })
        return confirmedMessage(checkedMessage(result, roomId, id), threadId)
      } catch (error) {
        if (signal?.aborted || error.code === 'send-rejected' || error.status === 401 || error.status === 404) throw error
        // The server may commit before the response is lost, or reject an ID already committed on a previous attempt.
        try {
          return confirmedMessage(await getMessage(roomId, id), threadId)
        } catch (lookupError) {
          if (lookupError.status === 401) throw lookupError
        }
        if (error.code === 'network' || error.code === 'bad-response' || error.status >= 500) {
          throw new RocketChatError('전송 결과를 확인하지 못했습니다. 같은 내용을 다시 보내면 기존 전송도 확인합니다.')
        }
        throw error
      }
    },

    async editMessage(roomId, id, text) {
      const response = await request('chat.update', {
        post: { roomId, msgId: id, text, previewUrls: [] },
        rejectWrite: (status, type) => messageChangeRejection('수정', status, type)
      })
      const message = normalizeMessage(checkedMessage(response, roomId, id), username, userId)
      if (!message.mine || message.system) throw new RocketChatError('수정된 메시지를 확인하지 못했습니다.')
      return message
    },

    async deleteMessage(roomId, id) {
      const response = await request('chat.delete', {
        post: { roomId, msgId: id },
        rejectWrite: (status, type) => messageChangeRejection('삭제', status, type)
      })
      if (response.success !== true || (response._id !== undefined && response._id !== id)) {
        throw new RocketChatError('메시지 삭제 결과를 확인하지 못했습니다.')
      }
    },

    async react(roomId, id, emoji, shouldReact) {
      if (!isRocketChatId(id) || !isRocketChatReaction(emoji) || typeof shouldReact !== 'boolean') {
        throw new RocketChatError('리액션을 다시 선택해 주세요.')
      }
      await request('chat.react', {
        post: { messageId: id, emoji, shouldReact },
        rejectWrite: (status, errorType) => {
          if (status === 429) return '리액션이 제한되었습니다. 잠시 후 다시 시도해 주세요.'
          if (status === 403 || errorType === 'error-not-allowed') return '이 메시지에 리액션을 달 권한이 없습니다.'
          return null
        }
      })
      return normalizeMessage(await getMessage(roomId, id), username, userId)
    },

    async syncMessages(roomId, lastUpdate) {
      if (!isRocketChatId(roomId) || !rocketChatTime(lastUpdate)) throw new RocketChatError('열린 대화를 다시 확인해 주세요.')
      const { body, syncSince } = await request('chat.syncMessages', { params: { roomId, lastUpdate }, trackTime: true })
      const { updated, deleted } = body.result ?? {}
      if (!Array.isArray(updated) || !Array.isArray(deleted)) {
        throw new RocketChatError('대화 변경 내용을 확인하지 못했습니다.', { code: 'bad-response' })
      }
      return {
        syncSince,
        updated: updated.filter(item => item?.rid === roomId && isRocketChatId(item._id) && rocketChatTime(item.ts))
          .map(item => normalizeMessage(item, username, userId)),
        deleted: deleted.filter(item => isRocketChatId(item?._id) && (item.rid === undefined || item.rid === roomId)).map(item => item._id)
      }
    },

    // Read a page oldest first. An inclusive boundary and offset keep messages with the same timestamp together.
    // The server may cap count lower than asked, so "more" is only known by getting an empty page.
    async history(room, { count = 50, latest, oldest, inclusive = false, offset = 0, retryRateLimit = true } = {}) {
      const endpoint = Object.hasOwn(HISTORY_ENDPOINTS, room?.type) ? HISTORY_ENDPOINTS[room.type] : null
      if (!endpoint || !isRocketChatId(room.id)) throw new RocketChatError('지원하지 않는 방입니다.', { code: 'bad-room' })
      const limit = Math.min(Math.max(Math.trunc(count) || 50, 1), MAX_PAGE)
      const { body, syncSince } = await request(endpoint, {
        trackTime: true, retryRateLimit,
        params: { roomId: room.id, count: limit, latest, oldest, inclusive: inclusive ? 'true' : undefined,
          offset: offset || undefined, showThreadMessages: 'true' }
      })
      if (!Array.isArray(body.messages)) throw new RocketChatError('대화 기록 응답을 확인하지 못했습니다.', { code: 'bad-response' })
      const page = body.messages.slice(0, limit)
      const times = page.map(item => rocketChatTime(item?.ts)).filter(Boolean).sort()
      if (page.length && !times.length) throw new RocketChatError('대화 기록의 시각을 읽지 못했습니다.', { code: 'bad-response' })
      const oldestTs = times[0] ?? null
      const boundaryCount = times.filter(timestamp => timestamp === oldestTs).length
      const messages = page
        .filter(item => isRocketChatId(item?._id) && rocketChatTime(item.ts) && (item.rid === undefined || item.rid === room.id))
        .map(item => normalizeMessage(item, username, userId))
        .sort((a, b) => a.ts.localeCompare(b.ts))
      return { messages, oldestTs, boundaryCount, syncSince }
    }
  }
}

module.exports = { createRocketChatClient, normalizeBaseUrl, normalizeMessage, normalizeRoom, sortRooms, isRocketChatId, isRocketChatReaction, isMentionQuery,
  rocketChatTime, roomSyncCursor, validateMessageText, RocketChatError }
