const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { createRocketChatClient, isRocketChatReaction, validateMessageText, RocketChatError } = require('../rocketchat/client.js')
const { createRocketChatSettings } = require('../rocketchat/settings.js')
const { DEFAULT_PREFACE, formatForAgent } = require('../rocketchat/format.js')

const MAX_SELECTION = 200
const VIEW_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const POLL_MS = 60_000
const MAX_BACKOFF_MS = 600_000
const LOCKED = '본창에서 잠금을 해제해 주세요.'
const CHANGED = '로켓챗 설정 또는 잠금 상태가 바뀌었습니다.'
const UNKNOWN_ROOM = '대화 목록에서 방을 다시 선택해 주세요.'
const CLOSED = '열린 대화에서 다시 시도해 주세요.'
const UNAVAILABLE = '설정에서 로켓챗 연결을 확인해 주세요.'
const fail = error => ({ success: false, error })

function panelMessage(message) {
  return {
    ...message, attachments: message.attachments.map(({ title, kind }) => ({ title, kind }))
  }
}

function registerRocketChatIpc({ ipcMain, userDataPath, loadFromFile, saveToFile, fromMainWindow, isLocked, sealer, fetchImpl, notify = () => {} }) {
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
  let historyView = null
  let timer = null
  let pollDelay = POLL_MS
  let needsToken = false
  let accountName = ''

  const allowed = event => fromMainWindow(event) && Boolean(event.senderFrame) &&
    event.senderFrame === event.sender?.mainFrame && !isLocked()
  function closeHistory() {
    historyView?.abort.abort()
    historyView = null
  }
  function clear() {
    clearTimeout(timer)
    timer = null
    generation.abort()
    generation = new AbortController()
    rooms = new Map()
    roomsLoaded = false
    pendingRooms = null
    accountName = ''
    closeHistory()
  }
  const current = (signal, event) => !signal.aborted && allowed(event)
  const client = (credentials, signal) => createRocketChatClient({ ...credentials, username: accountName, signal, fetchImpl })
  function publish() {
    if (isLocked()) return
    const list = [...rooms.values()]
    notify('rocketchat-unread', {
      rooms: list, unread: list.reduce((total, room) => total + room.unread, 0),
      enabled: settings.get().enabled, needsToken, roomsLoaded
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
    if (isLocked() || needsToken || !settings.get().enabled) return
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
    if (!signal.aborted) schedule(pollDelay)
  }

  function resume() {
    publish()
    schedule(0)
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
    const request = client(credentials, signal).listRooms().then(list => {
      signal.throwIfAborted()
      if (isLocked()) throw new Error(LOCKED)
      rooms = new Map(list.map(room => [room.id, room]))
      roomsLoaded = true
      if (historyView && !rooms.has(historyView.roomId)) closeHistory()
      publish()
      return [...rooms.values()]
    }).finally(() => {
      if (pendingRooms === request) pendingRooms = null
    })
    pendingRooms = request
    return request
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
        latest: undefined, offset: 0, pending: false, done: false, ready: false, sending: false, reacting: false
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
      const { messages, oldestTs, boundaryCount } = await client(credentials, signal).history(room, {
        latest: view.latest, inclusive: view.latest !== undefined, offset: view.offset
      })
      if (!current(signal, event)) return fail(CHANGED)
      if (view.latest && oldestTs && oldestTs > view.latest) {
        return fail('서버가 같은 대화 기록을 반복해 이전 글을 불러오지 못했습니다.')
      }
      const before = view.byId.size
      const visible = []
      for (const message of messages) {
        if (view.byId.has(message.id)) continue
        const clean = message.system ? null : panelMessage(message)
        view.byId.set(message.id, clean)
        if (clean) visible.push(clean)
      }
      if (messages.length && before === view.byId.size) return fail('서버가 같은 대화 기록을 반복해 이전 글을 불러오지 못했습니다.')
      view.done = oldestTs === null
      view.offset = oldestTs === view.latest ? view.offset + boundaryCount : boundaryCount
      view.latest = oldestTs ?? undefined
      view.ready = true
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
  register('send-message', async (event, { roomId, viewId, draftId, text, replyToId } = {}) => {
    const room = rooms.get(roomId)
    if (!room) return fail(UNKNOWN_ROOM)
    const view = historyView
    if (!view?.ready || view.id !== viewId || view.roomId !== roomId) return fail(CLOSED)
    if (room.encrypted) return fail('종단간 암호화가 설정된 방입니다. 로켓챗에서 메시지를 보내 주세요.')
    if (room.archived) return fail('보관된 방에는 메시지를 보낼 수 없습니다.')
    if (typeof draftId !== 'string' || !VIEW_ID.test(draftId)) return fail('보낼 메시지를 다시 확인해 주세요.')
    const invalid = validateMessageText(text)
    if (invalid) return fail(invalid)
    const credentials = settings.credentials()
    if (!credentials) return fail(UNAVAILABLE)
    if (view.sending) return fail('메시지를 보내는 중입니다.')
    const target = view.byId.get(replyToId)
    if (replyToId !== undefined && !target) return fail('답글을 달 메시지를 다시 선택해 주세요.')
    const threadId = target ? target.threadId || target.id : null

    // A retry from this draft must reuse the Rocket.Chat message ID.
    const id = createHash('sha256').update(view.id).update(draftId).update(threadId ?? '').update('\0').update(text).digest('hex').slice(0, 32)
    const previous = view.byId.get(id)
    if (previous) return { success: true, message: previous }
    const signal = AbortSignal.any([generation.signal, view.abort.signal])
    view.sending = true
    try {
      const api = client(credentials, signal)
      // An older thread root may not have loaded yet. Rocket.Chat resolves the room from tmid.
      if (target?.threadId) {
        const root = view.byId.get(threadId)
        if (root?.threadId || root === null) return fail('스레드의 원본 메시지를 확인하지 못했습니다.')
        if (!root) await api.threadRoot(roomId, threadId)
        if (!current(signal, event)) return fail(CHANGED)
      }
      const message = panelMessage(await api.sendMessage(roomId, id, text, threadId))
      if (!current(signal, event)) return fail(CHANGED)
      view.byId.set(message.id, message)
      return { success: true, message }
    } catch (error) {
      if (error instanceof RocketChatError && error.status === 401 && current(signal, event)) requireToken(signal)
      throw error
    } finally {
      view.sending = false
    }
  })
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
    try {
      const { reactions } = await client(credentials, signal).react(roomId, messageId, emoji, shouldReact)
      if (!current(signal, event)) return fail(CHANGED)
      const message = { ...target, reactions }
      view.byId.set(message.id, message)
      return { success: true, message }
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
    return { success: true, ...result }
  })

  return { clear, resume }
}

module.exports = { registerRocketChatIpc }
