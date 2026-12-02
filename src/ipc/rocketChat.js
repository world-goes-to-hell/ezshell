const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const { createRocketChatClient, normalizeMessage, normalizeRoom, sortRooms, isRocketChatId, isRocketChatReaction,
  validateMessageText, rocketChatTime, roomSyncCursor, RocketChatError } = require('../rocketchat/client.js')
const { openRocketChatAccountStream, openRocketChatRoomStream } = require('../rocketchat/realtime.js')
const { createRocketChatSettings } = require('../rocketchat/settings.js')
const { DEFAULT_PREFACE, formatForAgent } = require('../rocketchat/format.js')
const { uploadUrl, MAX_FILES, MAX_FILE_BYTES, MAX_TOTAL_BYTES } = require('../rocketchat/attachments.js')

const MAX_SELECTION = 200
const VIEW_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const POLL_MS = 60_000
const MAX_BACKOFF_MS = 600_000
const ROOM_SYNC_MS = 7000
const RECONNECT_MS = 2000
const TYPING_TIMEOUT_MS = 5000
const PRESENCE = ['offline', 'online', 'away', 'busy']
const LOCKED = '본창에서 잠금을 해제해 주세요.'
const CHANGED = '로켓챗 설정 또는 잠금 상태가 바뀌었습니다.'
const UNKNOWN_ROOM = '대화 목록에서 방을 다시 선택해 주세요.'
const CLOSED = '열린 대화에서 다시 시도해 주세요.'
const UNAVAILABLE = '설정에서 로켓챗 연결을 확인해 주세요.'
const DRAFT_EXPIRED = '원본 메시지를 다시 선택해 주세요.'
const DRAFT_LIFETIME_MS = 15 * 60_000
const fail = error => ({ success: false, error })

function panelMessage({ updatedAt, ...message }) {
  return {
    ...message, attachments: message.attachments.map(({ title, kind }) => ({ title, kind }))
  }
}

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

