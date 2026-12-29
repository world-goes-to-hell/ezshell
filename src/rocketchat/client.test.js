// @vitest-environment node
import http from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { createRocketChatClient, normalizeBaseUrl, normalizeMessage, RocketChatError } from './client.js'

const servers = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))))
})

function listen(handler) {
  return new Promise(resolve => {
    const server = http.createServer(handler)
    servers.push(server)
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }))
  })
}

function json(res, body, status = 200, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers })
  res.end(JSON.stringify(body))
}

const TOTAL = 250
const SERVER_CAP = 40 // the server returns fewer than asked
const base = Date.parse('2026-11-01T00:00:00.000Z')
const all = Array.from({ length: TOTAL }, (_, i) => ({
  _id: `m${i}`, rid: 'room1', msg: `안녕 ${i}`, ts: new Date(base + i * 60_000).toISOString(),
  u: { _id: 'u1', username: 'hong', name: '홍길동' }
}))

function historyServer(seen = []) {
  return listen((req, res) => {
    const url = new URL(req.url, 'http://x')
    seen.push({ path: url.pathname, headers: req.headers, query: Object.fromEntries(url.searchParams) })
    if (url.pathname === '/api/v1/channels.history') {
      const latest = url.searchParams.get('latest')
      const oldest = url.searchParams.get('oldest')
      const inclusive = url.searchParams.get('inclusive') === 'true'
      const count = Math.min(Number(url.searchParams.get('count') || 20), SERVER_CAP)
      const rows = all
        .filter(m => !latest || m.ts < latest || (inclusive && m.ts === latest))
        .filter(m => !oldest || m.ts > oldest || (inclusive && m.ts === oldest))
        .sort((a, b) => b.ts.localeCompare(a.ts))
        .slice(0, count)
      return json(res, { messages: rows, success: true })
    }
    json(res, { success: false }, 404)
  })
}

const credentials = { userId: 'uid1', token: 'tok-secret-1' }
const uploadRoom = { id: 'room1', type: 'c' }
const uploadFixture = { name: '화면 캡처.png', type: 'image/png', data: Buffer.from([137, 80, 255, 0]) }
const uploadMessage = {
  _id: 'posted1', rid: 'room1', ts: '2026-12-01T09:00:00.000Z', msg: '확인해 주세요',
  tmid: 'root1', u: { _id: credentials.userId, username: 'tester' },
  file: { _id: 'upload1' }, attachments: [{ title: '화면 캡처.png', image_type: 'image/png' }]
}

it('keeps confirmed mention display names with their usernames and preserves the original message text', () => {
  const text = '@7024 @7031 @all 확인해 주세요.'
  const message = normalizeMessage({ ...all[0], msg: text, mentions: [
    { _id: 'uid2', username: '7024', name: '  테스트 사용자\n ' },
    { username: '7024' }, { username: '7031' },
    { _id: 'all', username: 'all', name: '모두' }, { username: 'invalid user', name: '제외' }, null
  ] })
  expect(message.text).toBe(text)
  expect(message.mentions).toEqual([
    { username: '7024', name: '테스트 사용자' }, { username: '7031', name: '' }, { username: 'all', name: '' }
  ])
})

it('uploads original bytes and confirms the caption and reply in the same room', async () => {
  const seen = []
  const client = createRocketChatClient({ baseUrl: 'https://example.com/rc', ...credentials, fetchImpl: async (url, init) => {
    seen.push({ url, init })
    return Response.json(seen.length === 1 ? { success: true, file: { _id: 'upload1' } } : { success: true, message: uploadMessage })
  } })
  await expect(client.sendAttachment(uploadRoom, uploadFixture, uploadMessage.msg, 'root1', {})).resolves.toMatchObject({
    id: 'posted1', mine: true, threadId: 'root1', attachments: [{ title: uploadFixture.name, kind: 'image' }]
  })
  expect(seen.map(item => new URL(item.url).pathname)).toEqual(['/rc/api/v1/rooms.media/room1', '/rc/api/v1/rooms.mediaConfirm/room1/upload1'])
  expect(seen[0].init).toMatchObject({ redirect: 'error', method: 'POST', headers: { 'X-Auth-Token': credentials.token } })
  expect(seen[0].init.headers).not.toHaveProperty('Content-Type')
  const blob = seen[0].init.body.get('file')
  expect({ name: blob.name, type: blob.type, bytes: Buffer.from(await blob.arrayBuffer()) })
    .toEqual({ name: uploadFixture.name, type: uploadFixture.type, bytes: uploadFixture.data })
  expect(JSON.parse(seen[1].init.body)).toEqual({ msg: uploadMessage.msg, tmid: 'root1' })
})

