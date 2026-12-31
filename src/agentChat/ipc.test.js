import { describe, expect, it } from 'vitest'
import { cleanChatText, registerAgentChatIpc } from './ipc.js'

it('recognizes a damaged Codex placeholder for display only, without claiming the draft is empty', async () => {
  const rule = '─'.repeat(75)
  const lines = [rule, ' AAsk Codex to do anything', rule, '←←fforaagents··??fforsshortcuts   Main [default] · 52% context left · ⚠ 1 warning · f2 to view', '']
  const screen = () => ({ lines, composer: null, approval: false })
  const read = (kind = 'codex') => harness(kind, { screen }).call('agent-chat-screen-state', 'local:1')
  expect(await read()).toEqual({ composer: null, composerVisible: true, approval: false })
  expect(await read('claude')).not.toHaveProperty('composerVisible')
  lines[3] = 'Enter to select · Esc to cancel'
  expect(await read()).not.toHaveProperty('composerVisible')
  lines[3] = '? for shortcuts'
  lines[1] = 'Select a model'
  expect(await read()).not.toHaveProperty('composerVisible')
})

function harness(kind = 'claude', { chats = {}, active = () => null, agentId = () => 'agent-1', status = () => 'idle', screen = () => null,
  sessionId = () => null, approval = () => null, duringSend = () => {}, result = { ok: true }, isLocked = () => false,
  readStoredImage = async file => Buffer.from(file), restartAgent, restartAgentStatus, claudeCommands, shell = {} } = {}) {
  const handlers = new Map()
  const ipcMain = { handle: (name, fn) => handlers.set(name, fn), on: (name, fn) => handlers.set(name, fn) }
  const sent = []
  const discarded = []
  const captures = []
  const decoded = []
  let stored = 0
  const bitmap = { getSize: () => ({ width: 10, height: 10 }), toPNG: () => Buffer.from('png') }
  const { sendCapture, clearClipboard } = registerAgentChatIpc({
    ipcMain,
    fromMainWindow: () => true,
    isLocked,
    chats,
    ...(claudeCommands && { claudeCommands }),
    notifyCapture: capture => captures.push(capture),
    shells: () => ({
      agentOf: () => ({ kind, status: status(), sessionId: sessionId() }),
      approvalOf: approval,
      chatAgentId: agentId,
      chatInputTarget: active,
      chatScreen: screen,
      restartAgent,
      restartAgentStatus,
      ...shell,
      answerApproval: async () => result,
      chatSend: async (_id, prompt, images, target, verify = () => true, { canSend = () => true } = {}) => {
        duringSend()
        if (!verify() || !canSend()) return { ok: false, reason: 'target-changed' }
        sent.push({ prompt, images, ...(target === undefined ? {} : { target }) })
        return result
      }
    }),
    clipboard: {
      read: async () => ({ text: '', image: {} }),
      readText: async () => 'plain text',
      decodeImage: async () => bitmap,
      decodeImageFile: async file => { decoded.push(file); return bitmap },
      readStoredImage,
      storeImage: () => `C:\\tmp\\shot-${++stored}.png`,
      discardImage: file => discarded.push(file)
    }
  })
  const mainFrame = {}
  const call = (name, ...args) => handlers.get(name)({ senderFrame: mainFrame, sender: { mainFrame } }, ...args)
  const callFromChild = (name, ...args) => handlers.get(name)({ senderFrame: {}, sender: { mainFrame } }, ...args)
  const paste = async () => {
    const result = await call('agent-chat-read-clipboard', 'local:1')
    expect(result).toMatchObject({ ok: true, kind: 'images' })
    expect(result.images).toHaveLength(1)
    return result.images[0].id
  }
  return { call, callFromChild, paste, sent, discarded, sendCapture, clearClipboard, captures, decoded }
}

describe('the whole list of Claude commands', () => {
  const asked = () => {
    const requests = []
    return { requests, claudeCommands: { list: async request => { requests.push(request); return [{ name: '/x' }] } } }
  }
  const shell = { claudeEnvironmentOf: () => ({ PATH: 'p' }), currentDirectory: async () => 'C:\\shell' }

  it('asks the CLI in the conversation\'s folder, or the shell\'s before the first message', async () => {
    const { requests, claudeCommands } = asked()
    const read = cwd => harness('claude', { claudeCommands, shell, chats: { cwdOf: () => cwd } }).call('agent-chat-slash-commands', 'local:1', true)
    expect(await read('C:\\talk')).toEqual([{ name: '/x' }])
    await read(null)
    expect(requests).toEqual([{ cwd: 'C:\\talk', env: { PATH: 'p' } }, { cwd: 'C:\\shell', env: { PATH: 'p' } }])
  })

  it('runs nothing while locked, from a child frame, for Codex, or before the agent is ready', async () => {
    const { requests, claudeCommands } = asked()
    const options = { claudeCommands, shell, chats: { cwdOf: () => 'C:\\talk' } }
    await harness('claude', { ...options, isLocked: () => true }).call('agent-chat-slash-commands', 'local:1', true)
    await harness('claude', options).callFromChild('agent-chat-slash-commands', 'local:1', true)
    await harness('codex', options).call('agent-chat-slash-commands', 'local:1', true)
    for (const status of ['starting', 'blocked']) await harness('claude', { ...options, status: () => status }).call('agent-chat-slash-commands', 'local:1', true)
    expect(requests).toEqual([])
  })
})

