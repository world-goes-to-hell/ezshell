import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerRocketChatIpc } from './rocketChat.js'

const fixtures = []
const settingsInput = { enabled: true, baseUrl: 'https://example.com', userId: 'user1', token: 'test-access-token' }
const frame = {}
const event = { senderFrame: frame, sender: { mainFrame: frame } }
const sampleTime = '2026-12-01T09:00:00.000Z'
const viewId = '00000000-0000-4000-8000-000000000001'
const roomView = { roomId: 'room1', viewId }

afterEach(() => {
  for (const { directory, service } of fixtures.splice(0)) {
    service.clear()
    for (const name of ['rocketchat.json', 'rocketchat.json.tmp', 'rocketchat-drafts.json', 'rocketchat-drafts.json.tmp', 'download.bin']) {
      fs.rmSync(path.join(directory, name), { force: true })
    }
    fs.rmdirSync(directory)
  }
  vi.useRealTimers()
})

function fixture(fetch, openRoomStream = null, openAccountStream = null, chooseSavePath = () => null, chatWindow) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-rocketchat-'))
  const handlers = new Map()
  const notify = vi.fn()
  const sendToAgent = vi.fn()
  let locked = false
  const fetchImpl = vi.fn(fetch ?? (async url => {
    const endpoint = new URL(url).pathname
    if (endpoint.endsWith('/me')) return Response.json({ _id: 'user1', username: 'tester' })
    if (endpoint.endsWith('/subscriptions.get')) return Response.json({ update: [{ rid: 'room1', t: 'd', fname: '동료', unread: 3 }] })
    return Response.json({ messages: [
      { _id: 'msg1', ts: sampleTime, msg: 'password: sample-secret', u: { username: 'tester' },
        attachments: [{ title: '상태표', title_link: '/fixture-attachment' }] },
      { _id: 'msg2', ts: sampleTime, msg: 'joined', t: 'uj' }
    ] })
  }))
  const service = registerRocketChatIpc({
    ipcMain: { handle: (name, run) => handlers.set(name, run) },
    userDataPath: directory,
    loadFromFile: (file, fallback) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback,
    saveToFile: (file, value) => { fs.writeFileSync(file, JSON.stringify(value)); return true },
    fromMainWindow: context => context.sender === event.sender,
    isLocked: () => locked,
    sealer: { isAvailable: () => true, seal: text => Buffer.from(text).toString('base64'),
      unseal: text => Buffer.from(text, 'base64').toString() },
    fetchImpl, notify, sendToAgent, canSendToAgent: id => id === 'codex-1', openRoomStream, openAccountStream,
    chooseAttachmentSavePath: name => chooseSavePath(name, directory), chatWindow
  })
  fixtures.push({ directory, service })
  return {
    directory, fetchImpl, sendToAgent,
    notify, service,
    ask: (name, input, context = event) => handlers.get('rocketchat-' + name)(context, input),
    lock() { locked = true; service.clear() },
    unlock() { locked = false }
  }
}