it('uses the older multipart endpoint when the temporary-upload route returns 404', async () => {
  const posts = []
  const client = createRocketChatClient({ baseUrl: 'https://example.com', ...credentials, fetchImpl: async (url, init) => {
    posts.push([new URL(url).pathname, [...init.body.keys()]])
    if (posts.length === 1) return Response.json({}, { status: 404 })
    expect(init.body.get('msg')).toBe(uploadMessage.msg)
    expect(init.body.get('tmid')).toBe('root1')
    return Response.json({ success: true, message: uploadMessage })
  } })
  await expect(client.sendAttachment(uploadRoom, uploadFixture, uploadMessage.msg, 'root1', {})).resolves.toMatchObject({ id: 'posted1' })
  expect(posts).toEqual([['/api/v1/rooms.media/room1', ['file']], ['/api/v1/rooms.upload/room1', ['file', 'msg', 'tmid']]])
})

it('checks the history by uploaded file ID on an ambiguous confirmation without reposting it', async () => {
  const paths = []
  let visible = false
  const client = createRocketChatClient({ baseUrl: 'https://example.com', ...credentials, fetchImpl: async (url, init) => {
    const path = new URL(url).pathname
    paths.push(path)
    if (path.endsWith('rooms.media/room1')) return Response.json({ file: { _id: 'upload1' } })
    if (path.endsWith('rooms.mediaConfirm/room1/upload1')) throw new Error('response lost')
    expect(init.method).toBeUndefined()
    return Response.json({ messages: visible ? [uploadMessage] : [] })
  } })
  const delivery = {}
  await expect(client.sendAttachment(uploadRoom, uploadFixture, uploadMessage.msg, 'root1', delivery)).rejects.toThrow('전송 여부')
  visible = true
  await expect(client.sendAttachment(uploadRoom, uploadFixture, uploadMessage.msg, 'root1', delivery)).resolves.toMatchObject({ id: 'posted1' })
  expect(paths).toEqual([
    '/api/v1/rooms.media/room1', '/api/v1/rooms.mediaConfirm/room1/upload1', '/api/v1/channels.history', '/api/v1/channels.history'
  ])
})

it('reads room changes since the supplied cursor and uses the server date for the next read', async () => {
  const requests = []
  const ts = '2026-12-01T03:00:00.000Z'
  const row = { _id: 'raced', rid: 'room1', ts, msg: '수정된 글' }
  const client = createRocketChatClient({
    baseUrl: 'https://example.com', ...credentials, now: () => 0,
    fetchImpl: async url => {
      requests.push(new URL(url))
      return Response.json({ result: {
        updated: [row, { ...row, _id: 'foreign', rid: 'room2' }],
        deleted: [{ _id: 'removed' }, { _id: 'foreign', rid: 'room2' }]
      } }, { headers: { date: new Date(ts).toUTCString() } })
    }
  })
  expect(await client.syncMessages('room1', '2026-12-01T02:59:00.000Z')).toMatchObject({
    updated: [{ id: 'raced', text: '수정된 글' }], deleted: ['removed'], syncSince: '2026-12-01T02:59:58.000Z'
  })
  expect(requests[0].pathname).toBe('/api/v1/chat.syncMessages')
  expect(Object.fromEntries(requests[0].searchParams)).toEqual({ roomId: 'room1', lastUpdate: '2026-12-01T02:59:00.000Z' })
})