it('draws the screen again only for the unlocked main frame', async () => {
  const asked = []
  const shell = { redrawAgentScreen: async id => { asked.push(id); return true } }
  expect(await harness('claude', { shell }).call('agent-chat-redraw', 'local:1')).toBe(true)
  expect(await harness('claude', { shell }).call('agent-chat-redraw', 'x')).toBe(false)
  expect(await harness('claude', { shell }).callFromChild('agent-chat-redraw', 'local:1')).toBe(false)
  expect(await harness('claude', { shell, isLocked: () => true }).call('agent-chat-redraw', 'local:1')).toBe(false)
  expect(asked).toEqual(['local:1'])
})

describe('session restart IPC', () => {
  it('accepts only a shell ID from the unlocked main frame', async () => {
    const restarts = []
    const { call, callFromChild } = harness('codex', {
      restartAgentStatus: () => '대화 ID를 아직 확인하지 못했습니다.',
      restartAgent: async (id, _sessionOf, allowed) => {
        expect(allowed()).toBe(true)
        restarts.push(id)
        return { id: 'local:2', name: 'Shell' }
      }
    })
    expect(await call('agent-chat-restart-status', 'local:1')).toEqual({ success: false, error: '대화 ID를 아직 확인하지 못했습니다.' })
    expect(await callFromChild('agent-chat-restart-status', 'local:1')).toMatchObject({ success: false })
    expect(await callFromChild('agent-chat-restart', 'local:1')).toMatchObject({ success: false })
    expect(await call('agent-chat-restart', { shellId: 'local:1', resume: 'another conversation' })).toMatchObject({ success: false })
    expect(await harness('codex', { isLocked: () => true }).call('agent-chat-restart', 'local:1')).toMatchObject({ success: false })
    expect(await call('agent-chat-restart', 'local:1')).toEqual({ success: true, id: 'local:2', name: 'Shell' })
    expect(restarts).toEqual(['local:1'])
  })
})

describe('images dropped on the chat', () => {
  it('attaches the pictures of this PC that were dropped, as the 이미지 첨부 button does', async () => {
    const { call, decoded } = harness()
    const result = await call('agent-chat-drop-images', 'local:1', ['C:\\shots\\a.png', 'D:/b c.JPG'])
    expect(result).toMatchObject({ ok: true, kind: 'images' })
    expect(result.images).toHaveLength(2)
    expect(decoded).toEqual(['C:\\shots\\a.png', 'D:/b c.JPG'])
  })

  it('reads nothing that is not a picture on this PC (network, device, other files, too many)', async () => {
    const { call, decoded } = harness()
    for (const paths of [['\\\\server\\share\\a.png'], ['//server/a.png'], ['C:\\a.txt'], ['relative.png'], ['C:\\%TEMP%\\a.png'],
      [], 'C:\\a.png', [42], Array.from({ length: 9 }, (_, i) => `C:\\${i}.png`)]) {
      expect(await call('agent-chat-drop-images', 'local:1', paths)).toMatchObject({ ok: false })
    }
    expect(decoded).toEqual([])
  })

  it('is refused while locked for both Claude and Antigravity', async () => {
    expect(await harness('claude', { isLocked: () => true }).call('agent-chat-drop-images', 'local:1', ['C:\\a.png'])).toMatchObject({ ok: false })
    expect(await harness('antigravity', { isLocked: () => true }).call('agent-chat-drop-images', 'local:1', ['C:\\a.png'])).toMatchObject({ ok: false })
  })
})

const retryRequest = () => ({ acceptedAt: Date.now() - 15_000, transcriptId: 'a'.repeat(64), ignoreIds: [] })
const emptyTranscriptCheck = { hasTranscript: () => true, findRecordedSend: async () => null }

