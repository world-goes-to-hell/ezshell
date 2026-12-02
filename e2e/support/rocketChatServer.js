const http = require('node:http')

function startRocketChatServer() {
  const token = 'fixture-rocket-token'
  const calls = { me: 0, rooms: 0, history: 0, redirected: 0, stalled: 0, aborted: 0, writes: 0, lookups: 0, downloads: [] }
  const attachment = Buffer.from([0xff, 0x00, 0xc3, 0x0a, 0x7f])
  const files = new Map([
    ['/file-upload/fixturefile/%EC%83%81%ED%83%9C%ED%91%9C.bin', attachment],
    ['/file-upload/secondfile/notes.txt', Buffer.from('second attachment')]
  ])
  const posted = new Map()
  const start = Date.parse('2026-12-01T01:00:00.000Z')
  const dmStart = Date.parse('2026-11-30T14:30:00.000Z')
  const recentText = {
    52: '배포 전에 주문 목록 화면을 한 번 확인해 줄 수 있을까요?',
    53: '어떤 조건에서 증상이 나타나는지 알려주세요.',
    54: '프로젝트를 바꾼 다음 주문 목록에 들어가면 로딩이 계속됩니다.',
    55: '확인해 볼게요. 테스트 계정에서도 같은 증상인가요?',
    56: '네. 로그에는 응답을 기다리는 상태만 남습니다.\n화면을 다시 열어도 같은 증상이에요.',
    58: '설정 화면에서 재현했습니다.',
    59: '서비스 오류를 확인해 주세요. password: fixture-private'
  }
  const messages = Array.from({ length: 60 }, (_, index) => ({
    _id: 'message' + index, rid: 'room1',
    ts: new Date(dmStart + index * 60_000).toISOString(),
    msg: recentText[index] ?? '테스트 메시지 ' + index,
    u: index % 2 ? { username: 'hana', name: '하나' } : { username: 'duri', name: '두리' },
    ...(index === 57 && { t: 'uj', msg: '시스템 가입 기록' }),
    ...(index === 59 && { tmid: 'message56', attachments: [...files].map(([link, data]) => ({
      title: link.includes('/fixturefile/') ? '상태표' : 'notes.txt',
      title_link: link, size: data.length
    })),
      reactions: { ':thumbsup:': { usernames: ['hana'] } } })
  }))
  const discussion = Array.from({ length: 525 }, (_, index) => ({
    _id: 'discussionMsg' + index, rid: 'discussion1',
    // More than one page shares the boundary timestamp.
    ts: new Date(start).toISOString(),
    msg: '토론 메시지 ' + index,
    u: { username: 'hana', name: '하나' }
  }))
  const findMessage = id => posted.get(id) ?? messages.find(message => message._id === id) ?? discussion.find(message => message._id === id)
  return new Promise(resolve => {
    const server = http.createServer(async (request, response) => {
      const url = new URL(request.url, 'http://127.0.0.1')
      const json = (data, status = 200) => {
        response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify(data))
      }
      if (url.pathname === '/redirect-target') {
        calls.redirected++
        return json({ _id: 'user1', username: 'fixture-account' })
      }
      if (request.headers['x-user-id'] !== 'user1' || request.headers['x-auth-token'] !== token) {
        return json({ success: false }, 401)
      }
      if (request.method === 'GET' && files.has(url.pathname)) {
        const data = files.get(url.pathname)
        calls.downloads.push(url.pathname.split('/')[2])
        response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': data.length })
        return response.end(data)
      }
      if (request.method !== 'GET') {
        calls.writes++
        if (request.method !== 'POST') return json({ success: false }, 405)
        const chunks = []
        for await (const chunk of request) chunks.push(chunk)
        const body = JSON.parse(Buffer.concat(chunks))
        if (url.pathname === '/api/v1/chat.react') {
          const { messageId, emoji, shouldReact } = body
          const message = findMessage(messageId)
          if (!message || typeof shouldReact !== 'boolean' || ![':thumbsup:', ':rocket:', ':tada:'].includes(emoji)) {
            return json({ success: false }, 400)
          }
          message.reactions ??= {}
          const usernames = new Set(message.reactions[emoji]?.usernames ?? [])
          if (shouldReact) usernames.add('fixture-account')
          else usernames.delete('fixture-account')
          if (usernames.size) message.reactions[emoji] = { usernames: [...usernames] }
          else delete message.reactions[emoji]
          return json({ success: true })
        }
        if (url.pathname !== '/api/v1/chat.sendMessage') return json({ success: false }, 405)
        const { message, previewUrls } = body
        if (message.msg === '전송 거부 테스트') return json({ success: false, errorType: 'error-not-allowed' }, 403)
        if (!/^[a-f0-9]{32}$/.test(message._id) || !['room1', 'channel1', 'discussion1'].includes(message.rid) ||
          !Array.isArray(previewUrls) || previewUrls.length || posted.has(message._id)) return json({ success: false }, 400)
        if (message.tmid && findMessage(message.tmid)?.rid !== message.rid) return json({ success: false }, 400)
        const saved = { ...message, ts: new Date().toISOString(), u: { _id: 'user1', username: 'fixture-account', name: '테스트 계정' } }
        posted.set(saved._id, saved)
        if (message.msg === '전송 응답 유실 테스트') return request.socket.destroy()
        return json({ success: true, message: saved })
      }
      if (url.pathname === '/api/v1/chat.getMessage') {
        calls.lookups++
        const message = findMessage(url.searchParams.get('msgId'))
        return message ? json({ success: true, message }) : json({ success: false }, 404)
      }
      if (url.pathname === '/redirect/api/v1/me') {
        response.writeHead(302, { location: '/redirect-target' })
        return response.end()
      }
      if (url.pathname === '/timeout/api/v1/me') {
        calls.stalled++
        response.once('close', () => { calls.aborted++ })
        return
      }
      if (url.pathname === '/api/v1/me') {
        calls.me++
        return json({ _id: 'user1', username: 'fixture-account' })
      }
      if (url.pathname === '/api/v1/subscriptions.get') {
        calls.rooms++
        return json({ update: [
          { rid: 'channel1', t: 'c', name: '일반', _updatedAt: '2026-12-01T09:00:00.000Z', unread: 0 },
          { rid: 'discussion1', t: 'p', prid: 'channel1', fname: '검토 토론', _updatedAt: '2026-12-01T09:00:00.000Z', open: false, unread: 0 },
          { rid: 'room1', t: 'd', name: 'hana', fname: '하나', unread: 2, userMentions: 1 },
          { rid: 'channel2', t: 'c', name: '자료', unread: 0 },
          { rid: 'discussion2', t: 'p', prid: 'channel1', fname: '추가 토론', unread: 0 },
          { rid: 'room2', t: 'd', name: 'two', fname: '둘', unread: 0 }
        ] })
      }
      const roomId = url.searchParams.get('roomId')
      const history = url.pathname === '/api/v1/im.history' && roomId === 'room1' ? messages
        : url.pathname === '/api/v1/groups.history' && roomId === 'discussion1' ? discussion
        : url.pathname === '/api/v1/channels.history' && roomId === 'channel1' ? [] : null
      if (history) {
        calls.history++
        const latest = url.searchParams.get('latest')
        const inclusive = url.searchParams.get('inclusive') === 'true'
        const offset = Number(url.searchParams.get('offset'))
        const count = Number(url.searchParams.get('count'))
        const replies = [...posted.values()].filter(message => message.rid === roomId)
        return json({ messages: [...history, ...replies].filter(message => (!latest || message.ts < latest || (inclusive && message.ts === latest)) &&
          (!message.tmid || url.searchParams.get('showThreadMessages') === 'true')).reverse().slice(offset, offset + count) })
      }
      return json({ success: false }, 404)
    })
    server.listen(0, '127.0.0.1', () => resolve({
      baseUrl: 'http://127.0.0.1:' + server.address().port, token, calls, posted, findMessage, attachment,
      close: () => new Promise(resolveClose => { server.close(resolveClose); server.closeAllConnections() })
    }))
  })
}

module.exports = { startRocketChatServer }