it('authenticates workspace file downloads and bounds streamed data without following redirects', async () => {
  const paths = []
  const bytes = Buffer.from([0xff, 0x00, 0x8d])
  const { url } = await listen((req, res) => {
    paths.push(req.url)
    expect(req.headers['x-auth-token']).toBe(credentials.token)
    expect(req.headers['x-user-id']).toBe(credentials.userId)
    if (req.url.endsWith('/redirect.bin')) {
      res.writeHead(302, { Location: '/chat/file-upload/upload1/redirect-target.bin' })
      return res.end()
    }
    res.writeHead(200)
    res.write(bytes.subarray(0, 2))
    res.end(bytes.subarray(2))
  })
  const client = createRocketChatClient({ baseUrl: url + '/chat', ...credentials })
  await expect(client.downloadAttachment('/file-upload/upload1/상태 표.bin?auth=embedded', bytes.length)).resolves.toEqual(bytes)
  await expect(client.downloadAttachment('/file-upload/upload1/report.bin', 2)).rejects.toThrow('크기 한도')
  for (const link of [
    'https://example.com/chat/file-upload/upload1/report.bin',
    '/file-upload/upload1/report%2fsecret.bin',
    '/api/v1/me',
    '/file-upload/upload1/redirect.bin'
  ]) {
    await expect(client.downloadAttachment(link)).rejects.toThrow(RocketChatError)
  }
  expect(paths).toEqual([
    '/chat/file-upload/upload1/%EC%83%81%ED%83%9C%20%ED%91%9C.bin',
    '/chat/file-upload/upload1/report.bin',
    '/chat/file-upload/upload1/redirect.bin'
  ])
})

describe('normalizeBaseUrl', () => {
  it('accepts https and a loopback http, strips the trailing slash', () => {
    expect(normalizeBaseUrl('https://chat.example.com/')).toBe('https://chat.example.com')
    expect(normalizeBaseUrl('https://chat.example.com/rc/')).toBe('https://chat.example.com/rc')
    expect(normalizeBaseUrl('http://localhost:3000')).toBe('http://localhost:3000')
    expect(normalizeBaseUrl('http://127.0.0.1:3000/')).toBe('http://127.0.0.1:3000')
  })
  it('refuses plain http to other hosts, credentials, queries and non-urls', () => {
    for (const bad of ['http://chat.example.com', 'ftp://x', 'https://u:p@chat.example.com', 'https://x.com/?a=1', 'https://x.com/#h', 'nonsense', '', null, 5]) {
      expect(normalizeBaseUrl(bad)).toBeNull()
    }
  })
})