describe('MCP login from the latest Codex server card', () => {
  it('sends only a validated auth server from the current shell and agent', async () => {
    const shellId = 'local:1'
    let activeAgent = 'codex-1'
    let status = 'idle'
    let lines = ['›']
    const { call, callFromChild, sent } = harness('codex', {
      agentId: () => activeAgent, status: () => status,
      screen: () => ({ lines, composer: 'empty', approval: false })
    })
    let summaryId
    const login = (server, shell = shellId) => call('agent-chat-mcp-login', { shellId: shell, summaryId, server })
    const summary = { shellId, text: '/mcp' }
    expect(await login('oauth-server')).toMatchObject({ ok: false })
    expect(await call('agent-chat-send', summary)).toEqual({ ok: true })
    lines = ['› /mcp', '🔌  MCP Tools',
      '  • oauth-server: authentication required (0 tools)',
      '  • other: connected (1 tool)',
      '  • --help: authentication required (0 tools)',
      '  • spoof --environment other: authentication required (0 tools)', '›']
    const result = await call('agent-chat-command-watch', shellId)
    expect(result).toMatchObject({
      ok: true, state: 'done', output: expect.stringContaining('oauth-server'),
      mcpSummary: { id: expect.any(String), canLogin: true }
    })
    summaryId = result.mcpSummary.id
    for (const name of ['unknown', 'other', '--help', 'spoof --environment other', 'oauth-server\n/mcp', 'a'.repeat(129)]) {
      expect(await login(name)).toMatchObject({ ok: false })
    }
    expect(await login('oauth-server', 'local:2')).toMatchObject({ ok: false })
    expect(await callFromChild('agent-chat-mcp-login', { shellId, summaryId, server: 'oauth-server' })).toMatchObject({ ok: false })
    status = 'working'
    expect(await login('oauth-server')).toMatchObject({ ok: false, reason: 'busy' })
    status = 'idle'
    expect(await login('oauth-server')).toEqual({ ok: true })
    activeAgent = 'codex-2'
    expect(await login('oauth-server')).toMatchObject({ ok: false })
    expect(sent.map(({ prompt }) => prompt)).toEqual(['/mcp', '/mcp login oauth-server'])
  })

  it('retires the prior generation even when the same server appears in the new result', async () => {
    const shellId = 'local:1'
    let lines = ['›']
    const { call, sent } = harness('codex', { screen: () => ({ lines, composer: 'empty', approval: false }) })
    const summary = { shellId, text: '/mcp' }
    await call('agent-chat-send', summary)
    const output = ['› /mcp', 'MCP Tools', '  • same-server: authentication required (0 tools)']
    lines = [...output, '›']
    const prior = (await call('agent-chat-command-watch', shellId)).mcpSummary.id
    const login = summaryId => call('agent-chat-mcp-login', { shellId, summaryId, server: 'same-server' })
    const verbose = summaryId => call('agent-chat-mcp-verbose', { shellId, summaryId })
    await call('agent-chat-send', summary)
    expect(await login(prior)).toMatchObject({ ok: false })
    lines = [...output, '', ...output, '›']
    const latest = (await call('agent-chat-command-watch', shellId)).mcpSummary.id
    expect(latest).not.toBe(prior)
    expect(await login(prior)).toMatchObject({ ok: false })
    expect(await verbose(prior)).toMatchObject({ ok: false })
    expect(await login(latest)).toEqual({ ok: true })
    expect(sent.map(({ prompt }) => prompt)).toEqual(['/mcp', '/mcp', '/mcp login same-server'])
  })

  it('shows a summary without an echo and rechecks idle just before sending details', async () => {
    const shellId = 'local:1'
    let lines = ['›']
    let status = 'idle'
    let approval = null
    let becomeBusy = false
    const { call, callFromChild, sent } = harness('codex', {
      screen: () => ({ lines, composer: 'empty', approval: false }),
      status: () => status, approval: () => approval,
      duringSend: () => { if (becomeBusy) status = 'working' }
    })
    await call('agent-chat-send', { shellId, text: '/mcp' })
    lines = ['MCP Tools', '  • oauth-server: authentication required (0 tools)', '›']
    const result = await call('agent-chat-command-watch', shellId)
    expect(result).toMatchObject({
      ok: true, output: 'MCP Tools\n  • oauth-server: authentication required (0 tools)',
      mcpSummary: { id: expect.any(String), canLogin: false }
    })
    const request = { shellId, summaryId: result.mcpSummary.id }
    expect(await call('agent-chat-mcp-login', { ...request, server: 'oauth-server' })).toMatchObject({ ok: false })
    expect(await callFromChild('agent-chat-mcp-verbose', request)).toMatchObject({ ok: false })
    approval = {}
    expect(await call('agent-chat-mcp-verbose', request)).toMatchObject({ ok: false, reason: 'busy' })
    approval = null
    becomeBusy = true
    expect(await call('agent-chat-mcp-verbose', request)).toMatchObject({ ok: false, reason: 'target-changed' })
    status = 'idle'
    becomeBusy = false
    expect(await call('agent-chat-mcp-verbose', request)).toEqual({ ok: true })
    expect(sent.map(({ prompt }) => prompt)).toEqual(['/mcp', '/mcp verbose'])
  })
})

describe('subagent conversation', () => {
  it('requires the active provider target to stay consistent with the selected child', async () => {
    let target = 'Review layout'
    const record = { kind: 'claude', live: true, scope: 'parent-conversation', messages: [], identity: { id: 'a1b2' },
      child: { task: 'Review layout', uniqueTask: true, keys: ['toolu_1'] } }
    const { call, sent } = harness('claude', { active: () => target,
      chats: {
        subagentConversation: async (id, child) => id === 'local:1' && child === 'toolu_1' ? record : null,
        hasSubagentScope: (id, scope) => id === 'local:1' && scope === record.scope
      } })
    const request = { shellId: 'local:1', agentId: 'toolu_1', scope: record.scope, text: 'Check the narrow pane', mode: 'direct' }
    expect(await call('agent-chat-subagent-conversation', 'local:1', 'toolu_1')).toEqual({ mode: 'direct', messages: [], scope: record.scope })
    target = 'Another task'
    expect((await call('agent-chat-subagent-send', request)).ok).toBe(false)
    expect((await call('agent-chat-subagent-send', { ...request, shellId: 'local:2' })).ok).toBe(false)
    expect(sent).toEqual([])
    target = 'Review layout'
    expect((await call('agent-chat-subagent-send', { ...request, scope: 'previous-conversation' })).ok).toBe(false)
    expect(await call('agent-chat-subagent-send', request)).toEqual({ ok: true })
    expect(sent).toEqual([{ prompt: request.text, images: undefined, target }])
  })

  it('relays a Codex V2 follow-up only from the verified parent', async () => {
    let target = '/root/review'
    const record = { kind: 'codex', live: true, scope: 'parent-conversation', messages: [], identity: {}, child: { keys: ['/root/review'] } }
    const { call, sent } = harness('codex', { active: () => target, chats: {
      subagentConversation: async () => record, hasSubagentScope: (id, scope) => id === 'local:1' && scope === record.scope
    } })
    const request = { shellId: 'local:1', agentId: '/root/review', scope: record.scope, text: 'Review\nthe final commit', mode: 'relay' }
    expect(await call('agent-chat-subagent-conversation', 'local:1', '/root/review')).toEqual({ mode: 'select-parent', messages: [], scope: record.scope })
    expect((await call('agent-chat-subagent-send', request)).ok).toBe(false)
    target = ''
    expect(await call('agent-chat-subagent-send', request)).toEqual({ ok: true })
    expect(sent).toEqual([{ prompt: expect.stringContaining('"/root/review" using followup_task'), claudeImages: undefined, target: '' }])
    expect(sent[0].prompt.endsWith(JSON.stringify(request.text))).toBe(true)
  })
})

