'use strict'

const { WebSocket } = require('ws')
const { isRocketChatId, normalizeBaseUrl, rocketChatTime, RocketChatError } = require('./client.js')

const HANDSHAKE_MS = 12_000
const HEARTBEAT_MS = 25_000
const METHOD_TIMEOUT_MS = 15_000
const LOGIN_ID = 'login'
function openRocketChatStream({ baseUrl, userId, token, signal, onReady, onClose, streams }) {
  if (signal.aborted) return
  const base = normalizeBaseUrl(baseUrl)
  if (!base || !isRocketChatId(userId) || typeof token !== 'string' || !token) {
    onClose()
    return
  }
  const endpoint = new URL(base + '/websocket')
  const origin = endpoint.origin
  endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:'
  const socket = new WebSocket(endpoint, {
    origin, followRedirects: false, handshakeTimeout: HANDSHAKE_MS, maxPayload: 4 * 1024 * 1024
  })
  const pending = new Set(streams.filter(stream => !stream.optional).map(stream => stream.id))
  const methods = new Map()
  let state = 'connecting'
  let methodId = 0
  let alive = true
  let heartbeat
  const startup = setTimeout(finish, HANDSHAKE_MS)
  startup.unref?.()

  function finish() {
    if (state === 'closed') return
    state = 'closed'
    clearTimeout(startup)
    clearInterval(heartbeat)
    signal.removeEventListener('abort', finish)
    for (const id of methods.keys()) settleMethod(id)
    socket.terminate()
    if (!signal.aborted) onClose()
  }

  function send(frame) {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame))
  }

  function settleMethod(id, frame) {
    const receipt = methods.get(id)
    if (!receipt) return
    methods.delete(id)
    clearTimeout(receipt.timer)
    if (frame) receipt.resolve(frame)
    else receipt.reject(new RocketChatError('메시지 전송 응답을 받지 못했습니다.', { code: 'network' }))
  }

  signal.addEventListener('abort', finish, { once: true })
  socket.on('error', finish)
  socket.on('close', finish)
  socket.on('open', () => send({ msg: 'connect', version: '1', support: ['1'] }))
  socket.on('pong', () => { alive = true })
  socket.on('message', (data, binary) => {
    if (state === 'closed' || binary) return
    alive = true
    let frame
    try { frame = JSON.parse(data.toString('utf8')) } catch { return }
    if (frame?.msg === 'ping') {
      send({ msg: 'pong', ...(typeof frame.id === 'string' && { id: frame.id }) })
      return
    }
    if (frame?.msg === 'failed') return finish()
    if (state === 'connecting' && frame?.msg === 'connected') {
      state = 'authenticating'
      send({ msg: 'method', method: 'login', id: LOGIN_ID, params: [{ resume: token }] })
      return
    }
    if (state === 'authenticating' && frame?.msg === 'result' && frame.id === LOGIN_ID) {
      if (frame.error || frame.result?.id !== userId) return finish()
      state = 'subscribing'
      for (const { id, name, eventName } of streams) send({ msg: 'sub', id, name, params: [eventName, false] })
      return
    }
    if (state !== 'subscribing' && state !== 'ready') return
    if (frame?.msg === 'result') {
      settleMethod(frame.id, frame)
      return
    }
    if (frame?.msg === 'nosub' && streams.some(stream => !stream.optional && stream.id === frame.id)) return finish()
    if (state === 'subscribing' && frame?.msg === 'ready' && Array.isArray(frame.subs)) {
      for (const id of frame.subs) pending.delete(id)
      if (!pending.size) {
        state = 'ready'
        clearTimeout(startup)
        heartbeat = setInterval(() => {
          if (!alive || socket.readyState !== WebSocket.OPEN) return finish()
          alive = false
          socket.ping()
        }, HEARTBEAT_MS)
        heartbeat.unref?.()
        onReady()
      }
    }
    if (frame?.msg !== 'changed' && frame?.msg !== 'added') return
    const event = frame.fields
    if (!Array.isArray(event?.args)) return
    streams.find(stream => stream.name === frame.collection && stream.eventName === event.eventName)?.receive(event.args)
  })
  return (method, params, confirmed = false) => {
    if (state !== 'ready' || socket.readyState !== WebSocket.OPEN) return null
    const id = 'method-' + ++methodId
    const frame = { msg: 'method', id, method, params }
    if (!confirmed) {
      send(frame)
      return true
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => settleMethod(id), METHOD_TIMEOUT_MS)
      timer.unref?.()
      methods.set(id, { resolve, reject, timer })
      socket.send(JSON.stringify(frame), error => { if (error) settleMethod(id) })
    })
  }
}

function openRocketChatRoomStream({ roomId, onChange, onActivity, ...options }) {
  if (!isRocketChatId(roomId)) return options.onClose()
  const streams = [
    { id: 'messages', name: 'stream-room-messages', eventName: roomId, receive: ([raw]) => {
      if (isRocketChatId(raw?._id) && raw.rid === roomId && rocketChatTime(raw.ts)) onChange({ raw })
    } },
    { id: 'deletions', name: 'stream-notify-room', eventName: roomId + '/deleteMessage', receive: ([raw]) => {
      if (isRocketChatId(raw?._id) && (raw.rid === undefined || raw.rid === roomId)) onChange({ deleted: raw._id })
    } }
  ]
  if (onActivity) {
    streams.push(
      { id: 'activity', name: 'stream-notify-room', eventName: roomId + '/user-activity', optional: true,
        receive: ([username, activities]) => {
          if (Array.isArray(activities)) onActivity(username, activities.includes('user-typing') || activities.includes('typing'))
        } },
      { id: 'typing', name: 'stream-notify-room', eventName: roomId + '/typing', optional: true,
        receive: ([username, typing]) => { if (typeof typing === 'boolean') onActivity(username, typing) } }
    )
  }
  const call = openRocketChatStream({ ...options, streams })
  return {
    setTyping: (username, typing) => call?.('stream-notify-room', [roomId + '/user-activity', username, typing ? ['user-typing'] : [], {}]),
    sendMessage: message => call?.('sendMessage', [{ ...message, rid: roomId }, []], true)
  }
}

function openRocketChatAccountStream({ userId, onEvent, ...options }) {
  openRocketChatStream({ ...options, userId, streams: [
    ...['subscriptions-changed', 'rooms-changed'].map(id => ({
      id, name: 'stream-notify-user', eventName: userId + '/' + id,
      receive: args => onEvent(id, args)
    })),
    { id: 'user-status', name: 'stream-notify-logged', eventName: 'user-status', optional: true,
      receive: args => onEvent('user-status', args) }
  ] })
}

module.exports = { openRocketChatRoomStream, openRocketChatAccountStream }