describe('Rocket.Chat IPC', () => {
  it('starts off and refuses a subframe or locked window before making requests', async () => {
    const f = fixture()
    expect(await f.ask('settings-get')).toMatchObject({ enabled: false, hasToken: false })
    expect((await f.ask('settings-save', settingsInput, { ...event, senderFrame: {} })).success).toBe(false)
    f.lock()
    expect((await f.ask('settings-save', settingsInput)).success).toBe(false)
    expect(f.fetchImpl).not.toHaveBeenCalled()
  })

  it('opens the standalone room list from the unlocked main frame without choosing a room', async () => {
    const detached = { sender: { mainFrame: frame }, senderFrame: frame }
    const open = vi.fn(() => true)
    const chatWindow = { owns: input => input.sender === detached.sender, open, close: vi.fn() }
    const f = fixture(undefined, null, null, undefined, chatWindow)
    expect((await f.ask('window-show')).success).toBe(false)
    await f.ask('settings-save', settingsInput)
    expect((await f.ask('window-show', undefined, detached)).success).toBe(false)
    expect((await f.ask('window-show', undefined, { ...event, senderFrame: {} })).success).toBe(false)
    expect(open).not.toHaveBeenCalled()
    expect(await f.ask('window-show')).toEqual({ success: true })
    expect(open.mock.calls).toEqual([[]])
    f.lock()
    expect((await f.ask('window-show')).success).toBe(false)
  })

  it('loads mention candidates only for an open, unlocked conversation and returns just the member labels', async () => {
    const requested = []
    const channel = { ...roomView, roomId: 'channel1' }
    const f = fixture(async input => {
      const url = new URL(input)
      if (url.pathname.endsWith('/me')) return Response.json({ _id: 'user1', username: 'tester' })
      if (url.pathname.endsWith('/subscriptions.get')) return Response.json({ update: [
        { rid: 'channel1', t: 'c' }, { rid: 'other', t: 'p' }
      ] })
      if (url.pathname.endsWith('/channels.members')) {
        requested.push(Object.fromEntries(url.searchParams))
        return Response.json({ members: [
          { _id: 'user1', username: 'tester', name: '같은 이름' },
          { _id: 'user2', username: 'hana', name: '하나', email: 'private@example.com' },
          { _id: 'user3', username: 'duri', name: '두리' },
          { _id: 'user4', username: 'all', name: '하나' }
        ] })
      }
      return Response.json({ messages: [] })
    })
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    expect((await f.ask('mention-members', { ...channel, query: '' })).success).toBe(false)
    await f.ask('history', { ...channel, start: true })
    expect((await f.ask('mention-members', { ...channel, roomId: 'other', query: '' })).success).toBe(false)
    expect((await f.ask('mention-members', { ...channel, query: '.*(abc)' })).success).toBe(false)
    expect(await f.ask('mention-members', { ...channel, query: '하' })).toEqual({ success: true, members: [{ username: 'hana', name: '하나' }] })
    expect(requested).toEqual([{ roomId: 'channel1', count: '25', filter: '하' }])
    f.lock()
    expect((await f.ask('mention-members', { ...channel, query: '' })).success).toBe(false)
  })

  it('only grants detached views to opened tabs, isolates them from the main frame and releases them individually', async () => {
    const detached = { sender: { mainFrame: {} } }
    detached.senderFrame = detached.sender.mainFrame
    const ids = []
    const state = { roomIds: ids, activeId: null }
    const chatWindow = {
      owns: input => input.sender === detached.sender,
      hasRoom: id => ids.includes(id),
      open: id => { if (!ids.includes(id)) ids.push(id); state.activeId = id; return true },
      select: id => { state.activeId = id; return ids.includes(id) },
      reorder: vi.fn(() => true),
      state: () => state,
      remove: id => { ids.splice(ids.indexOf(id), 1); return true },
      close: vi.fn()
    }
    const second = { roomId: 'room2', viewId: '00000000-0000-4000-8000-000000000002' }
    const f = fixture(async input => {
      const url = new URL(input)
      if (url.pathname.endsWith('/me')) return Response.json({ _id: 'user1', username: 'tester' })
      if (url.pathname.endsWith('/subscriptions.get')) return Response.json({ update: [
        { rid: 'room1', t: 'd', fname: '하나', unread: 1 }, { rid: 'room2', t: 'd', fname: '둘' }
      ] })
      return Response.json({ messages: [{ _id: 'msg1', ts: sampleTime, msg: url.searchParams.get('roomId'), u: { username: 'tester' } }] })
    }, null, null, undefined, chatWindow)
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    expect((await f.ask('history', { ...roomView, start: true }, detached)).success).toBe(false)
    expect((await f.ask('window-open', { roomId: 'room1' })).opened).toBe(true)
    expect((await f.ask('window-open', { roomId: 'room2' })).opened).toBe(true)
    expect((await f.ask('settings-clear', undefined, detached)).success).toBe(false)
    expect((await f.ask('history', { ...roomView, start: true }, { ...detached, senderFrame: {} })).success).toBe(false)
    expect(await f.ask('history', { ...roomView, start: true }, detached)).toMatchObject({ success: true, messages: [{ text: 'room1' }] })
    expect(await f.ask('history', { ...second, start: true }, detached)).toMatchObject({ success: true, messages: [{ text: 'room2' }] })
    expect((await f.ask('compose', { ...roomView, messageIds: ['msg1'] })).success).toBe(false)
    expect((await f.ask('read-room', { ...roomView, messageId: 'msg1' }, detached)).success).toBe(false)
    expect((await f.ask('window-open', { roomId: 'unknown' }, detached)).success).toBe(false)
    expect((await f.ask('window-open', { roomId: 'room1' }, { ...detached, senderFrame: {} })).success).toBe(false)
    expect(await f.ask('window-open', { roomId: 'room1' }, detached)).toEqual({ success: true, opened: true })
    expect(state).toEqual({ roomIds: ['room1', 'room2'], activeId: 'room1' })
    const move = { roomId: 'room1', targetId: 'room2', after: true }
    expect((await f.ask('window-reorder', move)).success).toBe(false)
    expect((await f.ask('window-reorder', move, { ...detached, senderFrame: {} })).success).toBe(false)
    expect((await f.ask('window-reorder', { ...move, after: 'true' }, detached)).success).toBe(false)
    expect(chatWindow.reorder).not.toHaveBeenCalled()
    expect(await f.ask('window-reorder', move, detached)).toEqual({ success: true })
    expect(chatWindow.reorder).toHaveBeenCalledWith('room1', 'room2', true)
    expect((await f.ask('compose', { ...roomView, messageIds: ['msg1'] }, detached)).text).toContain('room1')
    await f.ask('window-remove', 'room1', detached)
    expect((await f.ask('compose', { ...roomView, messageIds: ['msg1'] }, detached)).success).toBe(false)
    expect((await f.ask('compose', { ...second, messageIds: ['msg1'] }, detached)).text).toContain('room2')
    f.service.closeSender(detached.sender)
    expect((await f.ask('compose', { ...second, messageIds: ['msg1'] }, detached)).success).toBe(false)
  })

  it('only accepts bounded attachment bytes in the open room of the unlocked main frame', async () => {
    const f = fixture()
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    const file = { id: viewId, name: '메모.txt', type: 'text/plain', data: new ArrayBuffer(1) }
    const input = { ...roomView, text: '', files: [file] }
    expect((await f.ask('send-attachments', input)).success).toBe(false)
    await f.ask('history', { ...roomView, start: true })
    expect((await f.ask('send-attachments', input, { ...event, senderFrame: {} })).success).toBe(false)
    expect((await f.ask('send-attachments', { ...input, files: [file, file] })).success).toBe(false)
    expect((await f.ask('send-attachments', { ...input, files: [{ ...file, name: '../outside.txt' }] })).success).toBe(false)
    expect((await f.ask('send-attachments', { ...input, files: [{ ...file, data: '/outside.txt' }] })).success).toBe(false)
    expect((await f.ask('send-attachments', { ...input, files: [{ ...file, data: new ArrayBuffer(20 * 1024 * 1024 + 1) }] })).success).toBe(false)
    expect(f.fetchImpl.mock.calls.some(([url]) => new URL(url).pathname.includes('/rooms.media/'))).toBe(false)
  })

  it('loads and reuses scoped raster avatars without accepting renderer URLs or credentials in the URL', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    const requested = []
    const f = fixture(async (input, options) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/me')) return Response.json({ _id: 'user1', username: 'tester' })
      if (url.pathname.endsWith('/subscriptions.get')) return Response.json({ update: [
        { rid: 'room1', t: 'd', name: 'colleague' }, { rid: 'channel1', t: 'c', name: 'channel' }
      ] })
      if (url.pathname.startsWith('/avatar/')) {
        requested.push(url.pathname)
        expect(url.origin + url.search).toBe('https://example.com?size=64')
        expect(options).toMatchObject({ redirect: 'error', credentials: 'omit' })
        expect(options.headers.Cookie).toBe('rc_uid=user1; rc_token=test-access-token')
        return new Response(url.pathname.endsWith('colleague') ? png : '<svg/>')
      }
      return Response.json({ messages: [{ _id: 'received', ts: sampleTime, msg: 'hello', u: { username: 'colleague' } }] })
    })
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    expect((await f.ask('avatar', { roomId: 'unknown', user: 'colleague' })).success).toBe(false)
    expect((await f.ask('avatar', { ...roomView, messageId: 'received' })).success).toBe(false)
    await f.ask('history', { ...roomView, start: true })
    expect(await f.ask('avatar', { roomId: 'room1', url: 'https://elsewhere.test' })).toMatchObject({ success: true, image: { type: 'image/png' } })
    expect(await f.ask('avatar', { ...roomView, messageId: 'received' })).toMatchObject({ success: true, image: { type: 'image/png' } })
    expect(await f.ask('avatar', { roomId: 'channel1' })).toEqual({ success: true, image: null })
    expect(requested).toEqual(['/avatar/colleague', '/avatar/room/channel1'])
    f.lock()
    expect((await f.ask('avatar', { roomId: 'room1' })).success).toBe(false)
  })

  it('opens a direct room only for the sender of a visible channel message and checks the returned members', async () => {
    const channel = { ...roomView, roomId: 'channel1' }
    const target = { ...channel, messageId: 'peerMessage', username: 'different-user' }
    const requests = []
    let validMembers = false
    let created = false
    const f = fixture(async (input, options) => {
      const endpoint = new URL(input).pathname
      if (endpoint.endsWith('/me')) return Response.json({ _id: 'user1', username: 'tester' })
      if (endpoint.endsWith('/subscriptions.get')) return Response.json({ update: [
        { rid: 'channel1', t: 'c', name: 'channel' },
        ...(created ? [{ rid: 'direct1', t: 'd', name: 'colleague' }] : [])
      ] })
      if (endpoint.endsWith('/im.create')) {
        requests.push(JSON.parse(options.body))
        created = validMembers
        return Response.json({ success: true, room: { t: 'd', rid: 'direct1', usernames: ['tester', validMembers ? 'colleague' : 'stranger'] } })
      }
      return Response.json({ messages: [
        { _id: 'peerMessage', ts: sampleTime, msg: 'peer', u: { username: 'colleague' } },
        { _id: 'ownMessage', ts: sampleTime, msg: 'own', u: { _id: 'user1', username: 'tester' } }
      ] })
    })
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    expect((await f.ask('open-direct-room', target)).success).toBe(false)
    await f.ask('history', { ...channel, start: true })
    expect((await f.ask('open-direct-room', target, { ...event, senderFrame: {} })).success).toBe(false)
    expect((await f.ask('open-direct-room', { ...target, messageId: 'unknown' })).success).toBe(false)
    expect((await f.ask('open-direct-room', { ...target, messageId: 'ownMessage' })).success).toBe(false)
    expect(requests).toEqual([])
    expect((await f.ask('open-direct-room', target)).success).toBe(false)
    validMembers = true
    expect(await f.ask('open-direct-room', target)).toEqual({ success: true, roomId: 'direct1', opened: false })
    expect(requests).toEqual([{ username: 'colleague' }, { username: 'colleague' }])
    expect(await f.ask('history', { ...roomView, roomId: 'direct1', viewId: '00000000-0000-4000-8000-000000000002', start: true }))
      .toMatchObject({ success: true })
  })

  it('previews and saves another user’s attachments with room-scoped IDs and atomically replaces a chosen file', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    const original = Buffer.alloc(21 * 1024 * 1024, 121)
    const text = '한글 요청\r\n<기록>'
    const pdf = Buffer.from('%PDF-1.4\n')
    let interrupted = false
    let oversizedImage = false
    const choose = vi.fn((_name, folder) => path.join(folder, 'download.bin'))
    const f = fixture(async (raw, options) => {
      const url = new URL(raw)
      if (url.pathname.endsWith('/me')) return Response.json({ _id: 'user1', username: 'tester' })
      if (url.pathname.endsWith('/subscriptions.get')) return Response.json({ update: [{ rid: 'room1', t: 'd' }] })
      if (url.pathname.includes('/file-upload/')) {
        expect(options).toMatchObject({ redirect: 'error', headers: { 'X-User-Id': 'user1', 'X-Auth-Token': 'test-access-token' } })
        expect(url.search).toBe('')
        if (url.pathname.includes('/thumb/')) return new Response(png)
        if (url.pathname.includes('/image/')) return new Response(oversizedImage ? original : png)
        if (url.pathname.includes('/text/')) return new Response(Buffer.from('\ufeff' + text))
        if (url.pathname.includes('/legacy/')) return new Response(Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]))
        if (url.pathname.includes('/utf16/')) return new Response(Buffer.from('\ufeff' + text, 'utf16le'))
        if (url.pathname.includes('/binary/')) return new Response(Buffer.from([65, 0, 66]))
        if (url.pathname.includes('/pdf/')) return new Response(pdf)
        if (url.pathname.includes('/fakepdf/')) return new Response('<p>A document</p>')
        if (!interrupted) return new Response(original)
        return new Response(new ReadableStream({ start(controller) { controller.error(new Error('connection closed')) } }))
      }
      return Response.json({ messages: [{ _id: 'received', ts: sampleTime, msg: '', u: { username: 'colleague' },
        attachments: [
          { title: '화면.png', title_link: '/file-upload/image/preview.png?token=hidden', image_url: '/file-upload/thumb/small.png' },
          { title: '보고서', title_link: '/file-upload/document/report.bin', size: original.length },
          { title: '요청', title_link: '/file-upload/text/Query%20Request.TXT' },
          { title: '기존 메모', title_link: '/file-upload/legacy/notes.md' },
          { title: '유니코드 메모', title_link: '/file-upload/utf16/memo.txt' },
          { title: '확장자가 잘못된 파일', title_link: '/file-upload/binary/file.txt' },
          { title: '큰 로그', title_link: '/file-upload/large/history.log' },
          { title: '결과.pdf', title_link: '/file-upload/pdf/result.pdf' },
          { title: '다른 형식', title_link: '/file-upload/fakepdf/not-a-pdf.pdf' },
          { title: '외부 파일', title_link: 'https://outside.test/file-upload/out/other.txt' }
        ] }] })
    }, null, null, choose)
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    const page = await f.ask('history', { ...roomView, start: true })
    expect(page.messages[0].attachments).toEqual([
      { id: 'image', kind: 'image', title: '화면.png' }, { id: 'document', kind: 'file', title: '보고서', size: original.length },
      { id: 'text', kind: 'file', title: '요청', previewKind: 'text' },
      { id: 'legacy', kind: 'file', title: '기존 메모', previewKind: 'text' },
      { id: 'utf16', kind: 'file', title: '유니코드 메모', previewKind: 'text' },
      { id: 'binary', kind: 'file', title: '확장자가 잘못된 파일', previewKind: 'text' },
      { id: 'large', kind: 'file', title: '큰 로그', previewKind: 'text' },
      { id: 'pdf', kind: 'file', title: '결과.pdf', previewKind: 'pdf' },
      { id: 'fakepdf', kind: 'file', title: '다른 형식', previewKind: 'pdf' },
      { kind: 'file', title: '외부 파일' }
    ])
    const input = { ...roomView, messageId: 'received' }
    expect((await f.ask('attachment-download', { ...input, attachmentId: 'out' })).success).toBe(false)
    expect((await f.ask('attachment-preview', { ...input, attachmentId: 'document' })).success).toBe(false)
    const preview = await f.ask('attachment-preview', { ...input, attachmentId: 'image' })
    expect(preview).toMatchObject({ success: true, type: 'image/png' })
    expect(Buffer.from(preview.data)).toEqual(png)
    expect(new URL(f.fetchImpl.mock.lastCall[0]).pathname).toBe('/file-upload/image/preview.png')
    oversizedImage = true
    expect(await f.ask('attachment-preview', { ...input, attachmentId: 'image' })).toMatchObject({ success: true, type: 'image/png' })
    expect(new URL(f.fetchImpl.mock.lastCall[0]).pathname).toBe('/file-upload/thumb/small.png')
    const previewFile = id => f.ask('attachment-preview', { ...input, attachmentId: id })
    await expect(previewFile('text')).resolves.toEqual({ success: true, type: 'text/plain', text })
    await expect(previewFile('legacy')).resolves.toMatchObject({ success: true, text: '한글', previewName: 'notes.md' })
    await expect(previewFile('utf16')).resolves.toMatchObject({ success: true, text })
    await expect(previewFile('binary')).resolves.toMatchObject({ success: false, error: expect.stringContaining('텍스트로 읽을 수 없는') })
    await expect(previewFile('large')).resolves.toMatchObject({ success: false, error: expect.stringContaining('첨부파일이 커서') })
    const pdfPreview = await previewFile('pdf')
    expect(pdfPreview).toMatchObject({ success: true, type: 'application/pdf' })
    expect(Buffer.from(pdfPreview.data)).toEqual(pdf)
    await expect(previewFile('fakepdf')).resolves.toMatchObject({ success: false })

    const download = { ...input, attachmentId: 'document' }
    expect(await f.ask('attachment-download', download, { ...event, senderFrame: {} })).toMatchObject({ success: false })
    expect(choose).not.toHaveBeenCalled()
    expect(await f.ask('attachment-download', download)).toEqual({ success: true })
    expect(choose).toHaveBeenCalledWith('report.bin', f.directory)
    const destination = path.join(f.directory, 'download.bin')
    expect(fs.readFileSync(destination).equals(original)).toBe(true)
    interrupted = true
    expect((await f.ask('attachment-download', download)).success).toBe(false)
    expect(fs.readFileSync(destination).equals(original)).toBe(true)
    expect(fs.readdirSync(f.directory).some(name => name.endsWith('.part'))).toBe(false)

    choose.mockReturnValueOnce(null)
    const requests = f.fetchImpl.mock.calls.length
    expect(await f.ask('attachment-download', download)).toEqual({ success: true, cancelled: true })
    expect(f.fetchImpl).toHaveBeenCalledTimes(requests)
    await f.ask('history-close', roomView.viewId)
    expect((await f.ask('attachment-download', download)).success).toBe(false)
    expect((await previewFile('text')).success).toBe(false)
  })

  it('edits and deletes only an owned message from the open room and applies confirmed changes without the socket', async () => {
    let own = { _id: 'mine', rid: 'room1', ts: sampleTime, msg: '원문', u: { _id: 'user1', username: 'tester' } }
    const other = { ...own, _id: 'other', u: { _id: 'user2', username: 'colleague' } }
    const requests = []
    const f = fixture(async (raw, options) => {
      const pathname = new URL(raw).pathname
      if (pathname.endsWith('/me')) return Response.json({ _id: 'user1', username: 'tester' })
      if (pathname.endsWith('/subscriptions.get')) return Response.json({ update: [{ rid: 'room1', t: 'd' }] })
      if (options.method !== 'POST') return Response.json({ messages: [own, other].filter(Boolean) })
      const data = JSON.parse(options.body)
      requests.push({ pathname, data })
      if (pathname.endsWith('/chat.update')) {
        if (data.text === '차단') return Response.json({ success: false, errorType: 'error-message-editing-blocked' }, { status: 400 })
        own = { ...own, msg: data.text, _updatedAt: '2026-12-01T09:01:00.000Z' }
        return Response.json({ success: true, message: own })
      }
      own = null
      return Response.json({ success: true, _id: data.msgId })
    })
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    const edit = { ...roomView, messageId: 'mine', kind: 'edit', originalText: '원문', text: '수정한 내용' }
    const remove = { ...roomView, messageId: 'mine', kind: 'delete' }
    expect((await f.ask('change-message', edit)).success).toBe(false)
    await f.ask('history', { ...roomView, start: true })
    expect((await f.ask('change-message', { ...edit, messageId: 'other' })).success).toBe(false)
    expect((await f.ask('change-message', { ...remove, messageId: 'other' })).success).toBe(false)
    expect((await f.ask('change-message', { ...edit, originalText: '다른 본문' })).success).toBe(false)
    expect((await f.ask('change-message', { ...edit, text: '  ' })).success).toBe(false)
    expect((await f.ask('change-message', remove, { ...event, senderFrame: {} })).success).toBe(false)
    expect(requests).toEqual([])
    expect(await f.ask('change-message', { ...edit, text: '차단' })).toMatchObject({ success: false, error: expect.stringContaining('수정 시간이') })
    expect(await f.ask('change-message', edit)).toEqual({ success: true })
    expect(f.notify).toHaveBeenCalledWith('rocketchat-room-sync', expect.objectContaining({
      viewId, added: [], removed: [], updated: [expect.objectContaining({ id: 'mine', text: edit.text })]
    }), event.sender)
    expect(await f.ask('change-message', remove)).toEqual({ success: true })
    expect(f.notify).toHaveBeenCalledWith('rocketchat-room-sync', { viewId, added: [], removed: ['mine'], updated: [] }, event.sender)
    expect((await f.ask('change-message', remove)).success).toBe(false)
    expect(requests.slice(-2)).toEqual([
      { pathname: '/api/v1/chat.update', data: { roomId: 'room1', msgId: 'mine', text: edit.text, previewUrls: [] } },
      { pathname: '/api/v1/chat.delete', data: { roomId: 'room1', msgId: 'mine' } }
    ])
  })

  it('requires the configured account and does not reuse its token for a different server', async () => {
    const f = fixture()
    expect(await f.ask('settings-save', settingsInput)).toEqual({ success: true, username: 'tester' })
    expect(await f.ask('settings-get')).not.toHaveProperty('token')
    expect((await f.ask('settings-save', { ...settingsInput, baseUrl: 'https://other.example.com', token: '' })).success).toBe(false)
    expect(f.fetchImpl).toHaveBeenCalledOnce()
    const rejected = fixture(async () => Response.json({ _id: 'different', username: 'tester' }))
    expect((await rejected.ask('settings-save', settingsInput)).success).toBe(false)
    expect(await rejected.ask('settings-get')).toMatchObject({ enabled: false, hasToken: false })
  })

  it('keeps the room preferences key across token changes and gives a different server its own key', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const key = () => f.notify.mock.lastCall?.[1].accountKey
    await f.ask('settings-save', settingsInput)
    expect(key()).toBeUndefined()
    await f.ask('rooms')
    const first = key()
    expect(first).toMatch(/^[0-9a-f]{64}$/)
    await f.ask('settings-save', { ...settingsInput, token: 'updated-test-token' })
    await f.ask('rooms')
    expect(key()).toBe(first)
    await f.ask('settings-save', { ...settingsInput, baseUrl: 'https://other.example.com' })
    await f.ask('rooms')
    expect(key()).toMatch(/^[0-9a-f]{64}$/)
    expect(key()).not.toBe(first)
  })

  it('keeps room counts current through the account stream and stops periodic list requests while subscribed', async () => {
    vi.useFakeTimers()
    const connect = vi.fn()
    const subscriptions = vi.fn(() => [{ _id: 'sub1', rid: 'room1', t: 'd', name: 'hana', unread: 3 }])
    const f = fixture(async raw => {
      const url = new URL(raw)
      if (url.pathname.endsWith('/me')) return Response.json({ _id: 'user1', username: 'tester' })
      return Response.json({ update: subscriptions() })
    }, null, connect)
    await f.ask('settings-save', settingsInput)
    const first = connect.mock.lastCall[0]
    first.onReady()
    await vi.advanceTimersByTimeAsync(1)
    const latest = () => f.notify.mock.lastCall[1]
    expect(latest()).toMatchObject({ unread: 3, rooms: [{ id: 'room1' }] })
    expect(latest().rooms[0]).not.toHaveProperty('subscriptionId')
    first.onEvent('subscriptions-changed', ['updated', { _id: 'sub1', unread: 8, userMentions: 1 }])
    first.onEvent('user-status', [['peer', 'hana', 1]])
    expect(latest()).toMatchObject({ unread: 8, rooms: [{ id: 'room1', mentions: 1, presence: 'online' }] })
    await vi.advanceTimersByTimeAsync(65_000)
    expect(subscriptions).toHaveBeenCalledOnce()
    expect(await f.ask('rooms')).toMatchObject({ rooms: [{ id: 'room1', unread: 8 }] })
    expect(subscriptions).toHaveBeenCalledOnce()
    first.onClose()
    await vi.advanceTimersByTimeAsync(2000)
    connect.mock.lastCall[0].onReady()
    subscriptions.mockReturnValueOnce([{ _id: 'sub1', rid: 'room1', t: 'd', name: 'hana', unread: 9 }])
    await vi.advanceTimersByTimeAsync(1)
    expect(subscriptions).toHaveBeenCalledTimes(2)
    expect(latest().unread).toBe(9)
    connect.mock.lastCall[0].onEvent('subscriptions-changed', ['removed', { _id: 'sub1' }])
    expect(latest()).toMatchObject({ rooms: [], unread: 0 })
    f.lock()
    expect(first.signal.aborted).toBe(true)
  })

  it.each([
    ['unread text and a mention', { t: 'd', unread: 1, userMentions: 1 }],
    ['an unread discussion reply with no unread count', { t: 'p', prid: 'channel1', unread: 0, tunread: ['old'] }]
  ])('acknowledges the visible latest message with %s and throttles repeat reads', async (_case, subscription) => {
    vi.useFakeTimers()
    const recorded = []
    const room = { rid: 'room1', ...subscription, alert: true }
    const f = fixture(async (raw, options) => {
      const endpoint = new URL(raw).pathname
      if (endpoint.endsWith('/me')) return Response.json({ _id: 'user1', username: 'tester' })
      if (endpoint.endsWith('/subscriptions.get')) return Response.json({ update: [room] })
      if (endpoint.endsWith('/subscriptions.read')) {
        recorded.push(JSON.parse(options.body))
        return Response.json({ success: true })
      }
      return Response.json({ messages: [
        { _id: 'old', ts: '2026-12-01T08:00:00Z' }, { _id: 'latest', ts: sampleTime, tmid: 'old' }
      ] })
    })
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    const candidate = { ...roomView, messageId: 'latest' }
    expect(await f.ask('read-room', candidate)).toMatchObject({ success: false })
    await f.ask('history', { ...roomView, start: true })
    expect(await f.ask('read-room', { ...candidate, messageId: 'old' })).toMatchObject({ success: false })
    expect(await f.ask('read-room', candidate)).toEqual({ success: true })
    expect(recorded).toEqual([{ rid: 'room1', readThreads: true }])
    expect(f.notify.mock.lastCall[1]).toMatchObject({ unread: 0, rooms: [{ alert: false, unread: 0, mentions: 0 }] })
    await f.ask('rooms')
    expect(await f.ask('read-room', candidate)).toEqual({ success: true, retryIn: 7000 })
    expect(recorded).toHaveLength(1)
  })

  it('syncs the open view while older pages load and reconciles edits and deletes without duplicate pushes', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(sampleTime))
    const row = (id, ts, msg) => ({ _id: id, rid: 'room1', ts, msg })
    const old = row('old', '2026-12-01T08:00:00.000Z', '이전 내용')
    const late = row('late', '2026-12-01T09:00:02.000Z', '새 메시지')
    const known = row('known', sampleTime, '현재 글')
    const move = row('move', sampleTime, '삭제될 글')
    const oldRemoved = row('older', old.ts, '이전 삭제')
    let syncCalls = 0
    const f = fixture(async raw => {
      const url = new URL(raw)
      if (url.pathname.endsWith('/me')) return Response.json({ _id: 'user1', username: 'tester' })
      if (url.pathname.endsWith('/subscriptions.get')) return Response.json({ update: [{ rid: 'room1', t: 'd' }] })
      if (url.pathname.endsWith('/chat.syncMessages')) {
        syncCalls++
        return Response.json({ result: {
          updated: [late, { ...known, msg: '바뀐 글' }, { ...old, msg: '바뀐 이전 글' }],
          deleted: [{ _id: move._id }, { _id: oldRemoved._id }]
        } })
      }
      return Response.json({ messages: url.searchParams.has('latest') ? [old, oldRemoved] : [known, move] })
    })
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    await vi.advanceTimersByTimeAsync(4000)
    expect(syncCalls).toBe(0)
    await f.ask('history', { ...roomView, start: true })
    await vi.advanceTimersByTimeAsync(7000)
    const changes = () => f.notify.mock.calls.filter(([channel]) => channel === 'rocketchat-room-sync').map(([, data]) => data)
    expect(changes()).toMatchObject([{
      viewId, added: [{ id: late._id }], updated: [{ id: known._id, text: '바뀐 글' }], removed: [move._id]
    }])
    expect(await f.ask('history', roomView)).toMatchObject({ messages: [{ id: old._id, text: '바뀐 이전 글' }] })
    expect(await f.ask('compose', { ...roomView, messageIds: [late._id] })).toMatchObject({ success: true, included: [late._id] })
    expect(await f.ask('compose', { ...roomView, messageIds: [move._id] })).toMatchObject({ success: false })
    await vi.advanceTimersByTimeAsync(7000)
    expect(changes()).toHaveLength(1)
    await f.ask('history-close', viewId)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(syncCalls).toBe(2)
  })

  it('retries a temporary sync error with the same cursor and aborts the in-flight read when locked', async () => {
    vi.useFakeTimers()
    const cursors = []
    let syncSignal
    let finishSync
    const f = fixture(async (raw, options) => {
      const url = new URL(raw)
      if (url.pathname.endsWith('/me')) return Response.json({ _id: 'user1', username: 'tester' })
      if (url.pathname.endsWith('/subscriptions.get')) return Response.json({ update: [{ rid: 'room1', t: 'd' }] })
      if (!url.pathname.endsWith('/chat.syncMessages')) return Response.json({ messages: [] })
      cursors.push(url.searchParams.get('lastUpdate'))
      if (cursors.length === 1) return new Response(null, { status: 503 })
      syncSignal = options.signal
      return await new Promise(resolve => { finishSync = resolve })
    })
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    await f.ask('history', { ...roomView, start: true })
    const changes = () => f.notify.mock.calls.filter(([channel]) => channel === 'rocketchat-room-sync')
    await vi.advanceTimersByTimeAsync(7000)
    expect(changes()).toMatchObject([['rocketchat-room-sync', { viewId, error: expect.any(String) }, event.sender]])
    await vi.advanceTimersByTimeAsync(14_000)
    expect(cursors).toEqual([cursors[0], cursors[0]])
    f.lock()
    expect(syncSignal.aborted).toBe(true)
    finishSync(Response.json({ result: { updated: [{ _id: 'stale', rid: 'room1', ts: sampleTime }], deleted: [] } }))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(changes()).toHaveLength(1)
    expect(cursors).toHaveLength(2)
  })

  it('suspends periodic reads while subscribed and catches up after reconnect without overwriting newer events', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(sampleTime))
    const connect = vi.fn()
    const updates = vi.fn()
    const f = fixture(async raw => {
      const url = new URL(raw)
      if (url.pathname.endsWith('/me')) return Response.json({ _id: 'user1', username: 'tester' })
      if (url.pathname.endsWith('/subscriptions.get')) return Response.json({ update: [{ rid: 'room1', t: 'd' }] })
      if (!url.pathname.endsWith('/chat.syncMessages')) return Response.json({ messages: [] })
      return Response.json({ result: { updated: updates(url.searchParams.get('lastUpdate')) ?? [], deleted: [] } })
    }, connect)
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    await f.ask('history', { ...roomView, start: true })
    const first = connect.mock.lastCall[0]
    first.onReady()
    await vi.advanceTimersByTimeAsync(1)
    const row = (_id, msg, offset = 0) => ({ _id, rid: 'room1', ts: sampleTime, msg,
      _updatedAt: new Date(Date.now() + offset).toISOString() })
    first.onChange({ raw: row('live', '실시간으로 받은 글') })
    first.onActivity('hana', true)
    expect(f.notify).toHaveBeenLastCalledWith('rocketchat-room-sync', { viewId, typing: ['hana'] }, event.sender)
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.notify).toHaveBeenLastCalledWith('rocketchat-room-sync', { viewId, typing: [] }, event.sender)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(updates).toHaveBeenCalledOnce()
    first.onClose()
    await vi.advanceTimersByTimeAsync(2000)
    expect(connect).toHaveBeenCalledTimes(2)
    const second = connect.mock.lastCall[0]
    second.onReady()
    second.onChange({ raw: row('live', '재접속한 뒤 수정된 글') })
    updates.mockReturnValueOnce([row('live', '뒤늦게 받은 옛 내용', -1000), row('gap', '끊긴 사이 들어온 글')])
    await vi.advanceTimersByTimeAsync(1)
    expect(updates).toHaveBeenCalledTimes(2)
    const draft = await f.ask('compose', { ...roomView, messageIds: ['live', 'gap'] })
    expect(draft.text).toContain('재접속한 뒤 수정된 글')
    expect(draft.text).toContain('끊긴 사이 들어온 글')
    expect(draft.text).not.toContain('뒤늦게 받은 옛 내용')
    await f.ask('history-close', viewId)
    expect(second.signal.aborted).toBe(true)
    second.onClose()
    await vi.advanceTimersByTimeAsync(35_000)
    expect(connect).toHaveBeenCalledTimes(2)
    expect(updates).toHaveBeenCalledTimes(2)
  })

  it('composes only messages main has read in that room and strips attachment links', async () => {
    const f = fixture()
    await f.ask('settings-save', settingsInput)
    expect((await f.ask('history', { ...roomView, start: true })).success).toBe(false)
    await f.ask('rooms')
    expect((await f.ask('history', { ...roomView, roomId: 'unlisted', start: true })).success).toBe(false)
    expect((await f.ask('history', roomView)).success).toBe(false)
    const page = await f.ask('history', { ...roomView, start: true })
    expect(page).toMatchObject({ success: true, done: false, messages: [{ attachments: [{ title: '상태표', kind: 'file' }] }] })
    expect(page.messages[0].attachments[0]).not.toHaveProperty('link')
    expect((await f.ask('compose', { ...roomView, messageIds: ['msg2'] })).success).toBe(false)
    expect((await f.ask('compose', { ...roomView, messageIds: ['made-up'] })).success).toBe(false)
    const result = await f.ask('compose', { ...roomView, messageIds: ['msg1', 'msg1'] })
    expect(result).toMatchObject({ success: true, included: ['msg1'], dropped: 0 })
    expect(result.text).toContain('password: ***')
    expect(result.text).not.toContain('sample-secret')
    f.lock()
    f.unlock()
    expect((await f.ask('compose', { ...roomView, messageIds: ['msg1'] })).success).toBe(false)
  })

  it('downloads only checked originals at send time and keeps a failed draft available for retry', async () => {
    const data = new Uint8Array([255, 0, 42])
    const f = fixture(async (url) => {
      const endpoint = new URL(url).pathname
      if (endpoint.endsWith('/me')) return Response.json({ _id: 'user1', username: 'tester' })
      if (endpoint.endsWith('/subscriptions.get')) return Response.json({ update: [{ rid: 'room1', t: 'd' }] })
      if (endpoint.startsWith('/file-upload/ok/')) return new Response(data)
      if (endpoint.startsWith('/file-upload/missing/')) return new Response(null, { status: 404 })
      return Response.json({ messages: [{
        _id: 'msg1', ts: sampleTime, msg: '첨부 확인', u: { username: 'tester' },
        attachments: [
          { title: '원본', title_link: '/file-upload/ok/report.bin?token=embedded', size: data.length },
          { title: '삭제된 파일', title_link: '/file-upload/missing/missing.pdf' },
          { title: '외부 링크', title_link: 'https://other.example.com/file-upload/external/unsafe.pdf' }
        ]
      }] })
    })
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    await f.ask('history', { ...roomView, start: true })
    const result = await f.ask('compose', { ...roomView, messageIds: ['msg1'] })
    expect(result).toMatchObject({ success: true, unavailable: 1, attachments: [{ name: 'report.bin', size: 3 }, { name: 'missing.pdf' }] })
    expect(result.attachments[0]).not.toHaveProperty('link')
    // login check, room list, the server's name setting and the history: no file yet
    expect(f.fetchImpl).toHaveBeenCalledTimes(4)
    await f.ask('history-close', viewId)
    const [present, missing] = result.attachments.map(file => file.id)
    const send = { draftId: result.id, to: 'codex-1', text: '편집한 내용' }
    expect((await f.ask('send-to-agent', { ...send, attachmentIds: ['arbitrary-id'] })).success).toBe(false)
    expect(f.fetchImpl).toHaveBeenCalledTimes(4)
    expect(await f.ask('send-to-agent', { ...send, attachmentIds: [present, missing] })).toMatchObject({
      success: false, error: expect.stringContaining('missing.pdf')
    })
    expect(f.sendToAgent).not.toHaveBeenCalled()
    expect(await f.ask('send-to-agent', { ...send, attachmentIds: [present] })).toEqual({ success: true })
    expect(f.sendToAgent).toHaveBeenCalledExactlyOnceWith(
      { to: 'codex-1', text: send.text, folder: undefined, files: [{ name: 'report.bin', data: Buffer.from(data) }] },
      expect.any(Function)
    )
    expect(f.fetchImpl).toHaveBeenLastCalledWith('https://example.com/file-upload/ok/report.bin', expect.objectContaining({
      headers: expect.objectContaining({ 'X-Auth-Token': settingsInput.token }), redirect: 'error'
    }))
    expect((await f.ask('send-to-agent', { ...send, attachmentIds: [present] })).success).toBe(false)
  })

  it('aborts a pending history read and prevents continuation after closing its view', async () => {
    let signal
    const f = fixture(async (url, options) => {
      const endpoint = new URL(url).pathname
      if (endpoint.endsWith('/me')) return Response.json({ _id: 'user1', username: 'tester' })
      if (endpoint.endsWith('/subscriptions.get')) return Response.json({ update: [{ rid: 'room1', t: 'd' }] })
      signal = options.signal
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    })
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    const pending = f.ask('history', { ...roomView, start: true })
    expect(signal.aborted).toBe(false)
    await f.ask('history-close', viewId)
    expect(signal.aborted).toBe(true)
    expect((await pending).success).toBe(false)
    expect((await f.ask('history', roomView)).success).toBe(false)
  })

  const typingFixture = async realName => {
    const setTyping = vi.fn(() => true)
    let stream
    const f = fixture(async raw => {
      const endpoint = new URL(raw).pathname.split('/').at(-1)
      if (endpoint === 'me') return Response.json({ _id: 'user1', username: 'tester', name: '홍길동' })
      if (endpoint === 'subscriptions.get') return Response.json({ update: [{ rid: 'room1', t: 'd' }] })
      if (endpoint === 'settings.public') return Response.json({ settings: [{ _id: 'UI_Use_Real_Name', value: realName }] })
      if (endpoint === 'chat.syncMessages') return Response.json({ result: { updated: [], deleted: [] } })
      return Response.json({ messages: [] })
    }, callbacks => { stream = callbacks; return { setTyping } })
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    await f.ask('history', { ...roomView, start: true })
    stream.onReady()
    await new Promise(resolve => setTimeout(resolve, 0))
    return { f, setTyping, stream }
  }

  it.each([[true, '홍길동'], [false, 'tester']])('announces typing under the name the server checks (real names: %s)', async (realName, expected) => {
    const { f, setTyping } = await typingFixture(realName)
    await f.ask('typing', { ...roomView, active: true })
    await f.ask('typing', { ...roomView, active: false })
    expect(setTyping.mock.calls).toEqual([[expected, true], [expected, false]])
  })

  it('does not show my own typing when the server names people by real name', async () => {
    const { f, stream } = await typingFixture(true)
    f.notify.mockClear()
    stream.onActivity('홍길동', true)
    stream.onActivity('tester', true)
    expect(f.notify).not.toHaveBeenCalled()
    stream.onActivity('김하나', true)
    expect(f.notify).toHaveBeenLastCalledWith('rocketchat-room-sync', { viewId, typing: ['김하나'] }, event.sender)
  })

  it('stays silent about typing until the server setting is known', async () => {
    const setTyping = vi.fn(() => true)
    let stream
    const f = fixture(async raw => {
      const endpoint = new URL(raw).pathname.split('/').at(-1)
      if (endpoint === 'me') return Response.json({ _id: 'user1', username: 'tester', name: '홍길동' })
      if (endpoint === 'subscriptions.get') return Response.json({ update: [{ rid: 'room1', t: 'd' }] })
      if (endpoint === 'settings.public') return Response.json({ success: false }, { status: 500 })
      if (endpoint === 'chat.syncMessages') return Response.json({ result: { updated: [], deleted: [] } })
      return Response.json({ messages: [] })
    }, callbacks => { stream = callbacks; return { setTyping } })
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    expect(await f.ask('history', { ...roomView, start: true })).toMatchObject({ success: true })
    stream.onReady()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(await f.ask('typing', { ...roomView, active: true })).toEqual({ success: true })
    expect(setTyping).not.toHaveBeenCalled()
  })

  it('asks the new server for its name setting even when a room was read while the account was being checked', async () => {
    const setTyping = vi.fn(() => true)
    let stream
    let finishLogin
    const f = fixture(async (raw, options) => {
      const endpoint = new URL(raw).pathname.split('/').at(-1)
      const userId = options.headers['X-User-Id']
      const account = Response.json({ _id: userId, username: 'tester', name: '홍길동' })
      if (endpoint === 'me') return userId === 'user2' ? new Promise(resolve => { finishLogin = () => resolve(account) }) : account
      if (endpoint === 'subscriptions.get') return Response.json({ update: [{ rid: 'room1', t: 'd' }] })
      if (endpoint === 'settings.public') return Response.json({ settings: [{ _id: 'UI_Use_Real_Name', value: userId === 'user1' }] })
      if (endpoint === 'chat.syncMessages') return Response.json({ result: { updated: [], deleted: [] } })
      return Response.json({ messages: [] })
    }, callbacks => { stream = callbacks; return { setTyping } })
    const openRoom = async view => {
      await f.ask('rooms')
      await f.ask('history', { ...view, start: true })
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    await f.ask('settings-save', settingsInput)
    const saving = f.ask('settings-save', { ...settingsInput, userId: 'user2' })
    await openRoom(roomView)
    finishLogin()
    await saving
    const reopened = { ...roomView, viewId: '00000000-0000-4000-8000-000000000002' }
    await openRoom(reopened)
    stream.onReady()
    await f.ask('typing', { ...reopened, active: true })
    expect(setTyping).toHaveBeenLastCalledWith('tester', true)
  })

  it('sends only from the matching unlocked room view, reuses a draft ID, and caches its echo for agent selection', async () => {
    const posts = []
    const f = fixture(async (url, options) => {
      const endpoint = new URL(url).pathname
      if (endpoint.endsWith('/me')) return Response.json({ _id: 'user1', username: 'tester' })
      if (endpoint.endsWith('/subscriptions.get')) return Response.json({ update: [
        { rid: 'room1', t: 'd' }, { rid: 'room2', t: 'p', encrypted: true }
      ] })
      if (endpoint.endsWith('/chat.sendMessage')) {
        const { message } = JSON.parse(options.body)
        posts.push(message)
        return Response.json({ message: { ...message, ts: sampleTime, u: { _id: 'user1', username: 'tester' } } })
      }
      return Response.json({ messages: [] })
    })
    const input = { ...roomView, draftId: '00000000-0000-4000-8000-000000000009', text: '첫 줄\n  다음 줄' }
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    expect((await f.ask('send-message', input)).success).toBe(false)
    await f.ask('history', { ...roomView, start: true })
    expect((await f.ask('send-message', input, { ...event, senderFrame: {} })).success).toBe(false)
    expect((await f.ask('send-message', { ...input, roomId: 'room2' })).success).toBe(false)
    expect((await f.ask('send-message', { ...input, text: '\n  ' })).success).toBe(false)
    const sent = await f.ask('send-message', input)
    expect(sent).toMatchObject({ success: true, message: { text: input.text } })
    expect(await f.ask('send-message', input)).toEqual(sent)
    expect(await f.ask('compose', { ...roomView, messageIds: [sent.message.id] })).toMatchObject({ success: true })

    const secureView = { roomId: 'room2', viewId: '00000000-0000-4000-8000-000000000002' }
    await f.ask('history', { ...secureView, start: true })
    expect((await f.ask('send-message', { ...input, ...secureView })).error).toContain('종단간 암호화')
    f.lock()
    expect((await f.ask('send-message', input)).success).toBe(false)
    expect(posts).toEqual([{ _id: sent.message.id, rid: 'room1', msg: input.text }])
  })

  it('seals the unsent text and restores its reply only for the original account and room', async () => {
    const reply = { _id: 'oldReply', rid: 'room1', ts: sampleTime, msg: '이전 글', u: { _id: 'user1', username: 'tester' } }
    const f = fixture(async (raw, options) => {
      const endpoint = new URL(raw).pathname.split('/').at(-1)
      if (endpoint === 'me') return Response.json({ _id: options.headers['X-User-Id'], username: 'tester' })
      if (endpoint === 'subscriptions.get') return Response.json({ update: [{ rid: 'room1', t: 'd' }, { rid: 'room2', t: 'd' }] })
      if (endpoint === 'chat.getMessage') return Response.json({ message: reply })
      return Response.json({ messages: [] })
    })
    const draft = { id: '00000000-0000-4000-8000-000000000009', text: '아직 보내지 않은 메시지', replyToId: reply._id }
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    await f.ask('history', { ...roomView, start: true })
    const requests = f.fetchImpl.mock.calls.length
    expect(await f.ask('room-draft', { ...roomView, draft })).toEqual({ success: true })
    await f.ask('history-close', viewId)
    expect(f.fetchImpl).toHaveBeenCalledTimes(requests)
    expect(fs.readFileSync(path.join(f.directory, 'rocketchat-drafts.json'), 'utf8')).not.toContain(draft.text)
    const secondRoom = { ...roomView, roomId: 'room2' }
    expect(await f.ask('history', { ...secondRoom, start: true })).not.toHaveProperty('roomDraft')
    await f.ask('settings-save', { ...settingsInput, userId: 'user2' })
    await f.ask('rooms')
    expect(await f.ask('history', { ...roomView, start: true })).not.toHaveProperty('roomDraft')
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    expect(await f.ask('history', { ...roomView, start: true })).toMatchObject({ roomDraft: {
      id: draft.id, text: draft.text, reply: { id: reply._id, text: reply.msg }
    } })
    expect(await f.ask('room-draft', { ...roomView, draft: null })).toEqual({ success: true })
    await f.ask('history-close', viewId)
    expect(await f.ask('history', { ...roomView, start: true })).not.toHaveProperty('roomDraft')
  })

  it('restricts search to the open room and preserves a rate-limited request for manual retry', async () => {
    let requests = 0
    const f = fixture(async raw => {
      const url = new URL(raw)
      if (url.pathname.endsWith('/me')) return Response.json({ _id: 'user1', username: 'tester' })
      if (url.pathname.endsWith('/subscriptions.get')) return Response.json({ update: [{ rid: 'room1', t: 'd' }] })
      if (!url.pathname.endsWith('/chat.search')) return Response.json({ messages: [] })
      expect(url.searchParams.get('roomId')).toBe('room1')
      expect(url.searchParams.get('searchText')).toBe('오래된 글')
      if (++requests === 1) return Response.json({ success: false }, { status: 429 })
      const message = { _id: 'older', rid: 'room1', ts: sampleTime, msg: '오래된 글' }
      return Response.json({ messages: [message, { ...message, _id: 'foreign', rid: 'room2' }, { ...message, _id: 'hidden', _hidden: true }] })
    })
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    await f.ask('history', { ...roomView, start: true })
    const input = { ...roomView, query: ' 오래된 글 ' }
    expect(await f.ask('search', { ...input, roomId: 'room2' })).toMatchObject({ success: false })
    expect(await f.ask('search', input)).toMatchObject({ success: false, error: expect.stringContaining('검색 요청이 제한') })
    expect(requests).toBe(1)
    expect(await f.ask('search', input)).toMatchObject({ success: true, messages: [{ id: 'older' }], nextOffset: 3 })
    expect(await f.ask('search-context', { ...roomView, messageId: 'foreign' })).toMatchObject({ success: false })
  })

  it('limits bursts and rolling minute totals across rooms without making extra send requests', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.parse(sampleTime)
    vi.setSystemTime(start)
    const socketSend = vi.fn()
    const sendMessage = vi.fn()
    const f = fixture(async (raw, options) => {
      const endpoint = new URL(raw).pathname.split('/').at(-1)
      if (endpoint === 'me') return Response.json({ _id: 'user1', username: 'tester' })
      if (endpoint === 'subscriptions.get') return Response.json({ update: [{ rid: 'room1', t: 'd' }, { rid: 'room2', t: 'd' }] })
      if (endpoint === 'chat.sendMessage') {
        const { message } = JSON.parse(options.body)
        sendMessage(message)
        return Response.json({ message: { ...message, ts: new Date().toISOString(), u: { _id: 'user1', username: 'tester' } } })
      }
      return Response.json({ messages: [] })
    }, () => ({ sendMessage: socketSend, setTyping: () => true }))
    const secondRoom = { roomId: 'room2', viewId: '00000000-0000-4000-8000-000000000002' }
    const send = (view, index) => f.ask('send-message', {
      ...view, draftId: '00000000-0000-4000-8000-000000000009', text: '메시지 ' + index
    })
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    await f.ask('history', { ...roomView, start: true })
    for (let index = 0; index < 5; index++) expect(await send(roomView, index)).toMatchObject({ success: true })
    expect(await send(roomView, 4)).toMatchObject({ success: true })
    await f.ask('history', { ...secondRoom, start: true })
    expect(await send(secondRoom, 5)).toMatchObject({ success: false, retryIn: 1000 })
    expect(sendMessage).toHaveBeenCalledTimes(5)

    for (let second = 1; second < 6; second++) {
      vi.setSystemTime(start + second * 1000)
      for (let index = 0; index < 5; index++) expect(await send(secondRoom, second * 5 + index)).toMatchObject({ success: true })
    }
    vi.setSystemTime(start + 6000)
    expect(await send(secondRoom, 30)).toMatchObject({ success: false, retryIn: 54_000 })
    expect(sendMessage).toHaveBeenCalledTimes(30)
    vi.setSystemTime(start + 60_000)
    expect(await send(secondRoom, 30)).toMatchObject({ success: true })
    expect(sendMessage).toHaveBeenCalledTimes(31)
    expect(socketSend).not.toHaveBeenCalled()
  })

  it('only replies inside the active room and reuses the parent thread for a reply to a reply', async () => {
    const posts = []
    const f = fixture(async (url, options) => {
      const target = new URL(url)
      const endpoint = target.pathname.split('/').at(-1)
      const message = { rid: 'room1', ts: sampleTime, msg: '글', u: { _id: 'user1', username: 'tester' } }
      if (endpoint === 'me') return Response.json({ _id: 'user1', username: 'tester' })
      if (endpoint === 'subscriptions.get') return Response.json({ update: [{ rid: 'room1', t: 'd' }, { rid: 'room2', t: 'p' }] })
      if (endpoint === 'im.history') return Response.json({ messages: [
        { ...message, _id: 'reply1', tmid: 'root1' }, { ...message, _id: 'reply2', tmid: 'root2' }
      ] })
      if (endpoint === 'chat.getMessage') {
        const _id = target.searchParams.get('msgId')
        return Response.json({ message: { ...message, _id, rid: _id === 'root1' ? 'room1' : 'room2' } })
      }
      const sent = JSON.parse(options.body).message
      posts.push(sent)
      return Response.json({ message: { ...message, ...sent } })
    })
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    await f.ask('history', { ...roomView, start: true })
    const input = { ...roomView, draftId: '00000000-0000-4000-8000-000000000009', text: '답글' }
    expect((await f.ask('send-message', { ...input, replyToId: 'unloaded' })).success).toBe(false)
    expect((await f.ask('send-message', { ...input, replyToId: 'reply2' })).success).toBe(false)
    expect(posts).toHaveLength(0)
    const sent = await f.ask('send-message', { ...input, replyToId: 'reply1' })
    expect(sent).toMatchObject({ success: true, message: { text: '답글', threadId: 'root1' } })
    expect(await f.ask('send-message', { ...input, replyToId: 'reply1' })).toEqual(sent)
    expect((await f.ask('send-message', input)).message.id).not.toBe(sent.message.id)
    expect(posts).toMatchObject([{ tmid: 'root1' }, { rid: 'room1' }])
  })

  it('loads only replies from the open thread, syncs changes, and quotes a reply with its Rocket.Chat link', async () => {
    const raw = { rid: 'room1', ts: sampleTime, u: { _id: 'user2', username: 'hana' } }
    const root = { ...raw, _id: 'root1', msg: '원글', tcount: 2 }
    const reply = { ...raw, _id: 'reply1', tmid: root._id, msg: '인용할 답글' }
    const earlier = { ...raw, _id: 'reply2', tmid: root._id, msg: '이전 답글' }
    const posted = []
    let stream
    const f = fixture(async (input, options) => {
      const url = new URL(input)
      switch (url.pathname.split('/').at(-1)) {
        case 'me': return Response.json({ _id: 'user1', username: 'tester' })
        case 'subscriptions.get': return Response.json({ update: [{ rid: 'room1', t: 'd' }, { rid: 'room2', t: 'p' }] })
        case 'im.history': return Response.json({ messages: [root] })
        case 'chat.getMessage': return Response.json({ message: root })
        case 'chat.getThreadMessages': {
          expect(url.searchParams.get('tmid')).toBe(root._id)
          const offset = Number(url.searchParams.get('offset'))
          return Response.json({ offset, total: 3, messages: offset ? [earlier] : [reply, { ...earlier, rid: 'room2' }] })
        }
        case 'chat.sendMessage': {
          const { message } = JSON.parse(options.body)
          posted.push(message)
          const quote = 'https://example.com/direct/room1?msg=reply1'
          return Response.json({ message: { ...raw, ...message, u: { _id: 'user1' },
            attachments: [{ message_link: quote, author_name: '하나', text: reply.msg }] } })
        }
        default: return Response.json({ success: false }, { status: 404 })
      }
    }, callbacks => { stream = callbacks; return {} })
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    expect(await f.ask('history', { ...roomView, start: true })).toMatchObject({ messages: [{ replyCount: 2 }] })
    const request = { ...roomView, messageId: root._id }
    expect((await f.ask('thread-history', { ...request, roomId: 'room2' })).success).toBe(false)
    expect((await f.ask('thread-history', { ...request, messageId: 'unknown' })).success).toBe(false)
    expect(await f.ask('thread-history', request)).toMatchObject({
      success: true, root: { id: root._id, replyCount: 2 }, hasMore: true, messages: [{ id: reply._id }]
    })
    expect(await f.ask('thread-history', { ...request, more: true })).toMatchObject({
      success: true, hasMore: false, messages: [{ id: reply._id }, { id: earlier._id }]
    })
    stream.onChange({ raw: { ...reply, msg: '답글 수정' } })
    expect(f.notify).toHaveBeenCalledWith('rocketchat-room-sync', expect.objectContaining({ threadId: root._id,
      threadUpdated: [expect.objectContaining({ id: reply._id, text: '답글 수정' })] }), event.sender)
    const draft = { ...roomView, replyToId: root._id, draftId: '00000000-0000-4000-8000-000000000009', text: '인용에 대한 답장' }
    expect((await f.ask('send-message', { ...draft, quoteMessageId: 'unknown' })).success).toBe(false)
    const sent = await f.ask('send-message', { ...draft, quoteMessageId: reply._id })
    expect(posted).toEqual([expect.objectContaining({ tmid: root._id,
      msg: '[ ](https://example.com/direct/room1?msg=reply1)\n인용에 대한 답장' })])
    expect(sent).toMatchObject({ success: true, message: { body: draft.text, quotes: [{ name: '하나', text: reply.msg }], attachments: [] } })
    stream.onChange({ deleted: earlier._id })
    expect(f.notify).toHaveBeenCalledWith('rocketchat-room-sync', expect.objectContaining({ threadId: root._id, threadRemoved: [earlier._id] }), event.sender)
    await f.ask('thread-close', request)
    expect((await f.ask('send-message', { ...draft, quoteMessageId: reply._id })).success).toBe(false)
  })

  it('updates only allowed reactions and returns counts and ownership without usernames', async () => {
    const posts = []
    const raw = { _id: 'msg1', rid: 'room1', ts: sampleTime, msg: '글', reactions: { ':thumbsup:': { usernames: ['another'] } } }
    const f = fixture(async (url, options) => {
      const endpoint = new URL(url).pathname.split('/').at(-1)
      if (endpoint === 'me') return Response.json({ _id: 'user1', username: 'tester' })
      if (endpoint === 'subscriptions.get') return Response.json({ update: [{ rid: 'room1', t: 'd' }, { rid: 'room2', t: 'p' }] })
      if (endpoint === 'im.history') return Response.json({ messages: [raw, { ...raw, _id: 'foreign', rid: 'room2' }] })
      if (endpoint === 'chat.getMessage') return Response.json({ message: raw })
      const reaction = JSON.parse(options.body)
      posts.push(reaction)
      raw.reactions[reaction.emoji].usernames = reaction.shouldReact ? ['another', 'tester'] : ['another']
      return Response.json({ success: true })
    })
    await f.ask('settings-save', settingsInput)
    await f.ask('rooms')
    const history = await f.ask('history', { ...roomView, start: true })
    expect(history.messages).toHaveLength(1)
    expect(history.messages[0].reactions).toEqual([{ emoji: ':thumbsup:', count: 1, mine: false }])
    const input = { ...roomView, messageId: 'msg1', emoji: ':thumbsup:', shouldReact: true }
    expect((await f.ask('react', { ...input, messageId: 'foreign' })).success).toBe(false)
    expect((await f.ask('react', { ...input, emoji: '<script>' })).success).toBe(false)
    expect((await f.ask('react', input, { ...event, senderFrame: {} })).success).toBe(false)
    expect(posts).toHaveLength(0)
    expect((await f.ask('react', input)).message.reactions).toEqual([{ emoji: ':thumbsup:', count: 2, mine: true }])
    expect((await f.ask('react', { ...input, shouldReact: false })).message.reactions).toEqual([{ emoji: ':thumbsup:', count: 1, mine: false }])
    expect(posts).toEqual([true, false].map(shouldReact => ({ messageId: 'msg1', emoji: ':thumbsup:', shouldReact })))
  })

  it('polls at one minute, backs off, and stops on a 401 or lock', async () => {
    vi.useFakeTimers()
    const answers = [200, 500, 200, 401]
    const f = fixture(async url => {
      if (new URL(url).pathname.endsWith('/me')) return Response.json({ _id: 'user1', username: 'tester' })
      const status = answers.shift() ?? 200
      return Response.json({ update: [{ rid: 'room1', t: 'c', unread: 2 }] }, { status })
    })
    await f.ask('settings-save', settingsInput)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.notify).toHaveBeenLastCalledWith('rocketchat-unread', expect.objectContaining({ unread: 2 }))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(f.fetchImpl).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(119_999)
    expect(f.fetchImpl).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(f.fetchImpl).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(f.notify).toHaveBeenLastCalledWith('rocketchat-unread', { enabled: true, rooms: [], unread: 0, needsToken: true, roomsLoaded: false })
    await vi.advanceTimersByTimeAsync(600_000)
    expect(f.fetchImpl).toHaveBeenCalledTimes(5)
    expect((await f.ask('rooms')).success).toBe(false)
    await f.ask('settings-save', settingsInput)
    f.lock()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(f.fetchImpl).toHaveBeenCalledTimes(6)
    f.unlock()
    f.service.resume()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.fetchImpl).toHaveBeenCalledTimes(7)
  })
})