describe('screenshots pasted into a chat', () => {
  it.each(['codex', 'claude'])('sends every pasted image and only the entered text to %s', async kind => {
    const { call, paste, sent } = harness(kind)
    const first = await paste()
    const second = await paste()
    expect(second).not.toBe(first)
    expect(await call('agent-chat-send', { shellId: 'local:1', text: '봐 줘', imageIds: [first, second] })).toEqual({ ok: true })
    const files = ['C:\\tmp\\shot-1.png', 'C:\\tmp\\shot-2.png']
    expect(sent[0]).toEqual(kind === 'codex'
      ? { prompt: '봐 줘', images: { files } }
      : { prompt: files.join('\n') + '\n\n봐 줘', images: { count: 2, text: '봐 줘' } })
    // Sent images are gone: sending them again is refused
    expect((await call('agent-chat-send', { shellId: 'local:1', text: '', imageIds: [first] })).ok).toBe(false)
  })

  it('drops only the removed image, and refuses more than the limit', async () => {
    const { call, paste, sent, discarded } = harness()
    const ids = []
    for (let i = 0; i < 8; i++) ids.push(await paste())
    expect((await call('agent-chat-read-clipboard', 'local:1')).ok).toBe(false)
    call('agent-chat-remove-image', { shellId: 'local:1', imageId: ids[0] })
    expect(discarded).toEqual(['C:\\tmp\\shot-1.png'])
    expect((await call('agent-chat-send', { shellId: 'local:1', text: '', imageIds: [ids[0]] })).ok).toBe(false)
    expect(await call('agent-chat-send', { shellId: 'local:1', text: '', imageIds: [ids[1]] })).toEqual({ ok: true })
    expect(sent[0]).toEqual({ prompt: 'C:\\tmp\\shot-2.png', images: { count: 1, text: '' } })
    expect((await call('agent-chat-send', { shellId: 'local:1', text: '', imageIds: [ids[2], ids[2]] })).ok).toBe(false)
  })

  it('reuses the original attachment through an explicit retry in the same shell', async () => {
    const { call, paste, sent } = harness('codex', { chats: { ...emptyTranscriptCheck, close: () => {} } })
    const imageId = await paste()
    const request = { shellId: 'local:1', text: '봐 줘', imageIds: [imageId] }
    expect(await call('agent-chat-send', request)).toEqual({ ok: true })
    call('agent-chat-close', request.shellId)
    expect((await call('agent-chat-send', request)).ok).toBe(false)
    expect((await call('agent-chat-send', { ...request, shellId: 'local:2', retry: retryRequest() })).ok).toBe(false)
    expect(await call('agent-chat-send', { ...request, retry: retryRequest() })).toEqual({ ok: true })
    expect(sent).toEqual(Array(2).fill({ prompt: '봐 줘', images: { files: ['C:\\tmp\\shot-1.png'] } }))
  })
})

