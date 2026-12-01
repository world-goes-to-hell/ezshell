const http = require('node:http')

function startRocketChatServer() {
  const token = 'fixture-rocket-token'
  const calls = { me: 0, rooms: 0, history: 0, redirected: 0, stalled: 0, aborted: 0, writes: 0 }
  const start = Date.parse('2026-12-01T01:00:00.000Z')
  const messages = Array.from({ length: 60 }, (_, index) => ({
    _id: 'message' + index,
    ts: new Date(start + index * 60_000).toISOString(),
    msg: index === 59 ? '서비스 오류를 확인해 주세요. password: fixture-private'
      : index === 58 ? '설정 화면에서 재현했습니다.' : '테스트 메시지 ' + index,
    u: index % 2 ? { username: 'hana', name: '하나' } : { username: 'duri', name: '두리' },
    ...(index === 57 && { t: 'uj', msg: '시스템 가입 기록' }),
    ...(index === 59 && { tmid: 'message56', attachments: [{ title: '상태표', title_link: '/fixture-attachment' }] })
  }))
  return new Promise(resolve => {
    const server = http.createServer((request, response) => {
      const url = new URL(request.url, 'http://127.0.0.1')
      const json = (data, status = 200) => {
        response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify(data))
      }
      if (request.method !== 'GET') {
        calls.writes++
        return json({ success: false }, 405)
      }
      if (url.pathname === '/redirect-target') {
        calls.redirected++
        return json({ _id: 'user1', username: 'fixture-account' })
      }
      if (request.headers['x-user-id'] !== 'user1' || request.headers['x-auth-token'] !== token) {
        return json({ success: false }, 401)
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
          { rid: 'channel1', t: 'c', name: '일반', unread: 0 },
          { rid: 'room1', t: 'd', name: 'hana', fname: '하나', unread: 2, userMentions: 1 }
        ] })
      }
      if (url.pathname === '/api/v1/im.history' && url.searchParams.get('roomId') === 'room1') {
        calls.history++
        const latest = url.searchParams.get('latest')
        const count = Number(url.searchParams.get('count'))
        return json({ messages: messages.filter(message => !latest || message.ts < latest).reverse().slice(0, count) })
      }
      return json({ success: false }, 404)
    })
    server.listen(0, '127.0.0.1', () => resolve({
      baseUrl: 'http://127.0.0.1:' + server.address().port, token, calls,
      close: () => new Promise(resolveClose => { server.close(resolveClose); server.closeAllConnections() })
    }))
  })
}

module.exports = { startRocketChatServer }
