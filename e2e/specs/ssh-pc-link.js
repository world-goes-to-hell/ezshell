// PC linking between two real apps: the runner's app (A, "home") and a second one this spec starts
// (B, "office"), both with throwaway profiles. A reaches B "over SSH" through the test server, which
// stands for B's SSH server. After linking once from A: each opens the other's saved session in a
// tab, A continues B's open tab and the chat of an agent running in a local tab of B (a fake Claude:
// e2e/support/agentChatApp.js), and removing the link cuts it off.
const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { connect, createChecks, unlock, connectSsh, openLocalAgent, pageProblems, sleep, SET, PANEL } = require('../support/driver')
const totp = require('../../src/remoteAccess/totp')
const { check, finish } = createChecks()

const ROOT = path.resolve(__dirname, '../..')
const B_PORT = Number(process.env.E2E_SECOND_PORT) || 9334
const port = Number(process.env.E2E_SSH_PORT)
const session = (id, name) => ({ id, name, host: '127.0.0.1', port, username: 'tester', authType: 'password', password: 'x', icon: 'server' })

async function startSecondApp() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-e2e-pc-link-b-'))
  // Its own link port: both apps run on this PC
  fs.writeFileSync(path.join(profile, 'pc-link.json'), JSON.stringify({ port: 8725 }))
  const packaged = process.env.E2E_APP
  const child = spawn(packaged || require('electron'), [
    ...(packaged ? [] : [path.join(ROOT, 'e2e/support/agentChatApp.js')]),
    `--remote-debugging-port=${B_PORT}`, `--user-data-dir=${profile}`,
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'
  ], { cwd: ROOT, stdio: 'ignore', env: process.env })
  const stop = async () => {
    if (child.exitCode === null) {
      const gone = new Promise((resolve) => { child.once('exit', resolve); setTimeout(resolve, 5000) })
      child.kill()
      await gone
    }
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }) } catch { }
  }
  return { stop, profile }
}

/** Attaches to the second app: the driver reads its address from E2E_CDP */
async function connectSecond() {
  const first = process.env.E2E_CDP
  process.env.E2E_CDP = `http://127.0.0.1:${B_PORT}`
  try {
    return await connect()
  } finally {
    process.env.E2E_CDP = first
  }
}

const call = (driver, expression) => driver.js(`window.electronAPI.${expression}`)
const tabs = `[...document.querySelectorAll('.terminal-tab')]`
const screenText = `(${PANEL}?.querySelector('.terminal-container .xterm-rows')?.textContent || '')`

async function prepare(driver, sessionName, sessionId) {
  await unlock(driver)
  // Trusts the test server's host key once
  check(`${sessionName}: a tab to the test server opens`, await connectSsh(driver))
  check(`${sessionName}: its session is saved`, (await call(driver, `saveSessions(${JSON.stringify([session(sessionId, sessionName)])})`))?.success === true)
  await driver.send('Page.reload')
  await sleep(1500)
  await unlock(driver)
}

async function waitFor(test, tries = 160) {
  for (let index = 0; index < tries; index++) {
    const value = await test()
    if (value) return value
    await sleep(75)
  }
  return null
}

const SESSION_ID = '5a6f0d9e-1b2c-4d3e-8f90-0a1b2c3d4e5f'
const line = (value) => JSON.stringify(value) + '\n'
const said = (uuid, role, text) => line(role === 'user'
  ? { type: 'user', uuid, timestamp: '2026-11-19T10:00:00Z', message: { role, content: text } }
  : { type: 'assistant', uuid, timestamp: '2026-11-19T10:00:01Z', message: { id: uuid, role, content: [{ type: 'text', text }] } })