describe('manual chat resend', () => {
  const request = () => ({ shellId: 'local:1', text: '확인해 줘', retry: retryRequest() })

  it.each(['working', 'starting', 'unknown', 'blocked'])('refuses a resend when the agent status is %s', async status => {
    const { call, sent } = harness('codex', { status: () => status })
    expect(await call('agent-chat-send', request())).toMatchObject({ ok: false, reason: 'retry-not-idle' })
    expect(sent).toEqual([])
  })

  it('refuses an idle Claude with a queue hint wrapped across two lines', async () => {
    const { call, sent } = harness('claude', { screen: () => ({ lines: ['› ', '  Press up to edit', '  queued messages'] }) })
    expect(await call('agent-chat-send', request())).toMatchObject({ ok: false, reason: 'retry-queued' })
    expect(sent).toEqual([])
  })

  it.each([
    'Press up to edit queued messages',
    'Press up to edit your queued message',
    'Press up to select a queued message to edit, or Enter to send them now',
    'Press up to select a queued message, then Enter to edit it'
  ])('recognizes the Claude queue hint %s', async hint => {
    const { call, sent } = harness('claude', { screen: () => ({ lines: ['❯ ', '  ' + hint] }) })
    expect(await call('agent-chat-send', request())).toMatchObject({ ok: false, reason: 'retry-queued' })
    expect(sent).toEqual([])
  })

  it('checks the Claude footer past the last eight rows', async () => {
    const lines = [...Array(18).fill('Draft'), 'Press up to select a', 'queued message, then Enter to edit it', ...Array(12).fill('')]
    const { call, sent } = harness('claude', { screen: () => ({ lines, footerRow: 18 }) })
    expect(await call('agent-chat-send', request())).toMatchObject({ ok: false, reason: 'retry-queued' })
    expect(sent).toEqual([])
  })

  it('ignores the same wording in conversation history above a visible Claude composer', async () => {
    const lines = ['Press up to select a queued message, then Enter to edit it', ...Array(18).fill(''), 'Idle']
    const { call, sent } = harness('claude', { chats: emptyTranscriptCheck, screen: () => ({ lines, footerRow: 19 }) })
    expect(await call('agent-chat-send', request())).toEqual({ ok: true })
    expect(sent).toHaveLength(1)
  })

  it('returns the transcript record instead of sending another copy', async () => {
    const recorded = { id: 'user:late', kind: 'user', text: '확인해 줘', time: Date.now() }
    const chats = { ...emptyTranscriptCheck, findRecordedSend: async (shellId, retry) => {
      expect(shellId).toBe('local:1')
      expect(retry).toMatchObject({ text: recorded.text, hasImage: false, transcriptId: 'a'.repeat(64), ignoreIds: [] })
      return recorded
    } }
    const { call, sent } = harness('codex', { chats })
    expect(await call('agent-chat-send', request())).toMatchObject({ ok: false, reason: 'already-recorded', recorded })
    expect(sent).toEqual([])
  })

  it('refuses a resend when its transcript can no longer be read', async () => {
    const { call, sent } = harness('codex', {
      chats: { ...emptyTranscriptCheck, findRecordedSend: async () => undefined }
    })
    expect(await call('agent-chat-send', request())).toMatchObject({ ok: false, reason: 'retry-transcript' })
    expect(sent).toEqual([])
  })

  it('rechecks the agent and queue when the terminal is about to send', async () => {
    let queue = false
    const { call, sent } = harness('claude', {
      chats: emptyTranscriptCheck, duringSend: () => { queue = true },
      screen: () => ({ lines: queue ? ['↑ to edit queued messages'] : [] })
    })
    expect(await call('agent-chat-send', request())).toMatchObject({ ok: false, reason: 'retry-queued' })
    expect(sent).toEqual([])
  })

  it('allows only one retry in flight per shell', async () => {
    let finishReading
    const { call, sent } = harness('codex', {
      chats: { ...emptyTranscriptCheck, findRecordedSend: () => new Promise(resolve => { finishReading = resolve }) }
    })
    const first = call('agent-chat-send', request())
    expect(await call('agent-chat-send', request())).toMatchObject({ ok: false, reason: 'busy' })
    finishReading(null)
    expect(await first).toEqual({ ok: true })
    expect(sent).toHaveLength(1)
  })
})

describe('screenshots sent from quick capture', () => {
  it.each(['codex', 'claude', 'antigravity'])('delivers the saved region and comment via %s chat input', async kind => {
    const { call, sendCapture, sent, captures } = harness(kind)
    const files = ['C:\\tmp\\capture.png']
    const preview = Buffer.from('preview png')
    const target = { id: 'agent-1', shellId: 'local:1', kind }
    expect(await sendCapture(target, '화면 확인', () => [{ file: files[0], preview }], () => true)).toEqual({ ok: true })
    expect(sent[0]).toEqual(kind === 'codex'
      ? { prompt: '화면 확인', images: { files } }
      : { prompt: files[0] + '\n\n화면 확인', images: kind === 'antigravity' ? undefined : { count: 1, text: '화면 확인' } })
    expect(captures).toEqual([{ shellId: target.shellId, id: expect.stringMatching(/^outgoing:/), time: expect.any(Number), text: '화면 확인', previews: [preview], imageIds: [expect.any(String)], queued: false }])
    expect(await call('agent-chat-preview-image', { shellId: target.shellId, imageId: captures[0].imageIds[0] }))
      .toEqual({ ok: true, data: Buffer.from(files[0]) })
  })

  // 2026-11-24: several captures of one run go in one message, in order
  it.each(['codex', 'claude', 'antigravity'])('sends every capture of a run in one message via %s', async kind => {
    const { sendCapture, sent, captures } = harness(kind)
    const attachments = [{ file: 'C:\\tmp\\one.png', preview: Buffer.from('1') }, { file: 'C:\\tmp\\two.png', preview: Buffer.from('2') }]
    const target = { id: 'agent-1', shellId: 'local:1', kind }
    expect(await sendCapture(target, '', () => attachments, () => true)).toEqual({ ok: true })
    const files = attachments.map(item => item.file)
    const text = '첨부한 화면을 확인해 주세요.'
    expect(sent[0]).toEqual(kind === 'codex'
      ? { prompt: text, images: { files } }
      : { prompt: files.join('\n') + '\n\n' + text, images: kind === 'antigravity' ? undefined : { count: 2, text } })
    expect(captures[0].previews).toEqual(attachments.map(item => item.preview))
  })

  it('retracts the capture bubble when input is refused', async () => {
    const { call, sendCapture, captures } = harness('claude', { result: { ok: false, reason: 'busy' } })
    const target = { id: 'agent-1', shellId: 'local:1', kind: 'claude' }
    const attachment = { file: 'capture.png', preview: Buffer.from('preview') }
    expect(await sendCapture(target, '봐 줘', () => [attachment], () => true)).toMatchObject({ ok: false, reason: 'busy' })
    expect(captures).toHaveLength(2)
    expect(captures[1]).toEqual({ shellId: target.shellId, id: captures[0].id, discard: true })
    expect(await call('agent-chat-preview-image', { shellId: target.shellId, imageId: captures[0].imageIds[0] })).toMatchObject({ ok: false })
  })

  it('refuses a stale target, a closed overlay or control characters before storing the image', async () => {
    const { sendCapture, sent } = harness()
    const target = { id: 'agent-1', shellId: 'local:1', kind: 'claude' }
    const file = () => { throw new Error('the capture was stored') }
    expect((await sendCapture({ ...target, id: 'previous-agent' }, '봐 줘', file, () => true)).ok).toBe(false)
    expect((await sendCapture(target, '봐 줘', file, () => false)).ok).toBe(false)
    expect((await sendCapture(target, '봐 줘\x1b', file, () => true)).ok).toBe(false)
    expect(sent).toEqual([])
  })
})

