// @vitest-environment node
import http from 'node:http'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import { expect, it, vi } from 'vitest'
import { openRocketChatRoomStream } from './realtime.js'

const roomId = 'room1'
const userId = 'user1'
const token = 'fixture-token'

it('authenticates the configured account and accepts only events for the subscribed room', async () => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await once(server, 'listening')
  const controller = new AbortController()
  const frames = []
  const changes = []
  const onClose = vi.fn()
  let connection
  server.on('connection', (socket, request) => {
    connection = socket
    frames.push(request.url)
    const send = frame => socket.send(JSON.stringify(frame))
    socket.on('message', data => {
      const frame = JSON.parse(data)
      frames.push(frame)
      if (frame.msg === 'connect') send({ msg: 'connected' })
      if (frame.msg === 'method') send({ msg: 'result', id: frame.id, result: { id: userId } })
      if (frame.msg === 'sub') send({ msg: 'ready', subs: [frame.id] })
    })
  })
  try {
    await new Promise(onReady => openRocketChatRoomStream({
      baseUrl: `http://127.0.0.1:${server.address().port}/chat`, userId, token, roomId,
      signal: controller.signal, onReady, onChange: change => changes.push(change), onClose
    }))
    expect(frames).toEqual([
      '/chat/websocket',
      { msg: 'connect', version: '1', support: ['1'] },
      { msg: 'method', method: 'login', id: 'login', params: [{ resume: token }] },
      { msg: 'sub', id: 'messages', name: 'stream-room-messages', params: [roomId, false] },
      { msg: 'sub', id: 'deletions', name: 'stream-notify-room', params: [roomId + '/deleteMessage', false] }
    ])
    const row = { _id: 'row1', rid: roomId, ts: { $date: Date.now() } }
    const emit = (collection, eventName, value) => connection.send(JSON.stringify({
      msg: 'changed', collection, fields: { eventName, args: [value] }
    }))
    connection.send(JSON.stringify({ msg: 'ping', id: 'check' }))
    emit('stream-room-messages', 'room2', row)
    emit('stream-room-messages', roomId, { ...row, rid: 'room2' })
    emit('stream-room-messages', roomId, row)
    emit('stream-notify-room', roomId + '/deleteMessage', { _id: row._id })
    await vi.waitFor(() => expect(changes).toHaveLength(2))
    expect(changes).toEqual([{ raw: row }, { deleted: row._id }])
    expect(frames.at(-1)).toEqual({ msg: 'pong', id: 'check' })
    const closed = once(connection, 'close')
    controller.abort()
    await closed
    expect(onClose).not.toHaveBeenCalled()
  } finally {
    controller.abort()
    await new Promise(resolve => server.close(resolve))
  }
})

it('rejects a WebSocket redirect before sending credentials', async () => {
  const reached = vi.fn()
  const target = http.createServer((_request, response) => { reached(); response.end() })
  const source = http.createServer((_request, response) => {
    response.writeHead(302, { Location: `http://127.0.0.1:${target.address().port}/websocket` })
    response.end()
  })
  const run = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  await Promise.all([run(source), run(target)])
  const controller = new AbortController()
  const onReady = vi.fn()
  try {
    await new Promise(onClose => openRocketChatRoomStream({
      baseUrl: `http://127.0.0.1:${source.address().port}`, userId, token, roomId,
      signal: controller.signal, onReady, onChange: () => {}, onClose
    }))
    expect(onReady).not.toHaveBeenCalled()
    expect(reached).not.toHaveBeenCalled()
  } finally {
    controller.abort()
    await Promise.all([source, target].map(server => new Promise(resolve => server.close(resolve))))
  }
})
