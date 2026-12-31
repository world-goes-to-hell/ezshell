// A checklist of Claude in a session with a name, which stays under its key hint: answered and sent from the chat's question card
// (docs/fix/2026-12-31-chat-checklist-without-submit.md)
const fs = require('node:fs')
const path = require('node:path')
const { connect, createChecks, openLocalAgent, pageProblems, sleep, unlock } = require('../support/driver')

const { check, finish } = createChecks()

async function run() {
  if (process.env.E2E_APP || process.platform !== 'win32') {
    console.log('SKIP local agent fixture needs the Windows development build')
    return
  }
  const profile = process.env.E2E_PROFILE
  const driver = await connect()
  const { js, send, until, shot } = driver
  try {
    await unlock(driver)
    await send('Page.bringToFront')
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    const press = async (key, windowsVirtualKeyCode, modifiers = 0) => {
      for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode, modifiers })
    }
    const pane = `[...document.querySelectorAll('.local-terminal-tab')].find(tab => getComputedStyle(tab).visibility === 'visible')?.querySelector('.local-terminal-pane')`
    const cover = `${pane}?.querySelector('.agent-chat-cover')`
    const input = `${cover}?.querySelector('.agent-chat-input')`
    await openLocalAgent(driver, 'claude', profile)
    if (!await until(`!!${pane}?.querySelector('.xterm-helper-textarea')`)) throw new Error('The local terminal did not open')
    const agent = `(async () => (await window.electronAPI.agentMessagesSnapshot()).agents.find(agent => agent.active && agent.status === 'idle'))()`
    if (!await until(`${agent}.then(Boolean)`, 15000)) throw new Error('The agent did not get ready')
    const { id, shellId } = await js(agent)
    if (!await until(`!!${cover}`, 1500)) {
      await js(`${pane}.querySelector('.xterm-helper-textarea').focus()`)
      await press('F11', 122, 10)
    }
    if (!await until(`!!${input}`)) throw new Error('The chat did not open')
    const session = '5a6f0d9e-1b2c-4d3e-8f90-0a1b2c3d4e5f'
    const file = name => path.join(profile, id + name)
    const read = name => { try { return fs.readFileSync(file(name), 'utf8') } catch { return '' } }
    const wait = async name => { for (let i = 0; i < 100 && !read(name); i++) await sleep(100); return read(name) }
    fs.writeFileSync(file('-status.json'), JSON.stringify({ session_id: session, model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, context_window: { used_percentage: 10, context_window_size: 1000000 } }))
    fs.writeFileSync(file('-command'), `"%EZSHELL_TEST_AGENT_EXE%" "%EZSHELL_AGENT_USAGE_SCRIPT%" < "${file('-status.json')}"`)
    if (!await wait('-result')) throw new Error('The session was not reported')
    const questions = [{
      question: '댓글 창에서 답장할 때 어느 부분을 고칠까요?', header: '답장 UI', multiSelect: true,
      options: [{ label: '입력창 위 미리보기 (추천)', description: '입력창 안에 붙입니다.' }, { label: '보낸 답장 말풍선', description: '모양을 고칩니다.' }, { label: '둥근 단추', description: '겹침을 고칩니다.' }]
    }]
    const projects = path.join(profile, 'claude-home', 'projects', 'test')
    fs.mkdirSync(projects, { recursive: true })
    fs.writeFileSync(path.join(projects, session + '.jsonl'), [
      { type: 'user', uuid: 'u1', timestamp: '2026-12-31T10:00:00Z', message: { role: 'user', content: '답장 화면을 고쳐 줘' } },
      { type: 'assistant', uuid: 'a1', timestamp: '2026-12-31T10:00:01Z', message: { id: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_ask', name: 'AskUserQuestion', input: { questions } }] } }
    ].map(entry => JSON.stringify(entry) + '\n').join(''))
    fs.writeFileSync(file('-program-status'), 'state=working:app=claude')
    fs.writeFileSync(file('-ask-dialog'), JSON.stringify({ questions, modern: true, below: '─'.repeat(20) + ' New ezShell message: read it (Branch 4) ─' }))
    const card = `${cover}?.querySelector('.agent-ask')`
    check('the checklist shows as the question card, not as plain numbered choices', await until(`
      ${card}?.textContent.includes('어느 부분을 고칠까요?') && ${card}.querySelectorAll('.agent-ask-option').length >= 3 && !${cover}.querySelector('.agent-chat-approval:not(.agent-ask)')
    `, 15000))
    const press1 = async target => {
      if (!await until(`(${target})?.disabled === false`, 4000)) throw new Error('Stayed disabled: ' + target)
      await driver.click(...await driver.center(target))
    }
    const option = label => `[...${card}.querySelectorAll('.agent-ask-option')].find(button => button.textContent.includes(${JSON.stringify(label)}))`
    await press1(option('입력창 위 미리보기'))
    await press1(option('둥근 단추'))
    const sendButton = `${card}?.querySelector('.agent-ask-send')`
    check('it can be sent', await until(`${sendButton}?.disabled === false && ${sendButton}.offsetWidth > 0`), await js(`${sendButton}?.textContent`))
    await shot('chat-ask-checklist')
    await press1(sendButton)
    await sleep(300)
    if (await js(`!!${card}?.querySelector('.agent-ask-review')`)) await press1(`${card}.querySelector('.agent-ask-review .agent-ask-send')`)
    const submitted = await wait('-ask-submitted')
    check('Claude gets the picked answers', submitted === JSON.stringify(['입력창 위 미리보기 (추천), 둥근 단추']), submitted)
    await sleep(3000)
    check('nothing says it failed, and the chat stays', await js(`!document.querySelector('.toast') && !!${cover}`), await js(`document.querySelector('.toast')?.textContent`))
    const problems = await pageProblems(driver)
    check('no console errors', !problems.length, JSON.stringify(problems))
  } finally {
    driver.close()
  }
}
run().then(finish).catch(error => { console.error(error); process.exit(1) })