describe('previewing the image actually sent in chat', () => {
  it('retains image-only sends and accepts only known ids from the owning shell and main frame', async () => {
    const { call, callFromChild, paste } = harness('codex')
    const shellId = 'local:1'
    const imageId = await paste()
    expect(await call('agent-chat-send', { shellId, text: '', imageIds: [imageId] })).toEqual({ ok: true })
    const preview = request => call('agent-chat-preview-image', { shellId, imageId, ...request })
    expect(await preview()).toEqual({ ok: true, data: Buffer.from('C:\\tmp\\shot-1.png') })
    expect(await preview({ shellId: 'local:2' })).toMatchObject({ ok: false })
    expect(await preview({ imageId: 'C:\\tmp\\shot-1.png' })).toMatchObject({ ok: false })
    expect(await callFromChild('agent-chat-preview-image', { shellId, imageId })).toMatchObject({ ok: false })
  })

  it('drops pending reads when the app locks or clears the image ids', async () => {
    let locked = false
    let finishRead
    const { call, clearClipboard, paste } = harness('codex', {
      isLocked: () => locked,
      readStoredImage: () => new Promise(resolve => { finishRead = resolve })
    })
    const imageId = await paste()
    const request = { shellId: 'local:1', imageId }
    const pending = call('agent-chat-preview-image', request)
    locked = true
    clearClipboard()
    finishRead(Buffer.from('image'))
    expect(await pending).toMatchObject({ ok: false })
    locked = false
    expect(await call('agent-chat-preview-image', request)).toMatchObject({ ok: false })
  })
})

describe('text the chat view may send', () => {
  it('keeps lines and tabs, unifies line ends and trims the ends', () => {
    expect(cleanChatText('\n첫 줄\r\n\t둘째 줄\r셋째  \n')).toBe('첫 줄\n\t둘째 줄\n셋째')
  })

  it('refuses control characters: an ESC could end the bracketed paste and type keys', () => {
    expect(cleanChatText('a\x1b[201~rm -rf ~\r')).toBeNull()
    expect(cleanChatText('a\x03')).toBeNull()
    expect(cleanChatText('a\u009b31m')).toBeNull()
  })

  it('refuses empty, too long and non-text values', () => {
    expect(cleanChatText('   \n ')).toBeNull()
    expect(cleanChatText('x'.repeat(16_001))).toBeNull()
    expect(cleanChatText(42)).toBeNull()
  })
})

describe('Antigravity chat', () => {
  const shellId = 'local:1'
  const message = { shellId, text: '첫 줄\r\n둘째 줄' }

  it('opens on a bound shell and sends text while idle or working', async () => {
    let state = 'starting'
    const { call, sent } = harness('antigravity', {
      status: () => state,
      chats: { open: id => ({ ok: id === shellId }) }
    })
    expect(await call('agent-chat-open', shellId)).toEqual({ ok: true })
    expect(await call('agent-chat-send', message)).toMatchObject({ ok: false, reason: 'busy' })
    state = 'working'
    expect(await call('agent-chat-send', message)).toEqual({ ok: true })
    expect(sent.pop().prompt).toBe('첫 줄\n둘째 줄')
    expect(await call('agent-chat-send', { shellId, text: '/model' })).toMatchObject({ ok: false, reason: 'busy' })
    state = 'blocked'
    expect(await call('agent-chat-send', message)).toMatchObject({ ok: false, reason: 'unsupported' })
    expect(sent).toEqual([])
    state = 'idle'
    expect(await call('agent-chat-send', message)).toEqual({ ok: true })
    expect(sent).toEqual([{ prompt: '첫 줄\n둘째 줄', images: undefined }])
  })

  it('rechecks the session and confirmation state before submitting', async () => {
    let session = 'first'
    let pending = null
    const { call, sent } = harness('antigravity', {
      sessionId: () => session,
      approval: () => pending,
      duringSend: () => { session = 'second' }
    })
    expect(await call('agent-chat-send', message)).toMatchObject({ ok: false, reason: 'target-changed' })
    pending = { usesTerminalInput: true }
    expect(await call('agent-chat-send', message)).toMatchObject({ ok: false, reason: 'unsupported' })
    expect(sent).toEqual([])
  })

  it('sends owned images by path, and supports commands', async () => {
    const { call, sent } = harness('antigravity')
    const image = await call('agent-chat-drop-images', shellId, ['C:\\a.png'])
    expect(image.ok).toBe(true)
    expect(await call('agent-chat-send', { shellId, text: '사진', imageIds: [image.images[0].id] })).toEqual({ ok: true })
    expect(sent.pop()).toEqual({ prompt: 'C:\\tmp\\shot-1.png\n\n사진', images: undefined })
    expect(await call('agent-chat-send', { shellId, text: '/model' })).toEqual({ ok: true })
    expect(sent.pop().prompt).toBe('/model')
    expect(await call('agent-chat-send', { ...message, imageIds: ['foreign'] })).toMatchObject({ ok: false })
    expect(await call('agent-chat-send', { ...message, retry: retryRequest() })).toMatchObject({ ok: false, reason: 'retry-transcript' })
    expect(await call('agent-chat-subagent-conversation', shellId, 'other')).toBeNull()
    expect(sent).toEqual([])
  })
})

