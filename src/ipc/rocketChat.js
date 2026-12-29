const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const { createRocketChatClient, normalizeMessage, normalizeRoom, sortRooms, isRocketChatId, isRocketChatReaction,
  validateMessageText, rocketChatTime, roomSyncCursor, RocketChatError, isMentionQuery } = require('../rocketchat/client.js')
const { openRocketChatAccountStream, openRocketChatRoomStream } = require('../rocketchat/realtime.js')
const { createRocketChatSettings } = require('../rocketchat/settings.js')
const { DEFAULT_PREFACE, formatForAgent } = require('../rocketchat/format.js')
const { uploadUrl, imagePreviewType, downloadFileName, documentPreviewKind, textPreview,
  MAX_FILES, MAX_FILE_BYTES, MAX_TOTAL_BYTES } = require('../rocketchat/attachments.js')
const { isLocalFilePath } = require('../localKeyPath.js')
const { officeFormatOf, MAX_OFFICE_BYTES } = require('../documentPreview/format')
const { OfficePreviewError, readOfficePreview } = require('../documentPreview')

const MAX_SELECTION = 200
const VIEW_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const POLL_MS = 60_000
const MAX_BACKOFF_MS = 600_000
const ROOM_SYNC_MS = 7000
const RECONNECT_MS = 2000
const TYPING_TIMEOUT_MS = 5000
const TYPING_PULSE_MS = 3000
const REAL_NAME_TTL_MS = 10 * 60_000
const READ_INTERVAL_MS = 7000
const SEND_BURST_LIMIT = 5
const SEND_BURST_MS = 1000
const SEND_MINUTE_LIMIT = 30
const SEND_WINDOW_MS = 60_000
const PRESENCE = ['offline', 'online', 'away', 'busy']
const LOCKED = '본창에서 잠금을 해제해 주세요.'
const CHANGED = '로켓챗 설정 또는 잠금 상태가 바뀌었습니다.'
const UNKNOWN_ROOM = '대화 목록에서 방을 다시 선택해 주세요.'
const CLOSED = '열린 대화에서 다시 시도해 주세요.'
const UNAVAILABLE = '설정에서 로켓챗 연결을 확인해 주세요.'
const DRAFT_EXPIRED = '원본 메시지를 다시 선택해 주세요.'
const DRAFT_LIFETIME_MS = 15 * 60_000
const SAVE_DRAFT_MS = 250
const MAX_SEARCH_LENGTH = 200
const MAX_MEDIA_PREVIEW_BYTES = 10 * 1024 * 1024
const MAX_TEXT_PREVIEW_BYTES = 1024 * 1024
const MAX_CACHED_AVATARS = 96
const MAX_PENDING_AVATARS = 96
const MAX_AVATAR_DOWNLOADS = 4
const AVATAR_CACHE_MS = 5 * 60_000
const AVATAR_MISS_MS = 60_000
const fail = error => ({ success: false, error })
const ROOM_LINK_PATH = { c: 'channel', p: 'group', d: 'direct' }

const uploadId = url => url.pathname.split('/').at(-2)

