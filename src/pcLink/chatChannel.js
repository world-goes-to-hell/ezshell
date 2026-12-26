// `ezshell-chat <shell id>`: one agent chat of this PC carried to a linked PC, as JSON lines both
// ways. Everything goes through the agent bridge (src/remoteAccess/agentBridge.js): a linked PC can
// send a line (with pictures), pick a numbered choice, answer Claude's question screen and stop a turn.
// It never types into a shell.
const { readJsonLines } = require('./lines.js')

// One line may carry a picture (10MB, as base64)
const MAX_MESSAGE_CHARS = 15 * 1024 * 1024
const MAX_BACKLOG = 8 * 1024 * 1024
// Only Antigravity's frames carry a status: for the others it is read off the agent list, as a phone does
const STATUS_POLL_MS = 500

/**
 * Serves one chat on an accepted channel.
 * @returns {() => void} stops following (the channel closed or the PC was removed)
 */
function serveChat({ channel, socket, bridge, viewer, shellId, isAllowed, take = () => true, log = () => {} }) {
  let isOpen = true
  const send = (message) => {
    // A PC that stopped reading: cut its view rather than hold the conversation in memory
    if (channel.writableLength > MAX_BACKLOG) return channel.close()
    // ssh2 takes writes while the SSH window is open, however much the socket still holds
    if (socket?.writableLength > MAX_BACKLOG) return socket.destroy()
    channel.write(`${JSON.stringify(message)}\n`)
  }
  let status = null
  let timer = null
  const currentStatus = () => bridge.list().find((agent) => agent.shellId === shellId)?.status ?? null
  const finish = () => {
    if (!isOpen) return
    isOpen = false
    clearInterval(timer)
    bridge.close(viewer, shellId)
  }
  const end = (error) => {
    send({ type: 'closed', error })
    channel.exit(0)
    channel.end()
    finish()
  }

  const actions = {
    send: (message) => bridge.send(viewer, shellId, message.text, ...(message.imageIds === undefined ? [] : [message.imageIds])),
    image: (message) => bridge.attachImage(viewer, shellId, typeof message.data === 'string' ? Buffer.from(message.data, 'base64') : null),
    answer: (message) => bridge.answer(viewer, shellId, message.key, message.signature),
    questions: (message) => bridge.answerQuestions(viewer, shellId, message.itemId, message.answers),
    interrupt: () => bridge.interrupt(viewer, shellId),
    older: () => bridge.older(viewer, shellId)
  }

  async function act(message) {
    if (!isAllowed()) return channel.close()
    if (!Number.isInteger(message.id)) return undefined
    if (!take()) return send({ type: 'result', id: message.id, ok: false, error: '요청이 너무 잦습니다. 잠시 뒤에 다시 해 주세요.' })
    const run = Object.hasOwn(actions, message.action) ? actions[message.action] : null
    let result
    try {
      result = run ? await run(message) : { ok: false, error: '할 수 없는 동작입니다.' }
    } catch {
      result = { ok: false, error: '요청을 처리하지 못했습니다.' }
    }
    // What was done and how much, never the text
    if (run && message.action !== 'older') {
      const size = typeof message.text === 'string' ? { chars: message.text.length } : typeof message.data === 'string' ? { chars: message.data.length } : {}
      log(`chat-${message.action}`, { ok: result.ok === true, ...size })
    }
    if (isOpen) send({ type: 'result', id: message.id, ok: result.ok === true, error: result.error, reason: result.reason, imageId: result.imageId })
    return undefined
  }

  readJsonLines(channel, MAX_MESSAGE_CHARS, (message) => void act(message), () => channel.close())
  channel.on('close', finish)

  const onFrame = (frame) => {
    if (!isOpen || !isAllowed()) return
    status = currentStatus()
    send({ type: 'frame', frame: { ...frame, status } })
  }
  const opened = bridge.open(viewer, shellId, onFrame, end)
  if (!opened.ok) {
    end(opened.error)
    return finish
  }
  timer = setInterval(() => {
    if (!isAllowed()) return
    const now = currentStatus()
    if (now === status) return
    status = now
    send({ type: 'frame', frame: { status } })
  }, STATUS_POLL_MS)
  timer.unref?.()
  return finish
}

module.exports = { serveChat }