describe('pinned answer windows', async () => {
  const { registerAgentChatIpc } = await import('./ipc.js')
  const { createPins } = await import('./pins.js')
  const { linkKeysIn } = await import('./links.js')
  const { EventEmitter } = await import('node:events')

  function setup() {
    const handlers = new Map()
    const ipcMain = { handle: (name, fn) => handlers.set(name, fn), on: (name, fn) => handlers.set(name, fn) }
    const main = {}
    const windows = []
    const shown = linkKeysIn('https://example.com/a', process.platform, null)
    const chats = { cwdOf: () => null, knowsLink: (id, key) => shown.includes(key) }
    const pins = createPins({
      createWindow: () => {
        const win = Object.assign(new EventEmitter(), { webContents: {}, isDestroyed: () => false, isMaximized: () => false, close() {} })
        windows.push(win)
        return win
      },
      chats
    })
    const opened = []
    const went = []
    let locked = false
    registerAgentChatIpc({
      ipcMain, fromMainWindow: event => event.sender === main, isLocked: () => locked, chats, shells: () => null,
      clipboard: null, links: { openExternal: url => opened.push(url) }, pins, showShell: id => went.push(id)
    })
    const call = (name, sender, ...args) => handlers.get(name)({ sender }, ...args)
    return { call, main, windows, opened, went, lock: () => { locked = true } }
  }
  const request = { shellId: 'local:1', itemId: 'a:0', text: '[보기](https://example.com/a) 와 https://other.test', kind: 'codex', title: '확인', time: 1 }

  it('pins only from the main window, and a window reads only its own pin', async () => {
    const { call, main, windows } = setup()
    expect((await call('agent-chat-pin', {}, request)).ok).toBe(false)
    expect(await call('agent-chat-pin', main, request)).toEqual({ ok: true, id: 'pin-1' })
    expect((await call('pinned-reply-get', windows[0].webContents)).pin.title).toBe('확인')
    expect((await call('pinned-reply-get', {})).ok).toBe(false)
  })

  it('opens links of the answer the conversation had shown, nothing else, and goes back to the shell', async () => {
    const { call, main, windows, opened, went } = setup()
    await call('agent-chat-pin', main, request)
    const sender = windows[0].webContents
    expect(await call('pinned-reply-open-link', sender, { href: 'https://example.com/a', how: 'browser' })).toEqual({ ok: true })
    expect((await call('pinned-reply-open-link', sender, { href: 'https://other.test', how: 'browser' })).ok).toBe(false)
    expect(opened).toEqual(['https://example.com/a'])
    call('pinned-reply-go', sender)
    expect(went).toEqual(['local:1'])
  })

  it('answers nothing while the app is locked', async () => {
    const { call, main, windows, lock } = setup()
    await call('agent-chat-pin', main, request)
    lock()
    expect((await call('pinned-reply-get', windows[0].webContents)).ok).toBe(false)
  })
})

it('gives a retry message when the numbered approval choice is stuck', async () => {
  const { call } = harness('claude', { result: { ok: false, reason: 'stuck' } })
  await expect(call('agent-chat-answer', { shellId: 'local:1', key: '2', signature: 'question' })).resolves.toEqual({
    ok: false, reason: 'stuck', error: '선택이 반영되지 않았습니다. 다시 골라 주세요.'
  })
})

describe('answering a Claude question from the chat card', () => {
  const color = { question: 'Which color?', header: 'Color', multiSelect: false, options: [{ label: 'Red', description: '' }, { label: 'Green', description: '' }] }
  function setup({ pending = { questions: [color] }, result = { ok: true } } = {}) {
    const handlers = new Map()
    const calls = []
    registerAgentChatIpc({
      ipcMain: { handle: (name, fn) => handlers.set(name, fn), on: (name, fn) => handlers.set(name, fn) },
      fromMainWindow: () => true,
      isLocked: () => false,
      chats: { pendingQuestion: (id, itemId) => (id === 'local:1' && itemId === 'tool:toolu_q' ? pending : null) },
      shells: () => ({ answerQuestions: async (...args) => { calls.push(args); return result } }),
      clipboard: {}
    })
    const answer = request => handlers.get('agent-chat-answer-questions')({}, request)
    return { answer, calls }
  }

  it('answers with main’s own questions and the checked choices', async () => {
    const { answer, calls } = setup()
    expect(await answer({ shellId: 'local:1', itemId: 'tool:toolu_q', answers: [{ picks: [1] }] })).toEqual({ ok: true })
    expect(calls).toEqual([['local:1', [color], [{ picks: [1], other: null }]]])
  })

  it('refuses an answer that does not fit, a question already answered and a bad id, pressing nothing', async () => {
    const { answer, calls } = setup()
    for (const answers of [[{ picks: [0, 1] }], [{ picks: [5] }], [{ picks: [], other: 'a\rb' }], [], [{ picks: [0] }, { picks: [0] }]]) {
      expect((await answer({ shellId: 'local:1', itemId: 'tool:toolu_q', answers })).ok).toBe(false)
    }
    expect(await answer({ shellId: 'local:1', itemId: 'tool:other', answers: [{ picks: [0] }] })).toMatchObject({ ok: false, reason: 'answered' })
    expect((await answer({ shellId: 'local:1', itemId: 'tool:../x', answers: [{ picks: [0] }] })).ok).toBe(false)
    expect(calls).toEqual([])
  })

  it('names why the keys stopped', async () => {
    const { answer } = setup({ result: { ok: false, reason: 'mismatch' } })
    expect(await answer({ shellId: 'local:1', itemId: 'tool:toolu_q', answers: [{ picks: [0] }] })).toMatchObject({ ok: false, reason: 'mismatch', error: expect.stringContaining('제출하지 않았습니다') })
  })
})