function roomFiles(files) {
  if (!Array.isArray(files) || !files.length || files.length > MAX_FILES) return null
  let total = 0
  const seen = new Set()
  const normalized = []
  for (const file of files) {
    const { id, name, type, data } = file ?? {}
    if (typeof id !== 'string' || !VIEW_ID.test(id) || seen.has(id) || typeof name !== 'string' ||
        !name.trim() || name === '.' || name === '..' || name.length > 255 || /[\\/\x00-\x1f\x7f]/.test(name) ||
        !(data instanceof ArrayBuffer) || data.byteLength > MAX_FILE_BYTES) return null
    total += data.byteLength
    if (total > MAX_TOTAL_BYTES) return null
    seen.add(id)
    const mime = typeof type === 'string' && /^[a-z0-9!#$&^_.+-]{1,64}\/[a-z0-9!#$&^_.+-]{1,64}$/i.test(type)
      ? type.toLowerCase() : 'application/octet-stream'
    normalized.push({ id, name, type: mime, data: Buffer.from(data) })
  }
  return normalized
}

const olderThan = (message, previous) => message.updatedAt && previous?.updatedAt && message.updatedAt < previous.updatedAt

function quotedReply(baseUrl, room, messageId, text) {
  const reference = room.type === 'd' ? room.id : room.name
  const slug = encodeURIComponent(reference).replace(/[()]/g, character => character === '(' ? '%28' : '%29')
  return `[ ](${baseUrl}/${ROOM_LINK_PATH[room.type]}/${slug}?msg=${encodeURIComponent(messageId)})\n${text}`
}

function registerRocketChatIpc({ ipcMain, userDataPath, loadFromFile, saveToFile, fromMainWindow, isLocked, sealer,
  fetchImpl, canSendToAgent, sendToAgent, chooseAttachmentSavePath, chatWindow, listAgentRecipients = () => [],
  notify = () => {}, openRoomStream = openRocketChatRoomStream,
  openAccountStream = openRocketChatAccountStream }) {
  const file = path.join(userDataPath, 'rocketchat.json')
  const draftsFile = path.join(userDataPath, 'rocketchat-drafts.json')
  function saveLocal(target, value) {
    const temporary = target + '.tmp'
    if (!saveToFile(temporary, value, { quiet: true })) return false
    try {
      fs.renameSync(temporary, target)
      return true
    } catch {
      return false
    }
  }
  const settings = createRocketChatSettings({
    load: () => loadFromFile(file, {}, { quiet: true }),
    save: value => saveLocal(file, value),
    sealer
  })
  const readDrafts = () => loadFromFile(draftsFile, {}, { quiet: true }) ?? {}
  function roomDraft(key) {
    try {
      const sealed = readDrafts()[key]
      if (typeof sealed !== 'string' || !sealer.isAvailable()) return null
      const saved = JSON.parse(sealer.unseal(sealed))
      return validRoomDraft(saved) ? saved : null
    } catch {
      return null
    }
  }
  function validRoomDraft(input) {
    return input && typeof input.id === 'string' && VIEW_ID.test(input.id) &&
      !validateMessageText(input.text, { allowEmpty: true }) && (input.replyToId === null || isRocketChatId(input.replyToId))
  }
  function flushRoomDraft(view) {
    clearTimeout(view.draftTimer)
    if (view.pendingDraft === undefined) return true
    const all = { ...readDrafts() }
    try {
      if (view.pendingDraft) {
        const sealed = sealer.isAvailable() && sealer.seal(JSON.stringify(view.pendingDraft))
        if (!sealed) return false
        all[view.draftKey] = sealed
      } else {
        if (!Object.hasOwn(all, view.draftKey)) {
          view.pendingDraft = undefined
          return true
        }
        delete all[view.draftKey]
      }
      if (!saveLocal(draftsFile, all)) return false
      view.pendingDraft = undefined
      return true
    } catch {
      return false
    }
  }
  let generation = new AbortController()
  let rooms = new Map()
  let roomsLoaded = false
  let pendingRooms = null
  let bufferedRoomEvents = null
  let accountConnection = null
  let roomListVersion = -1
  const presence = new Map()
  let nextReadAt = 0
  let readPending = false
  const sendAttempts = new Map()
  const historyViews = new Map()
  const changingMessages = new Set()
  const avatarCache = new Map()
  const avatarRequests = new Map()
  const avatarDownloads = new Set()
  const drafts = new Map()
  let timer = null
  let pollDelay = POLL_MS
  let needsToken = false
  let accountName = ''
  let accountDisplayName = ''
  const unknownRealName = () => ({ value: undefined, checkedAt: -Infinity, pending: false })
  let realName = unknownRealName()

  const allowed = event => (fromMainWindow(event) || chatWindow?.owns(event)) && Boolean(event.senderFrame) &&
    event.senderFrame === event.sender?.mainFrame && !isLocked()
  function historyFor(event, viewId) {
    const view = historyViews.get(viewId)
    return view?.owner === event.sender ? view : null
  }
  function closeHistory(view) {
    historyViews.delete(view.id)
    view.thread?.abort.abort()
    flushRoomDraft(view)
    clearTimeout(view.syncTimer)
    clearTimeout(view.reconnectTimer)
    clearRoomTyping(view)
    stopSendingTyping(view)
    view.abort.abort()
  }
  function closeSender(owner) {
    for (const view of historyViews.values()) if (view.owner === owner) closeHistory(view)
    drafts.get(owner)?.abort.abort()
    drafts.delete(owner)
  }
  function clear() {
    clearTimeout(timer)
    clearTimeout(accountConnection?.timer)
    timer = null
    generation.abort()
    generation = new AbortController()
    rooms = new Map()
    roomsLoaded = false
    pendingRooms = null
    bufferedRoomEvents = null
    accountConnection = null
    roomListVersion = -1
    presence.clear()
    avatarCache.clear()
    avatarRequests.clear()
    avatarDownloads.clear()
    nextReadAt = 0
    readPending = false
    for (const view of historyViews.values()) closeHistory(view)
    for (const draft of drafts.values()) draft.abort.abort()
    drafts.clear()
    chatWindow?.close()
    accountName = ''
    accountDisplayName = ''
    realName = unknownRealName()
  }
  const current = (signal, event) => !signal.aborted && allowed(event)
  const client = (credentials, signal) => createRocketChatClient({ ...credentials, username: accountName, signal, fetchImpl })
  const rememberAccount = account => {
    accountName = account?.username ?? ''
    accountDisplayName = account?.name ?? ''
  }
  // Which of my names a typing notice must carry. Null until the server setting is known.
  const typingName = () => realName.value === undefined ? null : (realName.value && accountDisplayName) || accountName
  async function checkRealName(credentials) {
    const state = realName
    if (state.pending || Date.now() - state.checkedAt < REAL_NAME_TTL_MS) return
    const signal = generation.signal
    state.pending = true
    try {
      const value = await client(credentials, signal).usesRealName()
      if (!signal.aborted) Object.assign(state, { value, checkedAt: Date.now() })
    } catch {
      // Typing notices stay off; the next room load asks again.
    } finally {
      state.pending = false
    }
  }

  function panelMessage(view, { updatedAt, ...message }) {
    const room = rooms.get(view.roomId)
    return { ...message, attachments: message.attachments.map(({ title, kind, link, size }) => {
      const url = room && !room.encrypted ? uploadUrl(view.baseUrl, link) : null
      const previewKind = url && kind === 'file' ? documentPreviewKind(url) : null
      return url ? { title: title || downloadFileName(url), kind, id: uploadId(url),
        ...(previewKind && { previewKind }), ...(size !== undefined && { size }) }
        : { title, kind }
    }) }
  }

  function openedMessage(view, messageId) {
    if (view.deleted.has(messageId)) return null
    if (view.byId.has(messageId)) return view.byId.get(messageId)
    return view.thread?.messages.get(messageId) ?? view.searchContext?.get(messageId) ?? view.searchResults.get(messageId)
  }

  function avatarTarget(event, { roomId, viewId, messageId }) {
    const room = rooms.get(roomId)
    if (!room) return null
    if (viewId === undefined && messageId === undefined) return room.type === 'd' ? { user: room.name } : { roomId }
    const view = historyFor(event, viewId)
    if (!view?.ready || view.roomId !== roomId || !isRocketChatId(messageId)) return null
    const message = openedMessage(view, messageId)
    return message?.user && !message.system ? { user: message.user } : null
  }

  async function downloadAvatar(credentials, target, signal) {
    while (!signal.aborted && avatarDownloads.size >= MAX_AVATAR_DOWNLOADS) await Promise.race(avatarDownloads)
    if (signal.aborted) return null
    const request = client(credentials, signal).downloadAvatar(target).catch(() => null)
    avatarDownloads.add(request)
    try { return await request } finally { avatarDownloads.delete(request) }
  }

  function openedAttachment(view, messageId, attachmentId) {
    if (rooms.get(view.roomId)?.encrypted) return null
    const message = openedMessage(view, messageId)
    for (const attachment of message?.attachments ?? []) {
      const original = uploadUrl(view.baseUrl, attachment.link)
      if (original && uploadId(original) === attachmentId) return { ...attachment, original }
    }
    return null
  }
  const listRoomsForPanel = () => sortRooms([...rooms.values()]).map(({ subscriptionId, lastSeen, hasUnreadThreads, ...room }) => ({
    ...room, ...(room.type === 'd' && presence.has(room.name) && { presence: presence.get(room.name) })
  }))

  function publish() {
    if (isLocked()) return
    const list = listRoomsForPanel()
    const { enabled, baseUrl, userId } = settings.get()
    notify('rocketchat-unread', {
      rooms: list, unread: list.reduce((total, room) => total + room.unread, 0),
      enabled, needsToken, roomsLoaded,
      ...(roomsLoaded && { accountKey: createHash('sha256').update(JSON.stringify([baseUrl, userId])).digest('hex') })
    })
  }

  function requireToken(signal) {
    if (signal.aborted) return
    clear()
    needsToken = true
    publish()
  }

  function schedule(ms) {
    clearTimeout(timer)
    timer = null
    if (isLocked() || needsToken || !settings.get().enabled || (accountConnection?.ready && roomListVersion === accountConnection.version)) return
    timer = setTimeout(() => {
      timer = null
      void poll()
    }, ms)
    timer.unref?.()
  }

  async function poll() {
    if (isLocked() || needsToken) return
    const signal = generation.signal
    const credentials = settings.credentials()
    if (!credentials) {
      if (settings.get().enabled) requireToken(signal)
      return
    }
    try {
      await loadRooms(credentials, signal)
      if (!signal.aborted) pollDelay = POLL_MS
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof RocketChatError && error.status === 401) {
        requireToken(signal)
        return
      }
      pollDelay = Math.min(MAX_BACKOFF_MS, pollDelay * 2)
    }
    if (!signal.aborted) {
      const needsCatchup = accountConnection?.ready && roomListVersion !== accountConnection.version
      schedule(needsCatchup && pollDelay === POLL_MS ? 0 : pollDelay)
    }
  }

  function resume() {
    publish()
    if (openAccountStream && !accountConnection && !isLocked() && !needsToken && settings.credentials()) {
      accountConnection = { version: 0, ready: false, delay: RECONNECT_MS }
      schedule(1000)
      connectAccountStream(accountConnection, generation.signal)
    } else if (!timer && !pendingRooms) schedule(0)
  }

  function register(channel, run, mainOnly = false) {
    ipcMain.handle('rocketchat-' + channel, async (event, input) => {
      if (!allowed(event) || (mainOnly && !fromMainWindow(event))) return fail(LOCKED)
      try {
        return await run(event, input)
      } catch (error) {
        return fail(error instanceof RocketChatError ? error.message : '로켓챗 요청을 처리하지 못했습니다.')
      }
    })
  }

  function loadRooms(credentials, signal) {
    if (pendingRooms) return pendingRooms
    const version = accountConnection?.version ?? 0
    const events = []
    bufferedRoomEvents = events
    const request = client(credentials, signal).listRooms().then(list => {
      signal.throwIfAborted()
      if (isLocked()) throw new Error(LOCKED)
      rooms = new Map(list.map(room => [room.id, room]))
      roomsLoaded = true
      roomListVersion = version
      for (const [kind, args, userId] of events) applyAccountEvent(kind, args, userId)
      checkOpenRoom()
      publish()
      return listRoomsForPanel()
    }).finally(() => {
      if (pendingRooms === request) {
        pendingRooms = null
        bufferedRoomEvents = null
      }
    })
    pendingRooms = request
    return request
  }

  function checkOpenRoom() {
    for (const view of historyViews.values()) if (!rooms.has(view.roomId)) closeHistory(view)
    for (const roomId of chatWindow?.state().roomIds ?? []) if (!rooms.has(roomId)) chatWindow.remove(roomId)
  }

  function applyAccountEvent(kind, args, userId) {
    if (kind === 'user-status') {
      let changed = false
      const peers = new Set([...rooms.values()].filter(room => room.type === 'd').map(room => room.name))
      for (const entry of args) {
        if (!Array.isArray(entry)) continue
        const [, username, code] = entry
        if (!Number.isInteger(code) || !PRESENCE[code] || !peers.has(username)) continue
        if (presence.get(username) !== PRESENCE[code]) {
          presence.set(username, PRESENCE[code])
          changed = true
        }
      }
      return changed
    }
    const [action, raw] = args
    if (!raw || typeof raw !== 'object' || !['inserted', 'updated', 'changed', 'removed'].includes(action)) return false
    if (kind === 'subscriptions-changed') {
      if (raw.u?._id && raw.u._id !== userId) return false
      const id = isRocketChatId(raw.rid) ? raw.rid : isRocketChatId(raw._id)
        ? [...rooms.values()].find(room => room.subscriptionId === raw._id)?.id : undefined
      const previous = rooms.get(id)
      if (action === 'removed') return rooms.delete(id)
      const next = normalizeRoom({ ...raw, rid: id }, previous)
      if (!next || (next.updatedAt && previous?.updatedAt > next.updatedAt) || isDeepStrictEqual(previous, next)) return false
      rooms.set(id, next)
      return true
    }
    if (kind !== 'rooms-changed') return false
    const room = rooms.get(raw._id)
    if (!room) return false
    if (action === 'removed') return rooms.delete(room.id)
    const next = normalizeRoom({
      rid: room.id, encrypted: raw.encrypted, archived: raw.archived, prid: raw.prid,
      ...(room.type !== 'd' && { name: raw.name, fname: raw.fname ?? raw.name })
    }, room)
    if (isDeepStrictEqual(room, next)) return false
    rooms.set(room.id, next)
    return true
  }

  function connectAccountStream(connection, signal) {
    if (signal.aborted || isLocked()) return
    const credentials = settings.credentials()
    if (!credentials) return
    openAccountStream({
      ...credentials, signal,
      onReady() {
        if (signal.aborted || isLocked()) return
        connection.ready = true
        connection.version++
        connection.delay = RECONNECT_MS
        schedule(0)
      },
      onEvent(kind, args) {
        if (signal.aborted || isLocked()) return
        if (kind !== 'user-status') bufferedRoomEvents?.push([kind, args, credentials.userId])
        if (applyAccountEvent(kind, args, credentials.userId)) {
          checkOpenRoom()
          publish()
        }
      },
      onClose() {
        if (signal.aborted || isLocked()) return
        const wasReady = connection.ready
        connection.ready = false
        if (wasReady) schedule(POLL_MS)
        connection.timer = setTimeout(() => connectAccountStream(connection, signal), connection.delay)
        connection.timer.unref?.()
        connection.delay = Math.min(POLL_MS, connection.delay * 2)
      }
    })
  }

  function scheduleRoomSync(view, event, delay) {
    if (!current(view.abort.signal, event) || view.syncing || (view.streamReady && !view.catchup)) return
    if (view.syncTimer && delay === undefined) return
    clearTimeout(view.syncTimer)
    view.syncTimer = setTimeout(() => {
      view.syncTimer = null
      void syncRoom(view, event)
    }, delay ?? view.syncDelay)
    view.syncTimer.unref?.()
  }

  function rememberThreadMessage(view, thread, message) {
    const previous = thread.messages.get(message.id)
    if (view.deleted.has(message.id) || olderThan(message, previous) || isDeepStrictEqual(previous, message)) return false
    thread.messages.set(message.id, message)
    return true
  }

  function applyThreadChanges(view, changes) {
    const thread = view.thread
    if (!thread) return
    const removed = changes.deleted.filter(id => thread.messages.delete(id) || id === thread.rootId)
    const updated = changes.updated.flatMap(message => {
      if (message.system || (message.id !== thread.rootId && message.threadId !== thread.rootId)) return []
      return rememberThreadMessage(view, thread, message) ? [panelMessage(view, message)] : []
    })
    if (updated.length || removed.length) notify('rocketchat-room-sync', {
      viewId: view.id, threadId: thread.rootId, threadUpdated: updated, threadRemoved: removed
    }, view.owner)
  }

  function applyRoomChanges(view, changes, recovered = false) {
    const updated = []
    const removed = []
    const added = []
    for (const id of changes.deleted) {
      if (view.byId.get(id) || view.draftReply?.id === id || view.searchResults.has(id) || view.threadRoots.has(id)) removed.push(id)
      view.deleted.add(id)
      view.byId.delete(id)
      view.threadRoots.delete(id)
      view.deferredUpdates.delete(id)
      view.searchResults.delete(id)
      if (view.draftReply?.id === id) view.draftReply = null
    }
    for (const message of changes.updated) {
      const { id } = message
      if (view.deleted.has(id)) continue
      const previous = view.byId.get(id)
      const cachedRoot = view.threadRoots.get(id)
      if (olderThan(message, previous ?? view.deferredUpdates.get(id)) || olderThan(message, cachedRoot)) continue
      if (cachedRoot && message.system) {
        view.threadRoots.delete(id)
        if (!previous) removed.push(id)
      } else if (cachedRoot) {
        view.threadRoots.set(id, message)
      }
      if (previous === undefined && view.newestTs && message.ts < view.newestTs) {
        // A changed older message belongs on its original page when the backfill reaches it.
        if (!view.done) view.deferredUpdates.set(id, message)
        if (cachedRoot && !message.system && !isDeepStrictEqual(cachedRoot, message)) updated.push(panelMessage(view, message))
        continue
      }
      if (message.system) {
        if (previous) removed.push(id)
        view.byId.set(id, null)
      } else if (!isDeepStrictEqual(previous, message)) {
        view.byId.set(id, message)
        ;(previous ? updated : added).push(panelMessage(view, message))
      }
    }
    if (recovered || added.length || updated.length || removed.length) {
      notify('rocketchat-room-sync', { viewId: view.id, added, updated, removed }, view.owner)
    }
    applyThreadChanges(view, changes)
  }

  function connectRoomStream(view, event) {
    const signal = view.abort.signal
    if (!openRoomStream || !current(signal, event)) return
    const credentials = settings.credentials()
    if (!credentials) return
    view.socket = openRoomStream({
      ...credentials, signal, roomId: view.roomId,
      onReady() {
        if (!current(signal, event)) return
        view.reconnectDelay = RECONNECT_MS
        view.streamReady = true
        view.catchup = true
        view.streamGeneration++
        scheduleRoomSync(view, event, view.syncDelay === ROOM_SYNC_MS ? 0 : view.syncDelay)
      },
      onChange({ raw, deleted }) {
        if (!current(signal, event)) return
        if (deleted) {
          applyRoomChanges(view, { deleted: [deleted], updated: [] })
          return
        }
        const message = normalizeMessage(raw, accountName, credentials.userId)
        applyRoomChanges(view, { deleted: [], updated: [message] })
        if (!message.updatedAt) return
        const since = roomSyncCursor(Date.parse(message.updatedAt))
        // Keep the gap cursor until a REST read has covered the time before this subscription.
        if (view.streamReady && !view.catchup) {
          if (since > view.syncSince) view.syncSince = since
        } else if (since > view.streamSince) view.streamSince = since
      },
      onActivity(username, typing) {
        if (current(signal, event)) setRoomTyping(view, username, typing)
      },
      onClose() {
        if (!current(signal, event)) return
        view.streamReady = false
        stopSendingTyping(view)
        if (view.typing.size) {
          clearRoomTyping(view)
          publishRoomTyping(view)
        }
        view.streamGeneration++
        scheduleRoomSync(view, event)
        view.reconnectTimer = setTimeout(() => connectRoomStream(view, event), view.reconnectDelay)
        view.reconnectTimer.unref?.()
        view.reconnectDelay = Math.min(POLL_MS, view.reconnectDelay * 2)
      }
    })
  }

  function clearRoomTyping(view) {
    for (const timer of view.typing.values()) clearTimeout(timer)
    view.typing.clear()
  }

  function stopSendingTyping(view) {
    clearTimeout(view.typingIdle)
    if (view.lastTyping !== undefined) view.socket?.setTyping(view.typingAs, false)
    view.lastTyping = undefined
  }

  function publishRoomTyping(view) {
    notify('rocketchat-room-sync', { viewId: view.id, typing: [...view.typing.keys()] }, view.owner)
  }

  function setRoomTyping(view, rawName, typing) {
    if (typeof rawName !== 'string' || !rawName.trim() || rawName === accountName) return
    if (realName.value && rawName === accountDisplayName) return
    const name = rawName.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 80)
    if (!name) return
    const previous = view.typing.get(name)
    if (typing && !previous && view.typing.size >= 20) return
    clearTimeout(previous)
    view.typing.delete(name)
    if (typing) {
      const expiry = setTimeout(() => setRoomTyping(view, name, false), TYPING_TIMEOUT_MS)
      expiry.unref?.()
      view.typing.set(name, expiry)
    }
    if (Boolean(previous) !== typing) publishRoomTyping(view)
  }

  async function syncRoom(view, event) {
    const signal = view.abort.signal
    if (!current(signal, event)) return
    const credentials = settings.credentials()
    if (!credentials) return
    view.syncing = true
    let catchupAgain = false
    try {
      if (view.sending || view.reacting) return
      const revision = view.writeRevision
      const streamGeneration = view.streamGeneration
      const changes = await client(credentials, signal).syncMessages(view.roomId, view.syncSince)
      if (!current(signal, event) || revision !== view.writeRevision) return
      applyRoomChanges(view, changes, view.syncDelay !== ROOM_SYNC_MS)
      if (changes.syncSince > view.syncSince) view.syncSince = changes.syncSince
      if (view.streamReady) {
        catchupAgain = streamGeneration !== view.streamGeneration
        if (!catchupAgain) {
          view.catchup = false
          if (view.streamSince > view.syncSince) view.syncSince = view.streamSince
        }
      }
      view.syncDelay = ROOM_SYNC_MS
    } catch (error) {
      if (!current(signal, event)) return
      if (error instanceof RocketChatError && error.status === 401) {
        requireToken(signal)
        return
      }
      if (view.syncDelay === ROOM_SYNC_MS) {
        notify('rocketchat-room-sync', { viewId: view.id, error: '대화 동기화가 지연되고 있습니다. 자동으로 다시 시도합니다.' }, view.owner)
      }
      view.syncDelay = Math.min(POLL_MS, view.syncDelay * 2)
    } finally {
      view.syncing = false
      scheduleRoomSync(view, event, catchupAgain ? 0 : undefined)
    }
  }

  register('settings-get', () => {
    const value = settings.get()
    publish()
    return { ...value, preface: value.preface ?? DEFAULT_PREFACE }
  }, true)
  register('settings-save', async (event, input) => {
    if (!input || typeof input !== 'object' || typeof input.enabled !== 'boolean') return fail('로켓챗 설정을 확인해 주세요.')
    const candidate = settings.prepare(input)
    if (!candidate.success) return candidate
    clear()
    const signal = generation.signal
    try {
      const account = candidate.credentials ? await client(candidate.credentials, signal).me() : null
      if (!current(signal, event)) return fail(CHANGED)
      const saved = candidate.commit()
      if (!saved.success) return saved
      needsToken = false
      pollDelay = POLL_MS
      rememberAccount(account)
      // A room read while the login was being checked may have asked the previous server.
      realName = unknownRealName()
      return { success: true, username: accountName }
    } finally {
      if (current(signal, event)) resume()
    }
  }, true)
  register('settings-clear', () => {
    clear()
    const removed = settings.clear()
    if (removed) needsToken = false
    resume()
    return removed ? { success: true } : fail('로켓챗 설정을 삭제하지 못했습니다.')
  }, true)
  register('rooms', async event => {
    const credentials = settings.credentials()
    if (!credentials || needsToken) return fail(UNAVAILABLE)
    if (accountConnection?.ready && roomListVersion === accountConnection.version) {
      return { success: true, rooms: listRoomsForPanel() }
    }
    const signal = generation.signal
    try {
      const list = await loadRooms(credentials, signal)
      return current(signal, event) ? { success: true, rooms: list } : fail(CHANGED)
    } catch (error) {
      if (error instanceof RocketChatError && error.status === 401 && current(signal, event)) requireToken(signal)
      throw error
    }
  })
  register('window-show', () => {
    if (!settings.credentials() || needsToken) return fail(UNAVAILABLE)
    return chatWindow?.open() ? { success: true } : fail(CLOSED)
  }, true)
  register('window-open', (event, { roomId, existingOnly = false } = {}) => {
    if (typeof existingOnly !== 'boolean' || !rooms.has(roomId)) return fail(UNKNOWN_ROOM)
    const detached = chatWindow?.owns(event)
    const opened = chatWindow?.open(roomId, detached || existingOnly) === true
    if (detached && !opened) return fail(CLOSED)
    if (opened && !detached) {
      for (const view of historyViews.values()) if (view.owner === event.sender && view.roomId === roomId) closeHistory(view)
    }
    return { success: true, opened }
  })
  register('window-state', event => {
    if (!chatWindow?.owns(event)) return fail(LOCKED)
    publish()
    return { success: true, ...chatWindow.state() }
  })
  register('window-select', (event, roomId) => chatWindow?.owns(event) && chatWindow.select(roomId)
    ? { success: true } : fail(CLOSED))
  register('window-reorder', (event, { roomId, targetId, after } = {}) =>
    chatWindow?.owns(event) && isRocketChatId(roomId) && isRocketChatId(targetId) && typeof after === 'boolean' &&
      chatWindow.reorder(roomId, targetId, after) ? { success: true } : fail(CLOSED))
  register('window-remove', (event, roomId) => {
    if (!chatWindow?.owns(event) || !chatWindow.remove(roomId)) return fail(CLOSED)
    for (const view of historyViews.values()) if (view.owner === event.sender && view.roomId === roomId) closeHistory(view)
    return { success: true }
  })
  register('open-direct-room', async (event, { roomId, viewId, messageId } = {}) => {
    const view = historyFor(event, viewId)
    const room = rooms.get(roomId)
    const detached = chatWindow?.owns(event)
    const sourceActive = () => !detached || chatWindow.state().activeId === roomId
    if (!view?.ready || view.roomId !== roomId || !room || room.type === 'd' || !sourceActive() || view.openingDirect) return fail(CLOSED)
    const sender = isRocketChatId(messageId) && openedMessage(view, messageId)
    if (!sender?.user || sender.mine || sender.user === accountName || sender.system) return fail('이 대화의 상대를 다시 선택해 주세요.')
    const credentials = settings.credentials()
    if (!credentials || needsToken) return fail(UNAVAILABLE)
    const signal = AbortSignal.any([generation.signal, view.abort.signal])
    view.openingDirect = true
    try {
      const directId = await client(credentials, signal).openDirectRoom(sender.user)
      if (!current(signal, event) || !sourceActive()) return fail(CHANGED)
      if (!rooms.has(directId)) {
        // A room-list request started before creation can still return the old list.
        await pendingRooms
        if (!current(signal, event) || !sourceActive()) return fail(CHANGED)
        if (!rooms.has(directId)) await loadRooms(credentials, generation.signal)
      }
      if (!current(signal, event) || !sourceActive()) return fail(CHANGED)
      if (rooms.get(directId)?.type !== 'd') return fail('1:1 채팅을 대화 목록에서 확인하지 못했습니다. 다시 시도해 주세요.')
      const opened = chatWindow?.open(directId, true) === true
      return { success: true, roomId: directId, opened }
    } catch (error) {
      if (error instanceof RocketChatError && error.status === 401 && current(signal, event)) requireToken(signal)
      throw error
    } finally {
      view.openingDirect = false
    }
  })
  register('history', async (event, { roomId, viewId, start } = {}) => {
    const room = rooms.get(roomId)
    if (!room) return fail(UNKNOWN_ROOM)
    const detached = chatWindow?.owns(event)
    if (detached ? !chatWindow.hasRoom(roomId) : chatWindow?.hasRoom(roomId)) return fail(CLOSED)
    if (typeof viewId !== 'string' || !VIEW_ID.test(viewId)) return fail(CLOSED)
    const credentials = settings.credentials()
    if (!credentials) return fail(UNAVAILABLE)
    let view = historyFor(event, viewId)
    if (start === true && !view) {
      if (historyViews.has(viewId)) return fail(CLOSED)
      for (const existing of historyViews.values()) {
        if (existing.owner === event.sender && (!detached || existing.roomId === roomId)) closeHistory(existing)
      }
      view = {
        id: viewId, roomId, owner: event.sender, baseUrl: credentials.baseUrl, abort: new AbortController(), byId: new Map(),
        draftKey: createHash('sha256').update(JSON.stringify([credentials.baseUrl, credentials.userId, roomId])).digest('hex'),
        searchResults: new Map(),
        historyIds: new Set(), deleted: new Set(), deferredUpdates: new Map(), threadRoots: new Map(),
        latest: undefined, offset: 0, pending: false, done: false, ready: false, sending: false, reacting: false,
        syncDelay: ROOM_SYNC_MS, writeRevision: 0, reconnectDelay: RECONNECT_MS, streamGeneration: 0, streamSince: '', typing: new Map(), fileSends: new Map()
      }
      historyViews.set(viewId, view)
    }
    if (view?.id !== viewId || view.roomId !== roomId || view.pending) return fail(CLOSED)
    if (view.done) return { success: true, messages: [], done: true }

    const signal = AbortSignal.any([generation.signal, view.abort.signal])
    view.pending = true
    try {
      if (!accountName) {
        const account = await client(credentials, signal).me()
        if (!current(signal, event)) return fail(CHANGED)
        rememberAccount(account)
      }
      void checkRealName(credentials)
      const { messages, oldestTs, boundaryCount, syncSince } = await client(credentials, signal).history(room, {
        latest: view.latest, inclusive: view.latest !== undefined, offset: view.offset
      })
      if (!current(signal, event)) return fail(CHANGED)
      if (view.latest && oldestTs && oldestTs > view.latest) {
        return fail('서버가 같은 대화 기록을 반복해 이전 글을 불러오지 못했습니다.')
      }
      const before = view.historyIds.size
      const visible = []
      for (const row of messages) {
        if (view.historyIds.has(row.id)) continue
        view.historyIds.add(row.id)
        if (view.byId.has(row.id) || view.deleted.has(row.id)) continue
        const deferred = view.deferredUpdates.get(row.id)
        const message = deferred && !olderThan(deferred, row) ? deferred : row
        view.deferredUpdates.delete(row.id)
        view.byId.set(row.id, message.system ? null : message)
        if (!message.system) visible.push(panelMessage(view, message))
      }
      if (messages.length && before === view.historyIds.size) return fail('서버가 같은 대화 기록을 반복해 이전 글을 불러오지 못했습니다.')
      view.done = oldestTs === null
      if (view.done) {
        view.historyIds.clear()
        view.deferredUpdates.clear()
      }
      view.offset = oldestTs === view.latest ? view.offset + boundaryCount : boundaryCount
      view.latest = oldestTs ?? undefined
      let restored
      if (!view.ready) {
        const saved = roomDraft(view.draftKey)
        if (saved) {
          let reply = saved.replyToId ? view.byId.get(saved.replyToId) : null
          if (saved.replyToId && reply === undefined && !room.encrypted) {
            reply = await client(credentials, signal).findReply(roomId, saved.replyToId)
            if (!current(signal, event)) return fail(CHANGED)
            view.draftReply = reply
          }
          restored = { id: saved.id, text: saved.text, reply: reply ? panelMessage(view, reply) : null,
            ...(saved.replyToId && !reply && { missingReplyId: saved.replyToId }) }
        }
        view.ready = true
        view.newestTs = messages.at(-1)?.ts
        view.syncSince = syncSince
        scheduleRoomSync(view, event)
        connectRoomStream(view, event)
      }
      return { success: true, done: view.done, messages: visible, ...(restored && { roomDraft: restored }) }
    } catch (error) {
      if (error instanceof RocketChatError && error.status === 401 && current(signal, event)) requireToken(signal)
      throw error
    } finally {
      view.pending = false
    }
  })
  register('history-close', (event, viewId) => {
    const view = historyFor(event, viewId)
    if (view) closeHistory(view)
    return { success: true }
  })
  register('thread-history', async (event, { roomId, viewId, messageId, more = false } = {}) => {
    const view = historyFor(event, viewId)
    const room = rooms.get(roomId)
    if (!view?.ready || view.roomId !== roomId || !room || room.encrypted) return fail(CLOSED)
    if (!isRocketChatId(messageId) || typeof more !== 'boolean') return fail('스레드 메시지를 다시 선택해 주세요.')
    const credentials = settings.credentials()
    if (!credentials) return fail(UNAVAILABLE)
    if (!more) {
      const anchor = openedMessage(view, messageId)
      if (!anchor || anchor.system) return fail('스레드 메시지를 다시 선택해 주세요.')
      view.thread?.abort.abort()
      view.thread = { messageId, rootId: anchor.threadId || anchor.id, abort: new AbortController(), messages: new Map(), offset: 0 }
    }
    const thread = view.thread
    if (!thread || thread.messageId !== messageId || thread.pending || thread.offset === null) return fail(CLOSED)
    const signal = AbortSignal.any([view.abort.signal, thread.abort.signal])
    thread.pending = true
    try {
      const api = client(credentials, signal)
      if (!more) rememberThreadMessage(view, thread, await api.threadRoot(roomId, thread.rootId))
      if (!current(signal, event) || !thread.messages.has(thread.rootId)) return fail('스레드 원글을 확인하지 못했습니다.')
      const page = await api.threadMessages(roomId, thread.rootId, thread.offset)
      if (!current(signal, event) || !thread.messages.has(thread.rootId)) return fail('스레드 원글을 확인하지 못했습니다.')
      for (const message of page.messages) rememberThreadMessage(view, thread, message)
      thread.offset = page.nextOffset
      const root = thread.messages.get(thread.rootId)
      if (!view.byId.has(root.id)) view.threadRoots.set(root.id, root)
      return { success: true, root: panelMessage(view, root), hasMore: thread.offset !== null,
        messages: [...thread.messages.values()].filter(message => message.id !== thread.rootId).map(message => panelMessage(view, message)) }
    } catch (error) {
      if (error.status === 401 && current(signal, event)) requireToken(signal)
      throw error
    } finally {
      thread.pending = false
    }
  })
  register('thread-close', (event, { roomId, viewId, messageId } = {}) => {
    const view = historyFor(event, viewId)
    if (view?.thread && view.roomId === roomId && view.thread.messageId === messageId) {
      view.thread.abort.abort()
      view.thread = null
    }
    return { success: true }
  })
  async function viewAttachment(event, { roomId, viewId, messageId, attachmentId } = {}, preview = false) {
    const view = historyFor(event, viewId)
    if (!view?.ready || view.roomId !== roomId || view.id !== viewId || !rooms.has(roomId)) return fail(CLOSED)
    const file = openedAttachment(view, messageId, attachmentId)
    if (!file) return fail('이 대화의 첨부파일을 다시 선택해 주세요.')
    const kind = file.kind === 'image' ? 'image' : documentPreviewKind(file.original)
    if (preview && !kind) return fail('미리보기를 지원하지 않는 파일입니다. 다운로드해서 확인해 주세요.')
    const credentials = settings.credentials()
    if (!credentials) return fail(UNAVAILABLE)
    const signal = view.abort.signal
    const canRead = () => current(signal, event) && openedAttachment(view, messageId, attachmentId)?.original.href === file.original.href
    const pending = preview ? 'previewingAttachment' : 'savingAttachment'
    if (view[pending]) return fail(preview ? '다른 첨부파일을 불러오는 중입니다.' : '다른 첨부파일을 다운로드하고 있습니다.')
    view[pending] = true
    const api = client(credentials, signal)
    try {
      if (preview) {
        const thumbnail = kind === 'image' ? uploadUrl(view.baseUrl, file.previewLink) : null
        const limit = kind === 'text' ? MAX_TEXT_PREVIEW_BYTES : kind === 'office' ? MAX_OFFICE_BYTES : MAX_MEDIA_PREVIEW_BYTES
        let data
        // Zooming a thumbnail loses the details in an uploaded screenshot. Use it if the original cannot be previewed.
        if (thumbnail && thumbnail.href !== file.original.href && !(file.size > limit)) {
          try {
            const original = await api.downloadAttachment(file.original.href, limit)
            if (imagePreviewType(original)) data = original
          } catch (error) {
            if (!canRead() || error.status === 401) throw error
          }
          if (!canRead()) return fail(CLOSED)
        }
        data ??= await api.downloadAttachment((thumbnail ?? file.original).href, limit)
        if (!canRead()) return fail(CLOSED)
        if (kind === 'text') {
          const text = textPreview(data)
          if (text === null) return fail('텍스트로 읽을 수 없는 파일입니다. 다운로드해서 확인해 주세요.')
          const name = downloadFileName(file.original)
          const previewName = /\.(?:csv|tsv|md|markdown|mdown|mkd)$/i.test(name) ? name : undefined
          return { success: true, type: 'text/plain', text, ...(previewName && { previewName }) }
        }
        if (kind === 'office') {
          const document = await readOfficePreview(officeFormatOf(downloadFileName(file.original)), data, { signal })
          return canRead() ? { success: true, document } : fail(CLOSED)
        }
        const type = kind === 'pdf'
          ? data.subarray(0, 5).toString() === '%PDF-' && 'application/pdf'
          : imagePreviewType(data)
        if (!type) return fail('파일 형식을 확인할 수 없습니다. 다운로드해서 확인해 주세요.')
        return { success: true, type, data: Uint8Array.from(data).buffer }
      }
      const destination = await chooseAttachmentSavePath?.(downloadFileName(file.original), event.sender)
      if (!destination) return { success: true, cancelled: true }
      if (!canRead()) return fail(CLOSED)
      if (!isLocalFilePath(path.dirname(destination))) return fail('이 PC의 저장 위치를 선택해 주세요.')
      await api.saveAttachment(file.original.href, destination, canRead)
      return { success: true }
    } catch (error) {
      if (!canRead()) return fail(CLOSED)
      if (preview && error.code === 'too-large') return fail('첨부파일이 커서 미리볼 수 없습니다. 다운로드해서 확인해 주세요.')
      if (error instanceof OfficePreviewError) return fail(error.userMessage)
      return fail(error instanceof RocketChatError ? error.message
        : '첨부파일을 다운로드하지 못했습니다. 저장 위치와 서버 연결을 확인해 주세요.')
    } finally {
      view[pending] = false
    }
  }
  register('attachment-preview', (event, input) => viewAttachment(event, input, true))
  register('attachment-download', viewAttachment)
  register('avatar', async (event, input = {}) => {
    const target = avatarTarget(event, input)
    if (!target) return fail(CLOSED)
    const credentials = settings.credentials()
    if (!credentials || needsToken) return fail(UNAVAILABLE)
    const key = target.roomId ? `room:${target.roomId}` : `user:${target.user}`
    const cached = avatarCache.get(key)
    if (cached?.expires > Date.now()) {
      avatarCache.delete(key)
      avatarCache.set(key, cached)
      return { success: true, image: cached.image }
    }
    const signal = generation.signal
    let request = avatarRequests.get(key)
    if (!request) {
      if (avatarRequests.size >= MAX_PENDING_AVATARS) return { success: true, image: null }
      request = downloadAvatar(credentials, target, signal).then(image => {
        if (!signal.aborted) {
          avatarCache.delete(key)
          avatarCache.set(key, { image, expires: Date.now() + (image ? AVATAR_CACHE_MS : AVATAR_MISS_MS) })
          if (avatarCache.size > MAX_CACHED_AVATARS) avatarCache.delete(avatarCache.keys().next().value)
        }
        return image
      }).finally(() => { if (avatarRequests.get(key) === request) avatarRequests.delete(key) })
      avatarRequests.set(key, request)
    }
    const image = await request
    return current(signal, event) && isDeepStrictEqual(avatarTarget(event, input), target) ? { success: true, image } : fail(CLOSED)
  })
  register('room-draft', (event, { roomId, viewId, draft: input } = {}) => {
    const view = historyFor(event, viewId)
    if (!view?.ready || view.roomId !== roomId || view.id !== viewId || !rooms.has(roomId)) return fail(CLOSED)
    if (input !== null && !validRoomDraft(input)) return fail('작성 중인 메시지를 확인해 주세요.')
    if (input && !sealer.isAvailable()) return fail('이 PC에서 초안을 안전하게 저장할 수 없습니다.')
    view.pendingDraft = input === null ? null : { id: input.id, text: input.text, replyToId: input.replyToId }
    clearTimeout(view.draftTimer)
    if (input === null) return flushRoomDraft(view) ? { success: true } : fail('초안을 지우지 못했습니다.')
    view.draftTimer = setTimeout(() => {
      if (!flushRoomDraft(view)) notify('rocketchat-room-sync', { viewId, draftError: '초안을 저장하지 못했습니다.' }, view.owner)
    }, SAVE_DRAFT_MS)
    view.draftTimer.unref?.()
    return { success: true }
  })

  register('search', async (event, { roomId, viewId, query, offset = 0 } = {}) => {
    const view = historyFor(event, viewId)
    const room = rooms.get(roomId)
    if (!room || !view?.ready || view.roomId !== roomId || view.id !== viewId) return fail(CLOSED)
    if (room.encrypted) return fail('종단간 암호화 대화의 이전 기록은 로켓챗에서 검색해 주세요.')
    if (typeof query !== 'string' || !query.trim() || query.length > MAX_SEARCH_LENGTH || !Number.isSafeInteger(offset) || offset < 0) {
      return fail('검색어를 다시 확인해 주세요.')
    }
    const credentials = settings.credentials()
    if (!credentials) return fail(UNAVAILABLE)
    if (view.searching) return fail('이전 기록을 검색하는 중입니다.')
    const signal = view.abort.signal
    view.searching = true
    try {
      const result = await client(credentials, signal).search(roomId, query.trim(), offset)
      if (!current(signal, event)) return fail(CHANGED)
      if (!offset) view.searchResults.clear()
      const messages = result.messages.filter(message => !view.deleted.has(message.id))
      for (const message of messages) view.searchResults.set(message.id, message)
      return { success: true, messages: messages.map(message => panelMessage(view, message)), nextOffset: result.nextOffset }
    } catch (error) {
      if (error.status === 401 && current(signal, event)) requireToken(signal)
      if (error.status === 429) return fail('검색 요청이 제한되었습니다. 잠시 후 다시 시도해 주세요.')
      throw error
    } finally {
      view.searching = false
    }
  })

  register('mention-members', async (event, { roomId, viewId, query } = {}) => {
    const view = historyFor(event, viewId)
    const room = rooms.get(roomId)
    if (!view?.ready || view.roomId !== roomId || !room || room.encrypted || room.archived ||
        (chatWindow?.owns(event) && chatWindow.state().activeId !== roomId)) return fail(CLOSED)
    if (!isMentionQuery(query)) return fail('멘션 검색어를 확인해 주세요.')
    const credentials = settings.credentials()
    if (!credentials || needsToken) return fail(UNAVAILABLE)
    view.mentionRequest?.abort()
    const request = new AbortController()
    view.mentionRequest = request
    const signal = AbortSignal.any([view.abort.signal, request.signal])
    try {
      const members = await client(credentials, signal).findMentionMembers(room, query)
      return current(signal, event) ? { success: true, members } : fail(CLOSED)
    } catch (error) {
      if (!current(signal, event)) return fail(CLOSED)
      if (error.status === 401) requireToken(generation.signal)
      return fail('대화 참여자를 불러오지 못했습니다.')
    } finally {
      if (view.mentionRequest === request) view.mentionRequest = null
    }
  })

  register('search-context', async (event, { roomId, viewId, messageId } = {}) => {
    const view = historyFor(event, viewId)
    const room = rooms.get(roomId)
    if (!view?.ready || view.roomId !== roomId || view.id !== viewId || !room || room.encrypted) return fail(CLOSED)
    const target = view.searchResults.get(messageId)
    if (!target || view.deleted.has(messageId)) return fail('검색 결과의 메시지를 찾지 못했습니다.')
    const credentials = settings.credentials()
    if (!credentials) return fail(UNAVAILABLE)
    const signal = view.abort.signal
    try {
      const { messages } = await client(credentials, signal).history(room, { latest: target.ts, inclusive: true, count: 25, retryRateLimit: false })
      if (!current(signal, event)) return fail(CHANGED)
      const visible = messages.filter(message => !message.system && !view.deleted.has(message.id))
      view.searchContext = new Map(visible.map(message => [message.id, message]))
      return { success: true, messages: visible.map(message => panelMessage(view, message)) }
    } catch (error) {
      if (error.status === 401 && current(signal, event)) requireToken(signal)
      throw error
    }
  })
  register('read-room', async (event, { roomId, viewId, messageId } = {}) => {
    const view = historyFor(event, viewId)
    if (chatWindow?.owns(event) && chatWindow.state().activeId !== roomId) return fail(CLOSED)
    const room = rooms.get(roomId)
    if (!room || !view?.ready || view.id !== viewId || view.roomId !== roomId) return fail(CLOSED)
    const seen = view.byId.get(messageId)
    if (!seen || [...view.byId.values()].some(message => message && message.ts > seen.ts)) return fail(CLOSED)
    if (!room.unread && !room.mentions && !room.alert) return { success: true }
    const credentials = settings.credentials()
    if (!credentials) return fail(UNAVAILABLE)
    const remaining = nextReadAt - Date.now()
    if (readPending || remaining > 0) return { success: true, retryIn: Math.max(remaining, 500) }
    readPending = true
    nextReadAt = Date.now() + READ_INTERVAL_MS
    // The read receipt can finish after the dialog closes, since the user already saw this point.
    const signal = generation.signal
    try {
      await client(credentials, signal).markRoomRead(roomId)
      if (!current(signal, event)) return fail(CHANGED)
      const latest = rooms.get(roomId)
      if (latest && latest.updatedAt === room.updatedAt && latest.lastSeen === room.lastSeen && latest.unread === room.unread &&
          latest.mentions === room.mentions && latest.alert === room.alert && latest.hasUnreadThreads === room.hasUnreadThreads) {
        rooms.set(roomId, { ...latest, unread: 0, mentions: 0, alert: false, hasUnreadThreads: false })
        publish()
      }
      return { success: true }
    } catch (error) {
      if (!current(signal, event)) return fail(CHANGED)
      if (error.status === 401) requireToken(signal)
      if (error.status === 429) {
        nextReadAt = Date.now() + POLL_MS
        return { success: true, retryIn: POLL_MS }
      }
      throw error
    } finally {
      if (!signal.aborted) readPending = false
    }
  })
  register('typing', (event, { roomId, viewId, active } = {}) => {
    const view = historyFor(event, viewId)
    if (active && chatWindow?.owns(event) && chatWindow.state().activeId !== roomId) return fail(CLOSED)
    const room = rooms.get(roomId)
    if (!room || !view?.ready || view.id !== viewId || view.roomId !== roomId || typeof active !== 'boolean') return fail(CLOSED)
    if (!active) stopSendingTyping(view)
    else if (view.streamReady && typingName() && !room.encrypted && !room.archived) {
      const now = Date.now()
      const name = typingName()
      if ((view.lastTyping === undefined || now - view.lastTyping >= TYPING_PULSE_MS) && view.socket?.setTyping(name, true)) {
        view.lastTyping = now
        view.typingAs = name
      }
      if (view.lastTyping !== undefined) {
        clearTimeout(view.typingIdle)
        view.typingIdle = setTimeout(() => stopSendingTyping(view), TYPING_TIMEOUT_MS)
        view.typingIdle.unref?.()
      }
    }
    return { success: true }
  })

  function reserveSendSlot(key) {
    const now = Date.now()
    for (const [account, bucket] of sendAttempts) {
      if (bucket.times.at(-1) <= now - SEND_WINDOW_MS && bucket.pausedUntil <= now) sendAttempts.delete(account)
    }
    const bucket = sendAttempts.get(key) ?? { times: [], pausedUntil: 0 }
    const recent = bucket.times.filter(time => time > now - SEND_WINDOW_MS)
    const burst = recent.at(-SEND_BURST_LIMIT)
    const wait = Math.max(0, bucket.pausedUntil - now, burst === undefined ? 0 : burst + SEND_BURST_MS - now,
      recent.length < SEND_MINUTE_LIMIT ? 0 : recent[0] + SEND_WINDOW_MS - now)
    if (!wait) {
      recent.push(now)
      bucket.times = recent
      sendAttempts.set(key, bucket)
    }
    return wait
  }

  async function postRoomFiles(view, room, files, text, threadId, api, event, signal) {
    const sent = []
    for (const file of files) {
      if (!current(signal, event)) return fail(CHANGED)
      const targetRoom = rooms.get(room.id)
      if (!targetRoom || targetRoom.encrypted || targetRoom.archived) {
        return { success: true, sent, error: '이 방에는 첨부파일을 보낼 수 없습니다.' }
      }
      // Bind retries to the same locally selected file and thread for this open view.
      const fingerprint = createHash('sha256').update(JSON.stringify([file.name, file.type, threadId])).update(file.data).digest('hex')
      let delivery = view.fileSends.get(file.id)
      if (delivery && delivery.fingerprint !== fingerprint) {
        return { success: true, sent, error: `‘${file.name}’을(를) 다시 첨부해 주세요.` }
      }
      if (!delivery) {
        delivery = { fingerprint, fileId: null, uncertain: false, message: null }
        view.fileSends.set(file.id, delivery)
      }
      try {
        const message = delivery.message ?? await api.sendAttachment(room, file, sent.length ? '' : text, threadId, delivery)
        if (!current(signal, event)) return fail(CHANGED)
        delivery.message = message
        if (view.deleted.has(message.id)) return { success: true, sent, error: '보낸 첨부파일이 삭제되었습니다.' }
        const streamed = view.byId.get(message.id)
        const latest = olderThan(message, streamed) ? streamed : message
        view.byId.set(latest.id, latest)
        sent.push({ id: file.id, message: panelMessage(view, latest) })
      } catch (error) {
        if (error.status === 401) throw error
        if (!current(signal, event)) return fail(CHANGED)
        const reason = error instanceof RocketChatError ? error.message : '첨부파일을 보내지 못했습니다.'
        return { success: true, sent, error: `‘${file.name}’ · ${reason}` }
      }
    }
    return { success: true, sent }
  }

  async function postToRoom(event, { roomId, viewId, draftId, text, replyToId, quoteMessageId, files } = {}, withFiles = false) {
    const room = rooms.get(roomId)
    if (!room) return fail(UNKNOWN_ROOM)
    const view = historyFor(event, viewId)
    if (!view?.ready || view.id !== viewId || view.roomId !== roomId) return fail(CLOSED)
    if (room.encrypted) return fail('종단간 암호화가 설정된 방입니다. 로켓챗에서 메시지를 보내 주세요.')
    if (room.archived) return fail('보관된 방에는 메시지를 보낼 수 없습니다.')
    if (!withFiles && (typeof draftId !== 'string' || !VIEW_ID.test(draftId))) return fail('보낼 메시지를 다시 확인해 주세요.')
    const invalid = validateMessageText(text, { allowEmpty: withFiles })
    if (invalid) return fail(invalid)
    const credentials = settings.credentials()
    if (!credentials) return fail(UNAVAILABLE)
    if (view.sending) return fail('메시지를 보내는 중입니다.')
    const target = view.deleted.has(replyToId) ? null : view.byId.get(replyToId) ?? view.thread?.messages.get(replyToId) ??
      (view.draftReply?.id === replyToId ? view.draftReply : null)
    if (replyToId !== undefined && !target) return fail('답글을 달 메시지를 다시 선택해 주세요.')
    const threadId = target ? target.threadId || target.id : null
    if (quoteMessageId !== undefined) {
      const quote = view.thread?.messages.get(quoteMessageId)
      if (!quote || view.deleted.has(quoteMessageId) || quote.threadId !== threadId || !threadId || view.thread.rootId !== threadId) {
        return fail('인용할 스레드 답글을 다시 선택해 주세요.')
      }
      if (room.type !== 'd' && !room.name) return fail('인용할 메시지의 대화 주소를 확인하지 못했습니다.')
      text = quotedReply(credentials.baseUrl, room, quote.id, text)
      const quoteError = validateMessageText(text)
      if (quoteError) return fail(quoteError)
    }

    const attachments = withFiles ? roomFiles(files) : null
    if (withFiles && !attachments) return fail('첨부파일을 확인해 주세요. 최대 10개, 파일당 20 MB, 전체 50 MB까지 보낼 수 있습니다.')
    // A retry from a text draft must reuse the Rocket.Chat message ID.
    const id = withFiles ? null
      : createHash('sha256').update(JSON.stringify([view.draftKey, draftId, threadId, text])).digest('hex').slice(0, 32)
    const previous = id && view.byId.get(id)
    if (previous) return { success: true, message: panelMessage(view, previous) }
    const account = JSON.stringify([credentials.baseUrl, credentials.userId])
    const retryIn = reserveSendSlot(account)
    if (retryIn) return { ...fail('짧은 시간에 메시지를 많이 보냈습니다.'), retryIn }
    const signal = AbortSignal.any([generation.signal, view.abort.signal])
    view.sending = true
    view.writeRevision++
    try {
      const api = client(credentials, signal)
      // An older thread root may not have loaded yet. Rocket.Chat resolves the room from tmid.
      if (target?.threadId) {
        const root = view.byId.get(threadId)
        if (root?.threadId || root === null || view.deleted.has(threadId)) return fail('스레드의 원본 메시지를 확인하지 못했습니다.')
        if (!root) await api.threadRoot(roomId, threadId)
        if (!current(signal, event)) return fail(CHANGED)
      }
      if (attachments) return await postRoomFiles(view, room, attachments, text.trim() ? text : '', threadId, api, event, signal)
      const message = await api.sendMessage(roomId, id, text, threadId)
      if (!current(signal, event)) return fail(CHANGED)
      const streamed = view.byId.get(message.id)
      if (view.deleted.has(message.id)) return fail('보낸 메시지가 삭제되었습니다.')
      if (olderThan(message, streamed)) return { success: true, message: panelMessage(view, streamed) }
      view.byId.set(message.id, message)
      applyThreadChanges(view, { updated: [message], deleted: [] })
      return { success: true, message: panelMessage(view, message) }
    } catch (error) {
      if (error instanceof RocketChatError && error.status === 429 && current(signal, event)) {
        const wait = error.retryIn ?? 3000
        const bucket = sendAttempts.get(account)
        if (bucket) bucket.pausedUntil = Math.max(bucket.pausedUntil, Date.now() + wait)
        return { ...fail(error.message), retryIn: wait }
      }
      if (error instanceof RocketChatError && error.status === 401 && current(signal, event)) requireToken(signal)
      throw error
    } finally {
      view.sending = false
    }
  }
  register('send-message', postToRoom)
  register('send-attachments', (event, input) => postToRoom(event, input, true))
  register('change-message', async (event, { roomId, viewId, messageId, kind, text, originalText } = {}) => {
    const room = rooms.get(roomId)
    if (!room) return fail(UNKNOWN_ROOM)
    const view = historyFor(event, viewId)
    if (!view?.ready || view.id !== viewId || view.roomId !== roomId) return fail(CLOSED)
    if (room.encrypted || room.archived) return fail('이 방에서는 메시지를 수정하거나 삭제할 수 없습니다.')
    const target = view.byId.get(messageId)
    if (!isRocketChatId(messageId) || !target?.mine || target.system) return fail('이 대화에서 내가 보낸 메시지를 다시 선택해 주세요.')
    if (kind !== 'edit' && kind !== 'delete') return fail('메시지 작업을 다시 선택해 주세요.')
    if (kind === 'edit') {
      const invalid = validateMessageText(text, { allowEmpty: target.attachments.length > 0 })
      if (invalid) return fail(invalid)
      if (originalText !== target.text) return fail('다른 곳에서 메시지가 변경되었습니다. 수정 창을 다시 열어 주세요.')
      if (text === target.text) return { success: true }
    }
    const credentials = settings.credentials()
    if (!credentials) return fail(UNAVAILABLE)
    const key = JSON.stringify([credentials.baseUrl, credentials.userId, roomId, messageId])
    if (changingMessages.has(key)) return fail('이 메시지의 변경을 처리하는 중입니다.')
    const signal = AbortSignal.any([generation.signal, view.abort.signal])
    changingMessages.add(key)
    try {
      const api = client(credentials, signal)
      const changes = { updated: [], deleted: [] }
      if (kind === 'edit') changes.updated.push(await api.editMessage(roomId, messageId, text))
      else {
        await api.deleteMessage(roomId, messageId)
        changes.deleted.push(messageId)
      }
      if (!current(signal, event)) return fail(CHANGED)
      for (const opened of historyViews.values()) {
        if (!opened.ready || opened.roomId !== roomId) continue
        opened.writeRevision++
        applyRoomChanges(opened, changes)
      }
      return { success: true }
    } catch (error) {
      if (!current(signal, event)) return fail(CHANGED)
      if (error instanceof RocketChatError && error.status === 401) requireToken(signal)
      throw error
    } finally {
      changingMessages.delete(key)
    }
  })
  register('react', async (event, { roomId, viewId, messageId, emoji, shouldReact } = {}) => {
    const room = rooms.get(roomId)
    if (!room) return fail(UNKNOWN_ROOM)
    const view = historyFor(event, viewId)
    if (!view?.ready || view.id !== viewId || view.roomId !== roomId) return fail(CLOSED)
    if (room.encrypted || room.archived) return fail('이 방에서는 리액션을 달 수 없습니다.')
    const target = view.byId.get(messageId)
    if (!target || !isRocketChatReaction(emoji) || typeof shouldReact !== 'boolean') return fail('리액션을 다시 선택해 주세요.')
    const credentials = settings.credentials()
    if (!credentials) return fail(UNAVAILABLE)
    if (view.reacting) return fail('리액션을 업데이트하는 중입니다.')

    const signal = AbortSignal.any([generation.signal, view.abort.signal])
    view.reacting = true
    view.writeRevision++
    try {
      const result = await client(credentials, signal).react(roomId, messageId, emoji, shouldReact)
      if (!current(signal, event)) return fail(CHANGED)
      const latest = view.byId.get(messageId)
      if (!latest) return fail('리액션을 달 메시지를 다시 선택해 주세요.')
      const message = olderThan(result, latest) ? latest : { ...latest, reactions: result.reactions, updatedAt: result.updatedAt ?? latest.updatedAt }
      view.byId.set(message.id, message)
      return { success: true, message: panelMessage(view, message) }
    } catch (error) {
      if (error instanceof RocketChatError && error.status === 401 && current(signal, event)) requireToken(signal)
      throw error
    } finally {
      view.reacting = false
    }
  })
  register('compose', (event, { roomId, viewId, messageIds } = {}) => {
    const room = rooms.get(roomId)
    if (!room) return fail(UNKNOWN_ROOM)
    const view = historyFor(event, viewId)
    if (!view || view.roomId !== roomId) return fail(CLOSED)
    if (!Array.isArray(messageIds) || messageIds.length === 0 || messageIds.length > MAX_SELECTION) {
      return fail('보낼 메시지를 1~200개 선택해 주세요.')
    }
    const selected = [...new Set(messageIds)].map(id => view.byId.get(id))
    if (selected.some(message => !message)) return fail('대화에서 메시지를 다시 선택해 주세요.')
    const result = formatForAgent({
      room, messages: selected.sort((a, b) => a.ts.localeCompare(b.ts)),
      preface: settings.get().preface ?? DEFAULT_PREFACE
    })
    const credentials = settings.credentials()
    if (!credentials) return fail(UNAVAILABLE)
    const included = new Set(result.included)
    const uploads = new Map()
    let unavailable = 0
    for (const message of selected) {
      if (!included.has(message.id)) continue
      for (const item of message.attachments) {
        if (!item.link) continue
        const url = room.encrypted ? null : uploadUrl(credentials.baseUrl, item.link)
        if (!url) {
          unavailable++
          continue
        }
        const parts = url.pathname.split('/')
        const fileId = parts.at(-2)
        if (!uploads.has(fileId)) uploads.set(fileId, {
          id: randomUUID(), name: decodeURIComponent(parts.at(-1)), size: item.size, link: url.href
        })
      }
    }
    const files = [...uploads.values()]
    drafts.get(event.sender)?.abort.abort()
    const draft = {
      id: randomUUID(), roomId, expiresAt: Date.now() + DRAFT_LIFETIME_MS,
      files: new Map(files.map(file => [file.id, file])), abort: new AbortController(), sending: false
    }
    drafts.set(event.sender, draft)
    return { success: true, ...result, id: draft.id, unavailable,
      attachments: files.map(({ id, name, size }) => ({ id, name, size })) }
  })

  register('discard-draft', (event, draftId) => {
    const draft = drafts.get(event.sender)
    if (draft?.id === draftId) {
      draft.abort.abort()
      drafts.delete(event.sender)
    }
    return { success: true }
  })

  register('send-to-agent', async (event, { draftId, to, text, folder, attachmentIds } = {}) => {
    const selection = drafts.get(event.sender)
    if (!selection || selection.id !== draftId || selection.expiresAt <= Date.now() || !rooms.has(selection.roomId)) return fail(DRAFT_EXPIRED)
    if (selection.sending) return fail('메시지를 보내는 중입니다.')
    if (typeof to !== 'string' || !canSendToAgent(to)) return fail('받을 실행 중인 에이전트를 선택해 주세요.')
    if (typeof text !== 'string' || !text.trim() || text.length > 8000) return fail('보낼 내용을 1~8,000자로 입력해 주세요.')
    if (!Array.isArray(attachmentIds) || attachmentIds.length > MAX_FILES ||
        new Set(attachmentIds).size !== attachmentIds.length || attachmentIds.some(id => !selection.files.has(id))) {
      return fail('보낼 첨부파일을 다시 선택해 주세요. 한 번에 최대 10개까지 보낼 수 있습니다.')
    }
    const credentials = settings.credentials()
    if (!credentials) return fail(UNAVAILABLE)
    const signal = AbortSignal.any([generation.signal, selection.abort.signal])
    const available = () => current(signal, event) && drafts.get(event.sender) === selection && rooms.has(selection.roomId)
    const api = client(credentials, signal)
    const files = []
    let remaining = MAX_TOTAL_BYTES
    selection.sending = true
    try {
      for (const id of attachmentIds) {
        if (!available()) return fail(CHANGED)
        const { name, size, link } = selection.files.get(id)
        const limit = Math.min(remaining, MAX_FILE_BYTES)
        if (size > limit) return fail(`‘${name}’ 파일이 전송 크기 한도를 넘었습니다.`)
        try {
          const data = await api.downloadAttachment(link, limit)
          remaining -= data.length
          files.push({ name, data })
        } catch (error) {
          if (!available()) return fail(CHANGED)
          return fail(`‘${name}’ 파일을 보낼 수 없습니다. ${error.message}`)
        }
      }
      if (!available()) return fail(CHANGED)
      await sendToAgent({ to, text, folder, files }, available)
      if (drafts.get(event.sender) === selection) drafts.delete(event.sender)
      return { success: true }
    } catch (error) {
      return fail(error.message)
    } finally {
      selection.sending = false
    }
  })

  function canOpenAgentPicker(event) {
    if (!allowed(event) || !chatWindow?.owns(event)) return false
    const draft = drafts.get(event.sender)
    return Boolean(draft && draft.expiresAt > Date.now() && rooms.has(draft.roomId))
  }
  register('agent-recipients', event => canOpenAgentPicker(event)
    ? { success: true, agents: listAgentRecipients() } : fail(DRAFT_EXPIRED))

  return { clear, resume, closeSender, canOpenAgentPicker }
}

module.exports = { registerRocketChatIpc }