/** The office PC's agent, driven through the files of its fixture */
function officeAgent(profile) {
  const file = (name) => path.join(profile, name)
  const read = (name) => fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : ''
  const transcript = path.join(profile, 'claude-home', 'projects', 'test', `${SESSION_ID}.jsonl`)
  return {
    read,
    write: (name, value) => fs.writeFileSync(file(name), value),
    say: (uuid, role, text) => fs.appendFileSync(transcript, said(uuid, role, text)),
    /** Claude hands a task to a subagent, with the tokens that answer took */
    delegate() {
      fs.appendFileSync(transcript, line({ type: 'assistant', uuid: 'a-sub', timestamp: '2026-11-19T10:00:02Z', message: { id: 'a-sub', role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_sub', name: 'Task', input: { description: '로그 살펴보기', subagent_type: 'explore' } }],
        usage: { input_tokens: 1200, cache_read_input_tokens: 800, cache_creation_input_tokens: 0, output_tokens: 340 } } }))
    },
    /** Claude asks: the question in its transcript, and its dialog on its screen (e2e/support/fakeAskDialog.js) */
    ask(questions) {
      fs.appendFileSync(transcript, line({ type: 'assistant', uuid: 'a-ask', timestamp: '2026-11-19T10:05:00Z', message: { id: 'a-ask', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_ask', name: 'AskUserQuestion', input: { questions } }] } }))
      fs.writeFileSync(file('claude-1-program-status'), 'state=working:app=claude')
      fs.writeFileSync(file('claude-1-ask-dialog'), JSON.stringify(questions))
    },
    /** And records the answers it was given */
    answered(questions, answers) {
      fs.appendFileSync(transcript, line({ type: 'user', uuid: 'u-ask', timestamp: '2026-11-19T10:05:30Z', toolUseResult: { questions, answers },
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_ask', content: 'Your questions have been answered' }] } }))
      fs.writeFileSync(file('claude-1-program-status'), 'state=idle:app=claude')
    },
    /** As Claude Code's status line does: its transcript is known from then on */
    async reportSession() {
      const input = file('claude-1-status.json')
      fs.writeFileSync(input, JSON.stringify({ session_id: SESSION_ID, model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, context_window: { used_percentage: 10, context_window_size: 1000000 } }))
      fs.writeFileSync(file('claude-1-command'), `"%EZSHELL_TEST_AGENT_EXE%" "%EZSHELL_AGENT_USAGE_SCRIPT%" < "${input}"`)
      return Boolean(await waitFor(() => read('claude-1-result')))
    }
  }
}

const net = require('net')
const listening = (server, listenPort = 0) => new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(listenPort, '127.0.0.1', () => resolve(server.address().port))
})
const freePort = async () => {
  const probe = net.createServer()
  const free = await listening(probe)
  await new Promise((resolve) => probe.close(resolve))
  return free
}
/** What comes back for a line sent to a port of this PC, or null */
const askPort = (target) => new Promise((resolve) => {
  const socket = net.connect(target, '127.0.0.1', () => socket.write('ping'))
  const done = (value) => { socket.destroy(); resolve(value) }
  socket.once('data', (data) => done(data.toString()))
  socket.once('error', () => done(null))
  socket.once('close', () => done(null))
  setTimeout(() => done(null), 5000)
})

/** A tab on a linked PC uses the server's files and ports like any SSH tab: office carries them */
async function useServer(home) {
  const id = JSON.stringify(await home.js(`document.querySelector('.terminal-tab.active')?.dataset.tabId`))
  const opened = await home.js(`window.electronAPI.sftpOpen(${id}).then(() => window.electronAPI.sftpList(${id}, '/'))`)
  check('its SFTP lists the server\'s files through office', Array.isArray(opened) && opened.some((entry) => entry.name === 'var'), JSON.stringify(opened)?.slice(0, 200))
  const echo = net.createServer((socket) => { socket.on('error', () => {}); socket.on('data', (data) => socket.write(`echo:${data}`)) })
  const echoPort = await listening(echo)
  try {
    const local = await freePort()
    const forwarded = await call(home, `portForwardLocal(${id}, ${local}, '127.0.0.1', ${echoPort})`)
    check('a local forward reaches what the server reaches', forwarded?.success === true && await askPort(local) === 'echo:ping', JSON.stringify(forwarded))
    const remote = await freePort()
    const reverse = await call(home, `portForwardRemote(${id}, ${remote}, '127.0.0.1', ${echoPort})`)
    check('and a remote forward comes back to this PC', reverse?.success === true && await askPort(remote) === 'echo:ping', JSON.stringify(reverse))
    for (const forward of [forwarded, reverse]) await call(home, `portForwardStop(${JSON.stringify(forward?.forwardId)})`)
  } finally {
    echo.close()
  }
}

/** Opens the linked PC in the sidebar and presses one of its entries */
async function openEntry(driver, peerName, entryName) {
  const head = `[...document.querySelectorAll('.linked-pc-name')].find(b => b.textContent.includes('${peerName}'))`
  if (!(await driver.until(`!!${head}`, 15000))) return false
  if ((await driver.js(`${head}.getAttribute('aria-expanded')`)) !== 'true') await driver.js(`${head}.click()`)
  const entry = `[...document.querySelectorAll('.linked-pc-entries button')].find(b => b.textContent.includes('${entryName}'))`
  if (!(await driver.until(`!!${entry}`, 20000))) return false
  await driver.js(`${entry}.click()`)
  return true
}

;(async () => {
  const second = await startSecondApp()
  try {
    const home = await connect()
    const office = await connectSecond()
    await prepare(home, '회사 PC 접속', 'e2e-to-office')
    await prepare(office, '사내 서버', 'e2e-inner')

    check('office turns linking on', (await call(office, `pcLinkSetEnabled(true)`))?.isRunning === true)
    await call(office, `pcLinkSetName('office')`)
    check('home turns linking on', (await call(home, `pcLinkSetEnabled(true)`))?.isRunning === true)
    await call(home, `pcLinkSetName('home')`)

    const made = await call(office, `pcLinkCreateLink()`)
    const secret = (await call(office, `pcLinkAuthenticator()`))?.secret
    check('office makes a link', made?.success === true && Boolean(secret))
    const code = totp.codeFor(secret, totp.counterAt(Date.now()))
    const added = await call(home, `pcLinkAdd(${JSON.stringify(made.link)}, { kind: 'ssh', sessionId: 'e2e-to-office' }, '${code}')`)
    check('home links to office over SSH', added?.success === true && added.added === 'office', JSON.stringify(added?.error))

    // Settings page on home
    await home.js(`window.dispatchEvent(new CustomEvent('ezshell:open-settings', { detail: { tab: 'remote' } }))`)
    await home.until(`!!document.querySelector('.pc-link .pc-link-peers li')`, 8000)
    check('the settings page lists office', await home.js(`document.querySelector('.pc-link .pc-link-peers')?.textContent.includes('office') === true`))
    await home.shot('ssh-pc-link-1-settings')
    await home.send('Page.reload')
    await sleep(1500)
    await unlock(home)

    check('home sees the session saved on office', await openEntry(home, 'office', '사내 서버'))
    check('and a tab to it runs a shell through office', await home.until(`${tabs}.some(t => t.textContent.includes('사내 서버 · office')) && ${screenText}.includes('fake shell')`, 30000))
    await home.shot('ssh-pc-link-2-home-tab')
    await useServer(home)

    check('office sees the session saved on home', await openEntry(office, 'home', '회사 PC 접속'))
    check('and a tab to it runs a shell through home', await office.until(`${tabs}.some(t => t.textContent.includes('회사 PC 접속 · home')) && ${screenText}.includes('fake shell')`, 30000))

    // Office's own open tab, continued from home
    check('office opens a tab of its own', await connectSsh(office))
    const officeTab = await office.js(`document.querySelector('.terminal-tab.active')?.dataset.tabId`)
    await call(office, `sshSend('${officeTab}', 'echo from-office\\r')`)
    await sleep(800)
    const head = `[...document.querySelectorAll('.linked-pc-refresh')][0]`
    await home.js(`${head}?.click()`)
    const openTab = `(() => { const rows = [...document.querySelectorAll('.linked-pc-entries > li')]; const end = rows.findIndex(row => row.textContent === '저장 세션'); return rows[end - 1]?.querySelector('button') })()`
    check('home lists the tab office has open', await home.until(`!!(${openTab})`, 15000))
    const before = await home.js(`${tabs}.length`)
    await home.js(`(${openTab}).click()`)
    check('home continues it, with what was already on its screen', await home.until(`${tabs}.length === ${before} + 1 && ${screenText}.includes('from-office')`, 30000))
    await home.js(`${PANEL}?.querySelector('.terminal-container .xterm-helper-textarea')?.focus()`)
    await home.type('echo from-home')
    await home.enter()
    check('typing at home reaches the tab on office', await office.until(`${screenText}.includes('echo from-home')`, 10000))
    await home.shot('ssh-pc-link-3-continued')

    // An agent working in a local tab of office, continued from home
    const windowsBuild = !process.env.E2E_APP && process.platform === 'win32'
    if (windowsBuild) {
      const agent = officeAgent(second.profile)
      const work = path.join(second.profile, 'office-work')
      fs.mkdirSync(work, { recursive: true })
      await openLocalAgent(office, 'claude', work)
      check('office runs a Claude in a local tab', await office.until(`document.body.textContent.includes('fixture ready: claude-1')`, 30000))
      agent.say('a1', 'assistant', '어디까지 **할까요?**')
      check('and it has a conversation', await agent.reportSession())

      await home.send('Page.bringToFront')
      await home.send('Emulation.setFocusEmulationEnabled', { enabled: true })
      const entry = `[...document.querySelectorAll('.linked-pc-entries button')].find(b => b.textContent.includes('office-work'))`
      const listed = await waitFor(async () => {
        await home.js(`document.querySelector('.linked-pc-refresh')?.click()`)
        await sleep(600)
        return home.js(`!!${entry}`)
      }, 20)
      check('home lists office\'s agent', listed === true)
      await home.js(`(${entry})?.click()`)
      const chat = `document.querySelector('.peer-chat')`
      check('home shows its conversation', await home.until(`!!${chat}?.querySelector('.agent-chat-md strong') && ${chat}.textContent.includes('어디까지')`, 20000))

      const typed = '집에서 끝까지 해줘'
      await home.js(`${chat}.querySelector('textarea').focus()`)
      await home.send('Input.insertText', { text: typed })
      await home.enter()
      check('a line sent at home goes into the agent on office', await waitFor(() => agent.read('claude-1-chat-text') === typed && agent.read('claude-1-chat-sent') === '1') === true)
      agent.say('u2', 'user', typed)
      agent.say('a2', 'assistant', '끝까지 진행하겠습니다.')
      check('and the answer comes back, the line shown once', await home.until(`${chat}.textContent.includes('끝까지 진행하겠습니다.') && ${chat}.querySelectorAll('.peer-chat-user').length === 1 && ${chat}.querySelector('textarea').value === ''`, 15000))

      agent.delegate()
      check('with the tokens of the question and the subagent it started', await home.until(`${chat}.querySelector('.peer-chat-usage')?.textContent.includes('토큰') && ${chat}.querySelector('.peer-chat-subagents > summary')?.textContent.includes('하위 에이전트 1') && ${chat}.querySelector('.peer-chat-subagents').textContent.includes('로그 살펴보기')`, 15000))
      await home.js(`${chat}.querySelectorAll('.peer-chat-subagents details').forEach(d => d.open = true); ${chat}.querySelector('.peer-chat-subagents').open = true`)
      await home.shot('ssh-pc-link-11-usage-subagents')

      agent.write('claude-1-approval', '─'.repeat(60) + '\r\n Bash command\r\n\r\n   npm run build\r\n\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. Yes, and don\'t ask again for npm run build commands\r\n   3. No, and tell Claude what to do differently (esc)')
      const options = `[...document.querySelectorAll('.peer-chat-options button')]`
      check('home gets the question office\'s agent asks', await home.until(`${options}.length === 3 && ${chat}.textContent.includes('npm run build')`, 20000))
      check('the choice that keeps allowing stays office\'s to make', await home.until(`${options}[1].disabled && !${options}[0].disabled`, 5000))
      await home.shot('ssh-pc-link-4-agent-question')
      await home.click(...await home.center(`${options}[0]`))
      check('the answer reaches the agent', await waitFor(() => agent.read('claude-1-approval-answer') === '1') === true)
      check('and the question goes away', await home.until(`${options}.length === 0`, 15000))
      await home.shot('ssh-pc-link-5-agent-chat')

      // Claude's question screen, answered on the card from home
      const questions = [
        { question: '어떤 과일을 넣을까요?', header: '과일', multiSelect: true, options: [{ label: 'Apple', description: '빨간 과일' }, { label: 'Banana', description: '노란 과일' }] },
        { question: '어떤 색으로 할까요?', header: '색', multiSelect: false, options: [{ label: 'Red', description: '따뜻한 색' }, { label: 'Green', description: '차분한 색' }] }
      ]
      const card = `${chat}.querySelector('.agent-ask')`
      const inCard = (text) => `[...${card}.querySelectorAll('button')].find(b => b.textContent.includes('${text}'))`
      const press = async (target) => {
        if (!(await home.until(`(${target})?.disabled === false`, 8000))) throw new Error(`stayed disabled: ${target}`)
        await home.click(...await home.center(target))
      }
      agent.ask(questions)
      check('home gets Claude\'s question as a card', await home.until(`!!${card} && ${card}.textContent.includes('어떤 과일을 넣을까요?') && ${card}.textContent.includes('빨간 과일') && ${card}.querySelectorAll('.agent-ask-step').length === 3`, 20000))
      check('with no terminal to go to, and no line sent meanwhile', await home.js(`!${card}.querySelector('.agent-ask-terminal') && ${chat}.querySelector('.peer-chat-composer .btn-primary').disabled`))
      await press(inCard('Apple'))
      await press(inCard('직접 입력'))
      await home.until(`document.activeElement === ${card}.querySelector('.agent-ask-input')`, 3000)
      await home.send('Input.insertText', { text: '키위' })
      await home.enter()
      await home.until(`${card}.textContent.includes('어떤 색으로 할까요?')`, 5000)
      await press(inCard('Green'))
      check('the review lists what will be sent', await home.until(`${card}?.querySelector('.agent-ask-review')?.textContent.includes('Apple, 키위') && ${card}.textContent.includes('Green')`, 5000))
      await home.shot('ssh-pc-link-6-agent-ask')
      await press(`${card}.querySelector('.agent-ask-review .agent-ask-send')`)
      check('office answers Claude\'s dialog with those answers', await waitFor(() => agent.read('claude-1-ask-submitted') === JSON.stringify(['Apple, 키위', 'Green'])) === true, agent.read('claude-1-ask-submitted'))
      agent.answered(questions, { '어떤 과일을 넣을까요?': 'Apple, 키위', '어떤 색으로 할까요?': 'Green' })
      check('and home shows the answers in the conversation', await home.until(`!${card} && ${chat}.querySelector('.agent-ask-summary')?.textContent.includes('Apple, 키위')`, 20000))

      agent.write('claude-1-program-status', 'state=working:app=claude')
      const stop = `[...${chat}.querySelectorAll('.peer-chat-head button')].find(b => b.textContent === '중지')`
      check('home can stop a working turn', await home.until(`!!(${stop})`, 15000))
      await home.js(`(${stop})?.click()`)
      check('and the stop reaches the agent', await waitFor(() => agent.read('claude-1-chat-interrupt') === 'esc') === true)

      // A new agent started from home, in a folder office lists
      const officeFront = () => office.js(`document.querySelector('.terminal-tab.active')?.dataset.tabId`)
      const front = await officeFront()
      const officeTabs = await office.js(`${tabs}.length`)
      await home.js(`document.querySelector('.linked-pc-refresh')?.click()`)
      const add = `document.querySelector('.linked-pc-agents button')`
      check('home offers a new task on office', await home.until(`!!${add}`, 15000))
      await home.js(`${add}.click()`)
      const startClaude = `[...document.querySelectorAll('.linked-pc-place button')].find(b => b.textContent === 'Claude')`
      check('with the folders office works in, by name only', await home.until(`!!(${startClaude})`, 20000))
      await home.shot('ssh-pc-link-7-new-agent')
      await home.js(`(${startClaude}).click()`)
      // Its terminal is behind the front tab, which does not draw: only the tab is looked at
      check('office starts it as a tab of its own', await office.until(`${tabs}.length === ${officeTabs} + 1`, 30000))
      check('without leaving the tab office was looking at', await officeFront() === front)
      const front2 = `[...document.querySelectorAll('.peer-chat')].find(e => getComputedStyle(e).visibility !== 'hidden' && e.offsetParent !== null)`
      const fresh = 'claude-2 에게 첫 지시'
      check('and home gets its chat, ready to type in', await home.until(`!!(${front2}) && !(${front2}).querySelector('textarea').disabled && !(${front2}).textContent.includes('어디까지')`, 20000))
      await home.js(`(${front2}).querySelector('textarea').focus()`)
      await home.send('Input.insertText', { text: fresh })
      await home.enter()
      check('the first line goes into the new agent', await waitFor(() => agent.read('claude-2-chat-text') === fresh) === true, agent.read('claude-2-chat-text'))
      await home.shot('ssh-pc-link-8-new-agent-chat')

      // A picture dropped on the chat at home reaches the agent's input as a file of office
      check('the sent line leaves the composer', await home.until(`(${front2}).querySelector('textarea').value === ''`, 10000))
      await home.js(`(() => {
        const canvas = Object.assign(document.createElement('canvas'), { width: 40, height: 30 })
        const context = canvas.getContext('2d')
        context.fillStyle = '#3b82f6'
        context.fillRect(0, 0, 40, 30)
        const bytes = Uint8Array.from(atob(canvas.toDataURL('image/png').split(',')[1]), c => c.charCodeAt(0))
        const data = new DataTransfer()
        data.items.add(new File([bytes], 'shot.png', { type: 'image/png' }))
        ;(${front2}).dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }))
      })()`)
      check('a dropped picture waits with the line', await home.until(`(${front2}).querySelectorAll('.peer-chat-images img').length === 1 && (${front2}).querySelector('.peer-chat-images img').naturalWidth === 40`, 5000))
      await home.js(`(${front2}).querySelector('textarea').focus()`)
      await home.send('Input.insertText', { text: '이 화면 봐줘' })
      await home.shot('ssh-pc-link-9-picture')
      await home.enter()
      const entered = () => agent.read('claude-2-chat-text') ?? ''
      check('and goes into the agent on office as a file there, with the words', await waitFor(() => /ezshell-clipboard-[^\n]*\.png/.test(entered()) && entered().includes('이 화면 봐줘'), 200) === true, entered())
      check('then the composer and the picture clear', await home.until(`(${front2}).querySelector('textarea').value === '' && !(${front2}).querySelector('.peer-chat-images')`, 15000))
      await home.shot('ssh-pc-link-10-picture-sent')
    }

    const peers = (await call(office, `pcLinkStatus()`)).peers
    await call(office, `pcLinkRemove('${peers[0].id}')`)
    await sleep(1500)
    check('after office removes the link, home has no linked PC', await home.until(`document.querySelectorAll('.linked-pc').length === 0`, 15000))
    if (windowsBuild) check('and the chat says it lost the other PC', await home.until(`!!document.querySelector('.peer-chat-closed') && document.querySelector('.peer-chat textarea').disabled`, 15000))

    for (const [name, driver] of [['home', home], ['office', office]]) {
      const problems = await pageProblems(driver)
      check(`${name}: no console errors`, problems.length === 0, problems.join(' | '))
    }
  } finally {
    await second.stop()
  }
  finish()
})().catch((error) => { console.error(error); process.exit(1) })