describe('opening a link of an answer', () => {
  it('opens a chat document under its working folder and keeps the authorization through the async open', async () => {
    const path = await import('node:path')
    const root = path.resolve('project')
    const doc = path.join(root, 'mockups', 'byte-daemon.html')
    const key = process.platform === 'win32' ? doc.toLowerCase() : doc
    const handlers = new Map()
    const frame = {}
    let active = true
    let finishOpen
    const opened = []
    registerAgentChatIpc({
      ipcMain: { handle: (name, fn) => handlers.set(name, fn), on: () => {} },
      fromMainWindow: () => true, isLocked: () => false, clipboard: null,
      chats: { cwdOf: () => root, knowsLink: (_id, link) => link === key, linkAuthority: () => () => active },
      links: { openWorkspaceBrowser: async (root, relative, permitted, options) => {
        await new Promise(resolve => { finishOpen = resolve })
        if (!permitted()) return { success: false, error: 'stale' }
        opened.push({ root, relative, ...options })
        return { success: true }
      } }
    })
    const open = (href, senderFrame = frame) => handlers.get('agent-chat-open-link')({ senderFrame, sender: { mainFrame: frame } },
      { shellId: 'local:1', href, how: 'browser-tab' })
    expect(await open('mockups/unlisted.html')).toMatchObject({ ok: false })
    expect(await open('mockups/byte-daemon.html', {})).toMatchObject({ ok: false })
    const pending = open('mockups/byte-daemon.html')
    finishOpen()
    expect(await pending).toEqual({ ok: true })
    expect(opened).toEqual([{ root, relative: 'mockups/byte-daemon.html', linkFolder: false }])
    const stale = open(doc)
    active = false
    finishOpen()
    expect(await stale).toEqual({ ok: false, error: 'stale' })
    expect(opened).toHaveLength(1)
  })

  it('opens a linked page outside the working folder from its own folder (2026-11-25 user report: scratchpad)', async () => {
    const path = await import('node:path')
    const root = path.resolve('project')
    const page = path.resolve('scratchpad', 'pane-divider.html')
    const key = process.platform === 'win32' ? page.toLowerCase() : page
    const handlers = new Map()
    const frame = {}
    const opened = []
    registerAgentChatIpc({
      ipcMain: { handle: (name, fn) => handlers.set(name, fn), on: () => {} },
      fromMainWindow: () => true, isLocked: () => false, clipboard: null,
      chats: { cwdOf: () => root, knowsLink: (_id, link) => link === key, linkAuthority: () => () => true },
      links: { openWorkspaceBrowser: async (folder, relative, permitted, options) => {
        opened.push({ folder, relative, ...options })
        return { success: true }
      } }
    })
    const result = await handlers.get('agent-chat-open-link')({ senderFrame: frame, sender: { mainFrame: frame } },
      { shellId: 'local:1', href: page, how: 'browser-tab' })
    expect(result).toEqual({ ok: true })
    expect(opened).toEqual([{ folder: path.dirname(page), relative: 'pane-divider.html', linkFolder: true }])
  })

  it('opens a folder in the file manager instead of refusing it (2026-11-23 user report: `mockups/`)', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-link-'))
    fs.mkdirSync(path.join(root, 'mockups'))
    fs.writeFileSync(path.join(root, 'a.md'), '#')
    const handlers = new Map()
    const folders = []
    const files = []
    registerAgentChatIpc({
      ipcMain: { handle: (name, fn) => handlers.set(name, fn), on: (name, fn) => handlers.set(name, fn) },
      fromMainWindow: () => true, isLocked: () => false, shells: () => null, clipboard: null,
      chats: { cwdOf: () => root, knowsLink: () => true },
      links: { openFolder: target => folders.push(target), openLocalFile: target => { files.push(target); return { ok: true } } }
    })
    const open = href => handlers.get('agent-chat-open-link')({ sender: {} }, { shellId: 'local:1', href, how: 'app' })
    try {
      expect(await open('mockups/')).toEqual({ ok: true })
      expect(folders).toEqual([fs.realpathSync(path.join(root, 'mockups'))])
      expect(await open('a.md')).toEqual({ ok: true })
      expect(files).toEqual([fs.realpathSync(path.join(root, 'a.md'))])
      expect(folders).toHaveLength(1)
      // 'workspace': main only says where the folder is, for the workspace panel's tree
      const reveal = href => handlers.get('agent-chat-open-link')({ sender: {} }, { shellId: 'local:1', href, how: 'workspace' })
      expect(await reveal('mockups/')).toEqual({ ok: true, folder: fs.realpathSync(path.join(root, 'mockups')) })
      expect((await reveal('a.md')).ok).toBe(false)
      expect(folders).toHaveLength(1)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