function registerRocketChatIpc({ ipcMain, userDataPath, loadFromFile, saveToFile, fromMainWindow, isLocked, sealer,
  fetchImpl, canSendToAgent, sendToAgent, notify = () => {}, openRoomStream = openRocketChatRoomStream,
  openAccountStream = openRocketChatAccountStream }) {
  const file = path.join(userDataPath, 'rocketchat.json')
  const settings = createRocketChatSettings({
    load: () => loadFromFile(file, {}, { quiet: true }),
    save: value => {
      const temporary = file + '.tmp'
      if (!saveToFile(temporary, value, { quiet: true })) return false
      try {
        fs.renameSync(temporary, file)
        return true
      } catch {
        return false
      }
    },
    sealer
  })
  let generation = new AbortController()
  let rooms = new Map()
  let roomsLoaded = false
  let pendingRooms = null
  let bufferedRoomEvents = null
  let accountConnection = null
  let roomListVersion = -1
  const presence = new Map()
  let historyView = null
  let draft = null
  let timer = null
  let pollDelay = POLL_MS
  let needsToken = false
  let accountName = ''

  const allowed = event => fromMainWindow(event) && Boolean(event.senderFrame) &&
    event.senderFrame === event.sender?.mainFrame && !isLocked()
  function closeHistory() {
    if (historyView) {
      clearTimeout(historyView.syncTimer)
      clearTimeout(historyView.reconnectTimer)
      clearRoomTyping(historyView)
      historyView.abort.abort()
    }
    historyView = null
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
    accountName = ''
    closeHistory()
    draft = null
  }
  const current = (signal, event) => !signal.aborted && allowed(event)
  const client = (credentials, signal) => createRocketChatClient({ ...credentials, username: accountName, signal, fetchImpl })
  const listRoomsForPanel = () => sortRooms([...rooms.values()]).map(({ subscriptionId, ...room }) => ({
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

  function register(channel, run) {
    ipcMain.handle('rocketchat-' + channel, async (event, input) => {
      if (!allowed(event)) return fail(LOCKED)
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
    if (historyView && !rooms.has(historyView.roomId)) closeHistory()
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
    if (kind === 'notification') {
      const room = rooms.get(args[0]?.payload?.rid)
      if (!room || room.alert) return false
      rooms.set(room.id, { ...room, alert: true })
      return true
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

  function applyRoomChanges(view, changes, recovered = false) {
    const updated = []
    const removed = []
    const added = []
    for (const id of changes.deleted) {
      if (view.byId.get(id)) removed.push(id)
      view.deleted.add(id)
      view.byId.delete(id)
      view.deferredUpdates.delete(id)
    }
    for (const message of changes.updated) {
      const { id } = message
      if (view.deleted.has(id)) continue
      const previous = view.byId.get(id)
      if (olderThan(message, previous ?? view.deferredUpdates.get(id))) continue
      if (previous === undefined && view.newestTs && message.ts < view.newestTs) {
        // A changed older message belongs on its original page when the backfill reaches it.
        if (!view.done) view.deferredUpdates.set(id, message)
        continue
      }
      if (message.system) {
        if (previous) removed.push(id)
        view.byId.set(id, null)
      } else if (!isDeepStrictEqual(previous, message)) {
        view.byId.set(id, message)
        ;(previous ? updated : added).push(panelMessage(message))
      }
    }
    if (recovered || added.length || updated.length || removed.length) {
      notify('rocketchat-room-sync', { viewId: view.id, added, updated, removed })
    }
  }

  function connectRoomStream(view, event) {
    const signal = view.abort.signal
    if (!openRoomStream || !current(signal, event)) return
    const credentials = settings.credentials()
    if (!credentials) return
    openRoomStream({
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

  function publishRoomTyping(view) {
    notify('rocketchat-room-sync', { viewId: view.id, typing: [...view.typing.keys()] })
  }

  function setRoomTyping(view, rawName, typing) {
    if (typeof rawName !== 'string' || !rawName.trim() || rawName === accountName) return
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
        notify('rocketchat-room-sync', { viewId: view.id, error: '대화 동기화가 지연되고 있습니다. 자동으로 다시 시도합니다.' })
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
  })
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
      accountName = account?.username ?? ''
      return { success: true, username: accountName }
    } finally {
      if (current(signal, event)) resume()
    }
  })
  register('settings-clear', () => {
    clear()
    const removed = settings.clear()
    if (removed) needsToken = false
    resume()
    return removed ? { success: true } : fail('로켓챗 설정을 삭제하지 못했습니다.')
  })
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
  register('history', async (event, { roomId, viewId, start } = {}) => {
    const room = rooms.get(roomId)
    if (!room) return fail(UNKNOWN_ROOM)
    if (typeof viewId !== 'string' || !VIEW_ID.test(viewId)) return fail(CLOSED)
    const credentials = settings.credentials()
    if (!credentials) return fail(UNAVAILABLE)
    if (start === true && historyView?.id !== viewId) {
      closeHistory()
      historyView = {
        id: viewId, roomId, abort: new AbortController(), byId: new Map(),
        historyIds: new Set(), deleted: new Set(), deferredUpdates: new Map(),
        latest: undefined, offset: 0, pending: false, done: false, ready: false, sending: false, reacting: false,
        syncDelay: ROOM_SYNC_MS, writeRevision: 0, reconnectDelay: RECONNECT_MS, streamGeneration: 0, streamSince: '', typing: new Map(), fileSends: new Map()
      }
    }
    const view = historyView
    if (view?.id !== viewId || view.roomId !== roomId || view.pending) return fail(CLOSED)
    if (view.done) return { success: true, messages: [], done: true }

    const signal = AbortSignal.any([generation.signal, view.abort.signal])
    view.pending = true
    try {
      if (!accountName) {
        const account = await client(credentials, signal).me()
        if (!current(signal, event)) return fail(CHANGED)
        accountName = account.username
      }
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
        if (!message.system) visible.push(panelMessage(message))
      }
      if (messages.length && before === view.historyIds.size) return fail('서버가 같은 대화 기록을 반복해 이전 글을 불러오지 못했습니다.')
      view.done = oldestTs === null
      if (view.done) {
        view.historyIds.clear()
        view.deferredUpdates.clear()
      }
      view.offset = oldestTs === view.latest ? view.offset + boundaryCount : boundaryCount
      view.latest = oldestTs ?? undefined
      if (!view.ready) {
        view.ready = true
        view.newestTs = messages.at(-1)?.ts
        view.syncSince = syncSince
        scheduleRoomSync(view, event)
        connectRoomStream(view, event)
      }
      return { success: true, done: view.done, messages: visible }
    } catch (error) {
      if (error instanceof RocketChatError && error.status === 401 && current(signal, event)) requireToken(signal)
      throw error
    } finally {
      view.pending = false
    }
  })
  register('history-close', (_event, viewId) => {
    if (historyView?.id === viewId) closeHistory()
    return { success: true }
  })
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
        sent.push({ id: file.id, message: panelMessage(latest) })
      } catch (error) {
        if (error.status === 401) throw error
        if (!current(signal, event)) return fail(CHANGED)
        const reason = error instanceof RocketChatError ? error.message : '첨부파일을 보내지 못했습니다.'
        return { success: true, sent, error: `‘${file.name}’ · ${reason}` }
      }
    }
    return { success: true, sent }
  }

  async function postToRoom(event, { roomId, viewId, draftId, text, replyToId, files } = {}, withFiles = false) {
    const room = rooms.get(roomId)
    if (!room) return fail(UNKNOWN_ROOM)
    const view = historyView
    if (!view?.ready || view.id !== viewId || view.roomId !== roomId) return fail(CLOSED)
    if (room.encrypted) return fail('종단간 암호화가 설정된 방입니다. 로켓챗에서 메시지를 보내 주세요.')
    if (room.archived) return fail('보관된 방에는 메시지를 보낼 수 없습니다.')
    if (!withFiles && (typeof draftId !== 'string' || !VIEW_ID.test(draftId))) return fail('보낼 메시지를 다시 확인해 주세요.')
    const invalid = validateMessageText(text, { allowEmpty: withFiles })
    if (invalid) return fail(invalid)
    const credentials = settings.credentials()
    if (!credentials) return fail(UNAVAILABLE)
    if (view.sending) return fail('메시지를 보내는 중입니다.')
    const target = view.byId.get(replyToId)
    if (replyToId !== undefined && !target) return fail('답글을 달 메시지를 다시 선택해 주세요.')
    const threadId = target ? target.threadId || target.id : null

    const attachments = withFiles ? roomFiles(files) : null
    if (withFiles && !attachments) return fail('첨부파일을 확인해 주세요. 최대 10개, 파일당 20 MB, 전체 50 MB까지 보낼 수 있습니다.')
    // A retry from a text draft must reuse the Rocket.Chat message ID.
    const id = withFiles ? null
      : createHash('sha256').update(view.id).update(draftId).update(threadId ?? '').update('\0').update(text).digest('hex').slice(0, 32)
    const previous = id && view.byId.get(id)
    if (previous) return { success: true, message: panelMessage(previous) }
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
      if (olderThan(message, streamed)) return { success: true, message: panelMessage(streamed) }
      view.byId.set(message.id, message)
      return { success: true, message: panelMessage(message) }
    } catch (error) {
      if (error instanceof RocketChatError && error.status === 401 && current(signal, event)) requireToken(signal)
      throw error
    } finally {
      view.sending = false
    }
  }
  register('send-message', postToRoom)
  register('send-attachments', (event, input) => postToRoom(event, input, true))
  register('react', async (event, { roomId, viewId, messageId, emoji, shouldReact } = {}) => {
    const room = rooms.get(roomId)
    if (!room) return fail(UNKNOWN_ROOM)
    const view = historyView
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
      return { success: true, message: panelMessage(message) }
    } catch (error) {
      if (error instanceof RocketChatError && error.status === 401 && current(signal, event)) requireToken(signal)
      throw error
    } finally {
      view.reacting = false
    }
  })
  register('compose', (_event, { roomId, viewId, messageIds } = {}) => {
    const room = rooms.get(roomId)
    if (!room) return fail(UNKNOWN_ROOM)
    if (!historyView || historyView.id !== viewId || historyView.roomId !== roomId) return fail(CLOSED)
    if (!Array.isArray(messageIds) || messageIds.length === 0 || messageIds.length > MAX_SELECTION) {
      return fail('보낼 메시지를 1~200개 선택해 주세요.')
    }
    const selected = [...new Set(messageIds)].map(id => historyView.byId.get(id))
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
    draft?.abort.abort()
    draft = {
      id: randomUUID(), roomId, expiresAt: Date.now() + DRAFT_LIFETIME_MS,
      files: new Map(files.map(file => [file.id, file])), abort: new AbortController(), sending: false
    }
    return { success: true, ...result, id: draft.id, unavailable,
      attachments: files.map(({ id, name, size }) => ({ id, name, size })) }
  })

  register('discard-draft', (_event, draftId) => {
    if (draft?.id === draftId) {
      draft.abort.abort()
      draft = null
    }
    return { success: true }
  })

  register('send-to-agent', async (event, { draftId, to, text, folder, attachmentIds } = {}) => {
    const selection = draft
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
    const available = () => current(signal, event) && draft === selection && rooms.has(selection.roomId)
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
      if (draft === selection) draft = null
      return { success: true }
    } catch (error) {
      return fail(error.message)
    } finally {
      selection.sending = false
    }
  })

  return { clear, resume }
}

module.exports = { registerRocketChatIpc }
