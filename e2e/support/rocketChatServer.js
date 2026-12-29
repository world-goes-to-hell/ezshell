const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { WebSocket, WebSocketServer } = require('ws')
const { workbook } = require('./documentFixture')

function samplePdf() {
  const content = 'BT /F1 20 Tf 36 160 Td (Rocket.Chat PDF preview) Tj ET\n'
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 340 230]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>',
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
    `<</Length ${content.length}>>\nstream\n${content}endstream`
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = String(pdf.length).padStart(10, '0')
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
    return `${offset} 00000 n \n`
  })
  return Buffer.from(`${pdf}xref\n0 6\n0000000000 65535 f \n${offsets.join('')}trailer\n<</Root 1 0 R/Size 6>>\nstartxref\n${pdf.length}\n%%EOF\n`)
}

function startRocketChatServer() {
  const token = 'fixture-rocket-token'
  const calls = { me: 0, rooms: 0, history: 0, threads: [], searches: 0, redirected: 0, stalled: 0, aborted: 0, writes: 0, lookups: 0, downloads: [],
    sync: 0, syncLimited: 0, sendLimited: 0, socketSends: 0, socketReady: 0, accountReady: 0, reads: [], typing: [], changes: [], directRooms: [], avatars: [] }
  const attachment = Buffer.from([0xff, 0x00, 0xc3, 0x0a, 0x7f])
  const incomingImage = fs.readFileSync(path.join(__dirname, '../../assets/icon.png'))
  const thumbnail = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const incomingImageUrl = '/file-upload/receivedImage/screenshot.png'
  const thumbnailUrl = '/file-upload/receivedThumb/small.png'
  const incomingPdf = samplePdf()
  const incomingPdfUrl = '/file-upload/receivedPdf/report.pdf'
  const incomingWorkbook = workbook()
  const incomingWorkbookUrl = '/file-upload/receivedWorkbook/report.xlsx'
  const incomingMailUrl = '/file-upload/receivedMail/message.eml'
  const incomingMail = Buffer.from(`From: Test Sender <sender@example.invalid>\r\nSubject: =?UTF-8?B?${Buffer.from('받은 메일').toString('base64')}?=\r\n` +
    'Content-Type: text/html; charset=UTF-8\r\n\r\n<p>공유 메일 본문</p><script>untrusted()</script>')
  const files = new Map([
    ['/file-upload/fixturefile/%EC%83%81%ED%83%9C%ED%91%9C.bin', attachment],
    ['/file-upload/secondfile/notes.txt', Buffer.from('기관연계 쿼리 요청\n<query>SELECT 1;</query>')]
  ])
  const posted = new Map()
  const deleted = []
  let limitNextSend = false
  let limitNextSync = false
  let syncResetAt = 0
  const subscriptions = new Map()
  const roomStreams = new Set()
  const accountStreams = new Set()
  let accountOffline = false
  const rooms = [
    { rid: 'channel1', t: 'c', name: '일반', _updatedAt: '2026-12-01T09:00:00.000Z', unread: 0 },
    { rid: 'discussion1', t: 'p', prid: 'channel1', fname: '검토 토론', _updatedAt: '2026-12-01T09:00:00.000Z', open: false, unread: 0 },
    { rid: 'room1', t: 'd', name: 'hana', fname: '하나', unread: 2, userMentions: 1 },
    { rid: 'channel2', t: 'c', name: '자료', unread: 0 },
    { rid: 'discussion2', t: 'p', prid: 'channel1', fname: '추가 토론', unread: 0 },
    { rid: 'room2', t: 'd', name: 'two', fname: '둘', unread: 0 }
  ]
  const mentionMembers = [
    { _id: 'user1', username: 'fixture-account', name: '나' },
    { _id: 'user2', username: 'hana', name: '하나' },
    { _id: 'user3', username: 'duri', name: '두리' }
  ]
  const emit = (collection, eventName, ...args) => {
    for (const [socket, events] of subscriptions) {
      if (events.has(eventName) && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ msg: 'changed', collection, id: 'id', fields: { eventName, args } }))
      }
    }
  }
  const streamMessage = message => ({
    ...message, ts: { $date: Date.parse(message.ts) }, _updatedAt: { $date: Date.parse(message._updatedAt) }
  })
  const uploads = new Map()
  let rejectUploadName = ''
  const emitMessage = message => emit('stream-room-messages', message.rid, streamMessage(message))
  const updateSubscription = (id, fields) => {
    const data = Object.assign(rooms.find(room => room.rid === id), fields, { _updatedAt: new Date().toISOString() })
    emit('stream-notify-user', 'user1/subscriptions-changed', 'updated', data)
  }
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
    u: index === 54 ? { _id: 'user1', username: 'fixture-account', name: '테스트 계정' }
      : index % 2 ? { username: 'hana', name: '하나' } : { username: 'duri', name: '두리' },
    ...(index === 57 && { t: 'uj', msg: '시스템 가입 기록' }),
    ...(index === 56 && { tcount: 1 }),
    ...(index === 58 && { attachments: [
      { title: '받은 화면.png', title_link: incomingImageUrl, image_url: thumbnailUrl },
      { title: '받은 문서.pdf', title_link: incomingPdfUrl },
      { title: '받은 표.xlsx', title_link: incomingWorkbookUrl },
      { title: '받은 메일.eml', title_link: incomingMailUrl }
    ] }),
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
  const saveMessage = (message, previewUrls) => {
    if (message?.msg === '전송 거부 테스트') return { error: 'error-not-allowed', status: 403 }
    if (!/^[a-f0-9]{32}$/.test(message?._id) || !['room1', 'channel1', 'discussion1'].includes(message.rid) ||
      !Array.isArray(previewUrls) || previewUrls.length || posted.has(message._id) ||
      (message.tmid && findMessage(message.tmid)?.rid !== message.rid)) return { error: 'error-invalid-message', status: 400 }
    const timestamp = new Date().toISOString()
    const saved = { ...message, ts: timestamp, _updatedAt: timestamp, u: { _id: 'user1', username: 'fixture-account', name: '테스트 계정' } }
    const reference = /^\[ \]\((https?:\/\/[^\s)]+\?msg=([\w-]+))\)\n/.exec(message.msg)
    const quote = reference && findMessage(reference[2])
    if (quote?.rid === message.rid) saved.attachments = [{ message_link: reference[1], author_name: quote.u.name, text: quote.msg }]
    if (message.msg.includes('@hana')) saved.mentions = [mentionMembers[1]]
    posted.set(saved._id, saved)
    return { message: saved }
  }
  const addIncoming = (id, msg, { roomId = 'room1', username = 'hana', name = '하나', threadId, mentions } = {}) => {
    const timestamp = new Date().toISOString()
    const message = { _id: id, rid: roomId, msg, ts: timestamp, _updatedAt: timestamp, u: { username, name },
      ...(threadId && { tmid: threadId }), ...(mentions && { mentions }) }
    if (roomId === 'room1') messages.push(message)
    else posted.set(id, message)
    emitMessage(message)
  }
  const editIncoming = (id, msg) => {
    const message = Object.assign(findMessage(id), { msg, _updatedAt: new Date().toISOString() })
    emitMessage(message)
  }
  const deleteIncoming = id => {
    const message = findMessage(id)
    if (!message) return
    if (!posted.delete(id)) {
      const list = message.rid === 'discussion1' ? discussion : messages
      list.splice(list.indexOf(message), 1)
    }
    deleted.push({ _id: id, rid: message.rid, _deletedAt: new Date().toISOString() })
    emit('stream-notify-room', message.rid + '/deleteMessage', { _id: id })
  }
  return new Promise(resolve => {
    const server = http.createServer(async (request, response) => {
      const url = new URL(request.url, 'http://127.0.0.1')
      const json = (data, status = 200, headers = {}) => {
        response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers })
        response.end(JSON.stringify(data))
      }
      if (url.pathname === '/redirect-target') {
        calls.redirected++
        return json({ _id: 'user1', username: 'fixture-account' })
      }
      if (request.headers['x-user-id'] !== 'user1' || request.headers['x-auth-token'] !== token) {
        return json({ success: false }, 401)
      }
      if (request.method === 'GET' && url.pathname.startsWith('/avatar/')) {
        calls.avatars.push(url.pathname)
        // newer servers read only the cookies here and hand everyone else a placeholder
        if (request.headers.cookie === 'rc_uid=user1; rc_token=' + token && ['/avatar/hana', '/avatar/duri', '/avatar/room/channel1'].includes(url.pathname)) {
          response.writeHead(200, { 'content-type': 'image/png', 'content-length': incomingImage.length })
          return response.end(incomingImage)
        }
        response.writeHead(200, { 'content-type': 'image/svg+xml' })
        return response.end('<svg xmlns="http://www.w3.org/2000/svg"/>')
      }
      if (request.method === 'GET' && url.pathname === incomingImageUrl) {
        response.writeHead(200, { 'content-type': 'image/png', 'content-length': incomingImage.length })
        return response.end(incomingImage)
      }
      if (request.method === 'GET' && url.pathname === thumbnailUrl) {
        response.writeHead(200, { 'content-type': 'image/png', 'content-length': thumbnail.length })
        return response.end(thumbnail)
      }
      if (request.method === 'GET' && url.pathname === incomingPdfUrl) {
        response.writeHead(200, { 'content-type': 'application/pdf', 'content-length': incomingPdf.length })
        return response.end(incomingPdf)
      }
      if (request.method === 'GET' && url.pathname === incomingWorkbookUrl) {
        response.writeHead(200, { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'content-length': incomingWorkbook.length })
        return response.end(incomingWorkbook)
      }
      if (request.method === 'GET' && url.pathname === incomingMailUrl) {
        response.writeHead(200, { 'content-type': 'message/rfc822', 'content-length': incomingMail.length })
        return response.end(incomingMail)
      }
      if (request.method === 'GET' && files.has(url.pathname)) {
        const data = files.get(url.pathname)
        calls.downloads.push(url.pathname.split('/')[2])
        response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': data.length })
        return response.end(data)
      }
      if (request.method !== 'GET') {
        if (request.method !== 'POST') return json({ success: false }, 405)
        const chunks = []
        for await (const chunk of request) chunks.push(chunk)
        const bytes = Buffer.concat(chunks)
        const upload = /^\/api\/v1\/rooms\.media\/(room1|channel1|discussion1)$/.exec(url.pathname)
        if (upload) {
          try {
            const form = await new Response(bytes, { headers: { 'Content-Type': request.headers['content-type'] } }).formData()
            const file = form.get('file')
            if (!file || typeof file === 'string') return json({ success: false }, 400)
            const id = 'upload' + (uploads.size + 1)
            uploads.set(id, { roomId: upload[1], name: file.name, type: file.type, data: Buffer.from(await file.arrayBuffer()) })
            return json({ success: true, file: { _id: id, url: '/file-upload/' + id + '/' + encodeURIComponent(file.name) } })
          } catch {
            return json({ success: false }, 400)
          }
        }
        const body = JSON.parse(bytes)
        if (url.pathname === '/api/v1/im.create') {
          const { username } = body
          if (!['hana', 'duri'].includes(username)) return json({ success: false, errorType: 'error-invalid-user' }, 400)
          const rid = username === 'hana' ? 'room1' : 'dmDuri'
          if (!rooms.some(room => room.rid === rid)) rooms.push({ rid, t: 'd', name: username, fname: '두리', unread: 0 })
          calls.directRooms.push(username)
          return json({ success: true, room: { _id: rid, rid, t: 'd', usernames: ['fixture-account', username] } })
        }
        const confirm = /^\/api\/v1\/rooms\.mediaConfirm\/([^/]+)\/([^/]+)$/.exec(url.pathname)
        if (confirm) {
          const [, roomId, fileId] = confirm
          const uploaded = uploads.get(fileId)
          if (!uploaded || uploaded.roomId !== roomId || (body.tmid && findMessage(body.tmid)?.rid !== roomId)) {
            return json({ success: false }, 400)
          }
          if (uploaded.name === rejectUploadName) {
            rejectUploadName = ''
            return json({ success: false, errorType: 'error-invalid-file-type' }, 415)
          }
          const link = '/file-upload/' + fileId + '/' + encodeURIComponent(uploaded.name)
          const saved = {
            _id: 'filemessage' + posted.size, rid: roomId, msg: body.msg ?? '', ts: new Date().toISOString(),
            u: { _id: 'user1', username: 'fixture-account', name: '테스트 계정' },
            file: { _id: fileId, name: uploaded.name, type: uploaded.type },
            attachments: [{ title: uploaded.name, title_link: link, ...(uploaded.type.startsWith('image/') && { image_url: link }) }],
            ...(body.tmid && { tmid: body.tmid })
          }
          saved._updatedAt = saved.ts
          posted.set(saved._id, saved)
          emitMessage(saved)
          return json({ success: true, message: saved })
        }
        if (url.pathname === '/api/v1/subscriptions.read') {
          const room = rooms.find(item => item.rid === body.rid)
          if (!room || typeof body.readThreads !== 'boolean') return json({ success: false }, 400)
          const tunread = body.readThreads ? [] : room.tunread
          const alert = Boolean(room.alert && tunread?.length)
          calls.reads.push(body.rid)
          updateSubscription(body.rid, { unread: 0, userMentions: 0, groupMentions: 0, alert, tunread, ls: new Date().toISOString() })
          return json({ success: true })
        }
        calls.writes++
        if (url.pathname === '/api/v1/chat.update' || url.pathname === '/api/v1/chat.delete') {
          const message = findMessage(body.msgId)
          if (message?.rid !== body.roomId || message?.u?._id !== 'user1') return json({ success: false, errorType: 'error-action-not-allowed' }, 403)
          calls.changes.push({ path: url.pathname, ...body })
          if (url.pathname.endsWith('chat.update')) {
            if (body.text === '수정 제한 시험') return json({ success: false, errorType: 'error-message-editing-blocked' }, 400)
            editIncoming(body.msgId, body.text)
            return json({ success: true, message })
          }
          deleteIncoming(body.msgId)
          return json({ success: true, _id: body.msgId })
        }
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
          message._updatedAt = new Date().toISOString()
          emitMessage(message)
          return json({ success: true })
        }
        if (url.pathname !== '/api/v1/chat.sendMessage') return json({ success: false }, 405)
        if (limitNextSend) {
          limitNextSend = false
          calls.sendLimited++
          return json({ success: false }, 429, { 'X-RateLimit-Reset': String(Date.now() + 1800) })
        }
        const result = saveMessage(body.message, body.previewUrls)
        if (result.error) return json({ success: false, errorType: result.error }, result.status)
        emitMessage(result.message)
        if (body.message.msg === '전송 응답 유실 테스트') {
          // the message is stored, but the answer breaks off half way
          response.writeHead(200, { 'content-type': 'application/json', 'content-length': 100 })
          return response.write('{', () => response.socket.destroy())
        }
        return json({ success: true, message: result.message })
      }
      if (url.pathname === '/api/v1/chat.getMessage') {
        calls.lookups++
        const message = findMessage(url.searchParams.get('msgId'))
        return message ? json({ success: true, message }) : json({ success: false }, 404)
      }
      if (url.pathname === '/api/v1/chat.getThreadMessages') {
        const tmid = url.searchParams.get('tmid')
        const offset = Number(url.searchParams.get('offset'))
        const count = Number(url.searchParams.get('count'))
        calls.threads.push({ tmid, offset, count })
        const root = findMessage(tmid)
        if (!root || root.tmid) return json({ success: false }, 400)
        const replies = [...messages, ...discussion, ...posted.values()].filter(message => message.tmid === tmid)
          .sort((a, b) => b.ts.localeCompare(a.ts) || b._id.localeCompare(a._id))
        return json({ success: true, messages: replies.slice(offset, offset + count), offset, total: replies.length })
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
        return json({ _id: 'user1', username: 'fixture-account', name: '테스트 계정' })
      }
      if (url.pathname === '/api/v1/settings.public') {
        return json({ success: true, settings: url.searchParams.get('_id') === 'UI_Use_Real_Name'
          ? [{ _id: 'UI_Use_Real_Name', value: true }] : [] })
      }
      if (url.pathname === '/api/v1/subscriptions.get') {
        calls.rooms++
        return json({ update: rooms })
      }
      const roomId = url.searchParams.get('roomId')
      if (['/api/v1/channels.members', '/api/v1/groups.members', '/api/v1/im.members'].includes(url.pathname)) {
        if (!rooms.some(room => room.rid === roomId)) return json({ success: false }, 404)
        const filter = (url.searchParams.get('filter') || '').toLowerCase()
        return json({ success: true, members: mentionMembers.filter(member =>
          member.username.includes(filter) || member.name.includes(filter)) })
      }
      if (url.pathname === '/api/v1/chat.search') {
        calls.searches++
        const term = url.searchParams.get('searchText')?.toLowerCase()
        if (!term || !rooms.some(room => room.rid === roomId)) return json({ success: false }, 400)
        const offset = Number(url.searchParams.get('offset'))
        const count = Number(url.searchParams.get('count'))
        return json({ success: true, messages: [...messages, ...discussion, ...posted.values()]
          .filter(message => message.rid === roomId && message.msg.toLowerCase().includes(term)).reverse().slice(offset, offset + count) })
      }
      if (url.pathname === '/api/v1/chat.syncMessages') {
        calls.sync++
        if (limitNextSync) {
          limitNextSync = false
          syncResetAt = Date.now() + 1500
        }
        if (Date.now() < syncResetAt) {
          calls.syncLimited++
          return json({ success: false }, 429, { 'X-RateLimit-Reset': String(syncResetAt) })
        }
        const lastUpdate = url.searchParams.get('lastUpdate')
        return json({ result: {
          updated: [...messages, ...discussion, ...posted.values()].filter(message => message.rid === roomId && message._updatedAt > lastUpdate),
          deleted: deleted.filter(item => item.rid === roomId && item._deletedAt > lastUpdate)
        } })
      }
      const history = url.pathname === '/api/v1/im.history' && roomId === 'room1' ? messages
        : url.pathname === '/api/v1/im.history' && ['room2', 'dmDuri'].includes(roomId) ? []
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
          (!message.tmid || url.searchParams.get('showThreadMessages') === 'true')).reverse()
          .sort((a, b) => b.ts.localeCompare(a.ts)).slice(offset, offset + count) })
      }
      return json({ success: false }, 404)
    })
    const stream = new WebSocketServer({ server, path: '/websocket' })
    stream.on('connection', socket => {
      let authenticated = false
      const events = new Set()
      subscriptions.set(socket, events)
      socket.on('close', () => {
        subscriptions.delete(socket)
        roomStreams.delete(socket)
        accountStreams.delete(socket)
      })
      socket.on('message', data => {
        const frame = JSON.parse(data.toString())
        const send = result => socket.send(JSON.stringify(result))
        if (frame.msg === 'connect' && frame.version === '1') {
          send({ msg: 'connected', session: 'fixture-session' })
        } else if (frame.msg === 'method' && frame.method === 'login') {
          authenticated = frame.params?.[0]?.resume === token
          send({ msg: 'result', id: frame.id, ...(authenticated ? { result: { id: 'user1' } } : { error: { error: 403 } }) })
        } else if (frame.msg === 'method' && frame.method === 'stream-notify-room' && authenticated) {
          calls.typing.push(frame.params)
          send({ msg: 'result', id: frame.id, result: true })
        } else if (frame.msg === 'method' && frame.method === 'sendMessage' && authenticated) {
          // newer servers no longer have this method
          calls.socketSends++
          send({ msg: 'result', id: frame.id, error: { error: 404, reason: "Method 'sendMessage' not found" } })
        } else if (frame.msg === 'sub' && authenticated) {
          events.add(frame.params[0])
          if (frame.name === 'stream-room-messages') roomStreams.add(socket)
          if (roomStreams.has(socket) && frame.id === 'deletions') calls.socketReady++
          if (frame.id === 'rooms-changed') {
            if (accountOffline) return socket.terminate()
            accountStreams.add(socket)
            calls.accountReady++
          }
          send({ msg: 'ready', subs: [frame.id] })
        } else if (frame.msg === 'ping') send({ msg: 'pong', id: frame.id })
      })
    })
    server.listen(0, '127.0.0.1', () => resolve({
      baseUrl: 'http://127.0.0.1:' + server.address().port, token, calls, posted, findMessage, attachment, uploads, addIncoming, editIncoming, deleteIncoming,
      rejectNextUploadOf: name => { rejectUploadName = name },
      disableAccountStream: () => {
        accountOffline = true
        for (const socket of accountStreams) socket.terminate()
      },
      setDirectSubscription: (unread, userMentions) => { Object.assign(rooms.find(room => room.rid === 'room1'), { unread, userMentions }) },
      limitNextSend: () => { limitNextSend = true },
      limitNextSync: () => { limitNextSync = true },
      disconnectStreams: () => { for (const socket of roomStreams) socket.terminate() },
      disconnectAccount: () => { for (const socket of accountStreams) socket.terminate() },
      activeStreams: () => roomStreams.size,
      updateSubscription,
      renameRoom: (id, name) => {
        Object.assign(rooms.find(room => room.rid === id), { name })
        emit('stream-notify-user', 'user1/rooms-changed', 'updated', { _id: id, name })
      },
      notifyRoom: id => emit('stream-notify-user', 'user1/notification', { payload: { rid: id } }),
      setPresence: (username, code) => emit('stream-notify-logged', 'user-status', ['user2', username, code]),
      setTyping: (username, active, legacy = false) => emit('stream-notify-room',
        legacy ? 'room1/typing' : 'room1/user-activity', username, legacy ? active : active ? ['user-typing'] : []),
      close: () => new Promise(resolveClose => {
        for (const socket of stream.clients) socket.terminate()
        stream.close()
        server.close(resolveClose)
        server.closeAllConnections()
      })
    }))
  })
}

module.exports = { startRocketChatServer }