describe('createRocketChatClient', () => {
  it('needs a valid address and credentials', () => {
    expect(() => createRocketChatClient({ baseUrl: 'http://chat.example.com', ...credentials })).toThrow(RocketChatError)
    expect(() => createRocketChatClient({ baseUrl: 'https://chat.example.com', userId: 'bad id!', token: 'x' })).toThrow(RocketChatError)
    expect(() => createRocketChatClient({ baseUrl: 'https://chat.example.com', userId: 'uid1', token: '' })).toThrow(RocketChatError)
  })

  it('lists every supported subscription, including closed rooms and discussions', async () => {
    const seen = []
    const { url } = await listen((req, res) => {
      seen.push(req.headers)
      json(res, {
        update: [
          { rid: 'old', t: 'c', name: 'general', open: true, unread: 0, _updatedAt: '2026-11-01T00:00:00.000Z' },
          { rid: 'dm1', t: 'd', name: 'hong', fname: '홍길동', open: true, unread: 2, userMentions: 1, alert: true, _updatedAt: '2026-11-02T00:00:00.000Z' },
          { rid: 'hidden', t: 'c', name: 'closed', open: false, unread: 9, _updatedAt: '2026-11-03T00:00:00.000Z' },
          { rid: 'live', t: 'l', name: 'omnichannel', open: true, unread: 1, _updatedAt: '2026-11-03T00:00:00.000Z' },
          { rid: 'quiet', t: 'p', name: 'team', fname: '팀방', open: true, unread: 0, _updatedAt: '2026-11-05T00:00:00.000Z' },
          { rid: 'topic', t: 'p', prid: 'quiet', name: 'discussion', open: false, unread: 0, _updatedAt: '2026-11-04T00:00:00.000Z' }
        ],
        success: true
      })
    })
    const rooms = await createRocketChatClient({ baseUrl: url, ...credentials }).listRooms()
    expect(rooms.map(room => room.id)).toEqual(['hidden', 'dm1', 'quiet', 'topic', 'old'])
    expect(rooms[1]).toMatchObject({ type: 'd', parentId: null, displayName: '홍길동', unread: 2, mentions: 1, alert: true })
    expect(rooms[3]).toMatchObject({ type: 'p', parentId: 'quiet' })
    expect(seen[0]['x-user-id']).toBe('uid1')
    expect(seen[0]['x-auth-token']).toBe('tok-secret-1')
  })

  it('reads one history page oldest first and keeps only the needed fields', async () => {
    const { url } = await listen((req, res) => json(res, {
      messages: [
        { _id: 'b', ts: '2026-11-01T00:02:00.000Z', msg: '두번째', u: { username: 'hong' }, tmid: 'a', secret: 'drop me' },
        { _id: 'a', ts: '2026-11-01T00:01:00.000Z', msg: '첫번째', u: { username: 'hong', name: '홍길동' },
          attachments: [{ title: 'error.png', image_url: '/file-upload/x/error.png', title_link: '/file-upload/x/error.png' }] },
        { _id: 's', ts: '2026-11-01T00:00:00.000Z', t: 'uj', u: { username: 'hong' } }
      ],
      success: true
    }))
    const { messages, oldestTs } = await createRocketChatClient({ baseUrl: url, ...credentials }).history({ id: 'room1', type: 'c' })
    expect(messages.map(m => m.id)).toEqual(['s', 'a', 'b'])
    expect(oldestTs).toBe('2026-11-01T00:00:00.000Z')
    expect(messages[0].system).toBe('uj')
    expect(messages[1].attachments).toEqual([{ title: 'error.png', kind: 'image', link: '/file-upload/x/error.png' }])
    expect(messages[2]).toEqual({ id: 'b', ts: '2026-11-01T00:02:00.000Z', user: 'hong', name: '', text: '두번째',
      mine: false, system: null, threadId: 'a', attachments: [], reactions: [] })
    expect(JSON.stringify(messages)).not.toContain('drop me')
  })

  it('identifies the signed-in sender by user ID and uses the account name when the ID is omitted', async () => {
    const senders = [
      { _id: credentials.userId, username: 'previous-name' },
      { _id: 'someoneElse', username: 'tester' },
      { username: 'tester' },
      { name: 'tester' }
    ]
    const fetchImpl = async () => Response.json({ messages: senders.map((u, index) => ({
      _id: 'sender' + index, rid: 'room1', ts: '2026-11-01T00:00:00.000Z', msg: '메시지', u
    })) })
    const { messages } = await createRocketChatClient({
      baseUrl: 'https://example.com', ...credentials, username: 'tester', fetchImpl
    }).history({ id: 'room1', type: 'c' })
    expect(messages.map(message => message.mine)).toEqual([true, false, true, false])
    expect(messages[0]).not.toHaveProperty('userId')
  })

  it('pages back with latest and reaches every message even when the server caps the count', async () => {
    const seen = []
    const { url } = await historyServer(seen)
    const client = createRocketChatClient({ baseUrl: url, ...credentials })
    const room = { id: 'room1', type: 'c' }
    const collected = new Map()
    let latest
    for (let pages = 0; pages < 20; pages++) {
      const page = await client.history(room, { count: 100, latest })
      if (page.messages.length === 0) break
      for (const message of page.messages) collected.set(message.id, message)
      latest = page.oldestTs
    }
    expect(collected.size).toBe(TOTAL)
    expect(Number(seen[0].query.count)).toBe(100)
    expect(seen.every(call => call.query.roomId === 'room1')).toBe(true)
  })

  it('picks the endpoint by room type and refuses a bad room', async () => {
    const seen = []
    const { url } = await listen((req, res) => { seen.push(req.url.split('?')[0]); json(res, { messages: [], success: true }) })
    const client = createRocketChatClient({ baseUrl: url, ...credentials })
    await client.history({ id: 'r1', type: 'c' })
    await client.history({ id: 'r2', type: 'p' })
    await client.history({ id: 'r3', type: 'd' })
    expect(seen).toEqual(['/api/v1/channels.history', '/api/v1/groups.history', '/api/v1/im.history'])
    await expect(client.history({ id: 'r4', type: 'l' })).rejects.toMatchObject({ code: 'bad-room' })
    await expect(client.history({ id: '../x', type: 'c' })).rejects.toMatchObject({ code: 'bad-room' })
  })

  it('confirms a sent message by ID when the POST response is lost, without retrying the POST', async () => {
    const seen = []
    const client = createRocketChatClient({ baseUrl: 'https://example.com', ...credentials, fetchImpl: async (url, options) => {
      seen.push({ url: new URL(url), options })
      if (options.method === 'POST') throw new Error('response lost')
      return Response.json({ success: true, message: {
        _id: 'draft1', rid: 'room1', msg: '두 줄\n째 줄', ts: '2026-12-01T09:00:00.000Z', u: { _id: 'uid1', username: 'sender' }
      } })
    } })
    expect(await client.sendMessage('room1', 'draft1', '두 줄\n째 줄')).toMatchObject({ id: 'draft1', text: '두 줄\n째 줄', user: 'sender' })
    expect(seen.map(call => call.url.pathname)).toEqual(['/api/v1/chat.sendMessage', '/api/v1/chat.getMessage'])
    expect(seen[1].url.searchParams.get('msgId')).toBe('draft1')
    expect(seen[0].options.redirect).toBe('error')
    expect(JSON.parse(seen[0].options.body)).toEqual({ message: { _id: 'draft1', rid: 'room1', msg: '두 줄\n째 줄' }, previewUrls: [] })
  })

  it('shows a rate or length rejection without resubmitting the message or exposing server error text', async () => {
    const seen = []
    const client = createRocketChatClient({ baseUrl: 'https://example.com', ...credentials, sleep: async () => {},
      fetchImpl: async (_url, options) => {
        seen.push(options.method)
        return seen.length === 1 ? Response.json({}, { status: 429 })
          : Response.json({ errorType: 'error-message-size-exceeded', error: 'private-error-body' }, { status: 400 })
      }
    })
    await expect(client.sendMessage('room1', 'draft1', '보낼 글')).rejects.toMatchObject({ status: 429, code: 'send-rejected' })
    const rejected = await client.sendMessage('room1', 'draft2', '다른 글').catch(error => error)
    expect(rejected.message).toContain('허용하는 메시지 길이')
    expect(rejected.message).not.toContain('private-error-body')
    expect(seen).toEqual(['POST', 'POST'])
  })

  it('waits and retries on 429 (limit from X-RateLimit-Reset)', async () => {
    let calls = 0
    const { url } = await listen((req, res) => {
      calls++
      if (calls === 1) return json(res, { success: false }, 429, { 'X-RateLimit-Reset': String(Date.now() + 2500) })
      json(res, { _id: 'uid1', username: 'skyoo', name: '유성관' })
    })
    const waits = []
    const client = createRocketChatClient({ baseUrl: url, ...credentials, sleep: async ms => { waits.push(ms) } })
    expect(await client.me()).toEqual({ id: 'uid1', username: 'skyoo', name: '유성관' })
    expect(calls).toBe(2)
    expect(waits).toHaveLength(1)
    expect(waits[0]).toBeGreaterThan(1500)
    expect(waits[0]).toBeLessThanOrEqual(3000)
  })

  it('gives up after the retries and reports the status', async () => {
    const { url } = await listen((req, res) => json(res, { success: false }, 429))
    const client = createRocketChatClient({ baseUrl: url, ...credentials, sleep: async () => {} })
    await expect(client.me()).rejects.toMatchObject({ status: 429, code: 'http' })
  })

  it('reports a bad token without echoing it', async () => {
    const { url } = await listen((req, res) => json(res, { status: 'error', message: 'You must be logged in' }, 401))
    const error = await createRocketChatClient({ baseUrl: url, ...credentials }).me().catch(e => e)
    expect(error).toMatchObject({ code: 'unauthorized', status: 401 })
    expect(error.message).not.toContain('tok-secret-1')
  })

  it('does not follow a redirect (the token headers must stay on this server)', async () => {
    const other = []
    const { url: otherUrl } = await listen((req, res) => { other.push(req.headers); json(res, { _id: 'uid1' }) })
    const { url } = await listen((req, res) => { res.writeHead(302, { Location: `${otherUrl}/api/v1/me` }); res.end() })
    const error = await createRocketChatClient({ baseUrl: url, ...credentials }).me().catch(e => e)
    expect(error).toMatchObject({ code: 'network' })
    expect(other).toHaveLength(0)
  })

  it('reports a server that is not there, and a body that is not json', async () => {
    const down = await listen((req, res) => res.end())
    const downUrl = down.url
    await new Promise(resolve => down.server.close(resolve))
    await expect(createRocketChatClient({ baseUrl: downUrl, ...credentials }).me()).rejects.toMatchObject({ code: 'network' })
    const { url } = await listen((req, res) => { res.writeHead(200); res.end('<html>login</html>') })
    await expect(createRocketChatClient({ baseUrl: url, ...credentials }).me()).rejects.toMatchObject({ code: 'bad-response' })
  })

  it('signs avatar requests with cookies, which newer servers require, and keeps the token out of the address', async () => {
    const seen = []
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    const client = createRocketChatClient({ baseUrl: 'https://example.com', userId: 'uid1', token: 'tok;secret =1', fetchImpl: async (url, options) => {
      seen.push({ url, options })
      return new Response(png)
    } })
    expect(await client.downloadAvatar({ user: 'colleague' })).toMatchObject({ type: 'image/png' })
    expect(seen[0].url).toBe('https://example.com/avatar/colleague?size=64')
    expect(seen[0].options.headers.Cookie).toBe('rc_uid=uid1; rc_token=tok%3Bsecret%20%3D1')
    expect(seen[0].options).toMatchObject({ redirect: 'error', credentials: 'omit' })
  })

  it('sends the cookie only to the avatar address', async () => {
    const seen = []
    const client = createRocketChatClient({ baseUrl: 'https://example.com', ...credentials, fetchImpl: async (url, options) => {
      seen.push(options.headers)
      return Response.json({ success: true, _id: 'uid1', username: 'sender', update: [] })
    } })
    await client.me()
    await client.listRooms()
    expect(seen.every(headers => headers.Cookie === undefined)).toBe(true)
  })

  it('reads whether the server names typing people by real name, and treats any other answer as no', async () => {
    const seen = []
    const answers = [
      { settings: [{ _id: 'UI_Use_Real_Name', value: true }] },
      { settings: [{ _id: 'UI_Use_Real_Name', value: false }] },
      // an older server ignores the _id parameter and returns the first page of every setting
      { settings: [{ _id: 'AI_Search', value: true }] },
      {}
    ]
    const client = createRocketChatClient({ baseUrl: 'https://example.com', ...credentials, fetchImpl: async url => {
      seen.push(new URL(url))
      return Response.json({ success: true, ...answers[seen.length - 1] })
    } })
    const results = []
    for (let index = 0; index < answers.length; index++) results.push(await client.usesRealName())
    expect(results).toEqual([true, false, false, false])
    expect(seen[0].pathname).toBe('/api/v1/settings.public')
    expect(Object.fromEntries(seen[0].searchParams)).toEqual({ _id: 'UI_Use_Real_Name' })
  })
})
