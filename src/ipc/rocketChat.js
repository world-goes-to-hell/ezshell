const fs = require('node:fs')
const path = require('node:path')
const { createRocketChatClient, rocketChatTime, RocketChatError } = require('../rocketchat/client.js')
const { createRocketChatSettings } = require('../rocketchat/settings.js')
const { DEFAULT_PREFACE, formatForAgent } = require('../rocketchat/format.js')

const MAX_MESSAGES = 500
const MAX_SELECTION = 200
const POLL_MS = 60_000
const MAX_BACKOFF_MS = 600_000
const LOCKED = '본창에서 잠금을 해제해 주세요.'
const CHANGED = '로켓챗 설정 또는 잠금 상태가 바뀌었습니다.'
const UNKNOWN_ROOM = '대화 목록에서 방을 다시 선택해 주세요.'
const UNAVAILABLE = '설정에서 로켓챗 연결을 확인해 주세요.'
const fail = error => ({ success: false, error })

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
  let pendingRooms = null
  const cached = new Map()
  let timer = null
  let pollDelay = POLL_MS
  let needsToken = false

  const allowed = event => fromMainWindow(event) && Boolean(event.senderFrame) &&
    event.senderFrame === event.sender?.mainFrame && !isLocked()
  function clear() {
    clearTimeout(timer)
    timer = null
    generation.abort()
    generation = new AbortController()
    rooms = new Map()
    pendingRooms = null
    cached.clear()
  }
  const current = (signal, event) => !signal.aborted && allowed(event)
  const client = (credentials, signal) => createRocketChatClient({ ...credentials, signal, fetchImpl })
  function publish() {
    if (isLocked()) return
    const list = [...rooms.values()]
    notify('rocketchat-unread', {
      rooms: list, unread: list.reduce((total, room) => total + room.unread, 0),
      enabled: settings.get().enabled, needsToken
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
      for (const id of cached.keys()) {
        if (!rooms.has(id)) cached.delete(id)
      }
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
      return { success: true, username: account?.username ?? '' }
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
  register('history', async (event, { roomId, before } = {}) => {
    const room = rooms.get(roomId)
    if (!room) return fail(UNKNOWN_ROOM)
    const latest = before === undefined ? undefined : rocketChatTime(before)
    if (latest === null) return fail('대화 시각을 확인해 주세요.')
    const credentials = settings.credentials()
    if (!credentials) return fail(UNAVAILABLE)
    const signal = generation.signal
    const { messages, oldestTs } = await client(credentials, signal).history(room, { latest }).catch(error => {
      if (error instanceof RocketChatError && error.status === 401 && current(signal, event)) requireToken(signal)
      throw error
    })
    if (!current(signal, event)) return fail(CHANGED)
    if (!rooms.has(roomId)) return fail(UNKNOWN_ROOM)
    const byId = cached.get(roomId) ?? new Map()
    for (const message of messages) byId.set(message.id, message)
    const retained = [...byId.values()].sort((a, b) => a.ts.localeCompare(b.ts)).slice(-MAX_MESSAGES)
    cached.set(roomId, new Map(retained.map(message => [message.id, message])))
    return {
      success: true, oldestTs,
      messages: messages.map(message => ({
        ...message, attachments: message.attachments.map(({ title, kind }) => ({ title, kind }))
      }))
    }
  })
  register('compose', (_event, { roomId, messageIds } = {}) => {
    const room = rooms.get(roomId)
    if (!room) return fail(UNKNOWN_ROOM)
    if (!Array.isArray(messageIds) || messageIds.length === 0 || messageIds.length > MAX_SELECTION) {
      return fail('보낼 메시지를 1~200개 선택해 주세요.')
    }
    const byId = cached.get(roomId)
    const selected = [...new Set(messageIds)].map(id => byId?.get(id))
    if (selected.some(message => !message || message.system)) return fail('대화에서 메시지를 다시 선택해 주세요.')
    const result = formatForAgent({
      room, messages: selected.sort((a, b) => a.ts.localeCompare(b.ts)),
      preface: settings.get().preface ?? DEFAULT_PREFACE
    })
    return { success: true, ...result }
  })

  return { clear, resume }
}

module.exports = { registerRocketChatIpc }
