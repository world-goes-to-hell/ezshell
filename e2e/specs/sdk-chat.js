const { spawn } = require('node:child_process')
const { once } = require('node:events')
const path = require('node:path')
const { connect, createChecks, openLocalAgent, unlock, pageProblems } = require('../support/driver')
const { check, finish } = createChecks()

async function run() {
  if (process.env.E2E_APP) return
  const probe = require('node:net').createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  process.env.E2E_CDP = 'http://127.0.0.1:' + port
  const root = process.env.E2E_PROFILE
  const app = spawn(require('electron'), [require.resolve('../support/sdkChatApp.js'), '--remote-debugging-port=' + port,
    '--user-data-dir=' + path.join(root, 'sdk'), '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
  { stdio: 'ignore', windowsHide: true })
  let driver
  try {
    driver = await connect()
    const { js, send, until, shot } = driver
    await unlock(driver)
    await send('Page.bringToFront')
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent',
      { type, key: ',', code: 'Comma', windowsVirtualKeyCode: 188, modifiers: process.platform === 'darwin' ? 4 : 2 })
    if (!await until("!!document.querySelector('.settings-tabs-list')")) throw Error('Settings not found')
    await js("[...document.querySelectorAll('.settings-tabs-list > [role=tab]')].find(tab => tab.textContent.trim()==='터미널').dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}))")
    check('both providers default to terminal', await until("document.querySelectorAll('.sdk-mode input[value=terminal]:checked').length === 2"))
    await js("document.querySelectorAll('.sdk-mode input[value=sdk]').forEach(input => input.click())")
    check('both SDK settings persist independently', await until("['claude','codex'].every(k => localStorage.getItem('ezshell.agentMode.'+k)==='sdk')"))
    await shot('sdk-settings')
    for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await until("!document.querySelector('.settings-tabs-list')")
    for (const kind of ['claude', 'codex']) {
      await openLocalAgent(driver, kind, root)
      const name = kind === 'claude' ? 'Claude' : 'Codex'
      const card = "[...document.querySelectorAll('.sdk-chat')].find(c => c.querySelector('strong')?.textContent.includes('" + name + "'))"
      if (!await until("!!" + card, 12000)) throw Error(name + ' missing ' + await js("document.querySelector('.toast')?.textContent"))
      await js(card + ".querySelector('textarea').focus()")
      if (kind === 'claude') {
        const value = card + ".querySelector('textarea').value"
        const key = async (name, windowsVirtualKeyCode) => { for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode }) }
        await send('Input.insertText', { text: '이거 /rev' })
        check('the SDK chat lists skills in the middle of a message', await until(card + ".querySelector('.agent-chat-slash')?.textContent.includes('/demo:review')", 5000))
        await key('Enter', 13)
        check('Enter fills the skill in without sending', await until(value + " === '이거 /demo:review '") && await js("!" + card + ".querySelector('.agent-chat-user-message')"), await js(value))
        await js(card + ".querySelector('textarea').select()")
        await key('Backspace', 8)
        await until(value + " === ''")
      }
      await send('Input.insertText', { text: '연결 확인' })
      await js(card + ".querySelector('.agent-chat-send').click()")
      if (kind === 'codex') {
        if (!await until("!!" + card + ".querySelector('.sdk-request')", 9000)) throw Error('No approval ' + await js(card + '.textContent'))
        await js(card + ".querySelector('.sdk-request .btn-primary').click()")
      }
      check(name + ' receives the fixture reply', await until(card + ".textContent.includes('" + name + " 응답 확인')", 8000), await js(card + '.textContent'))
    }
    await shot('sdk-chat')
    const problems = await pageProblems(driver)
    check('no console errors', !problems.length, JSON.stringify(problems))
  } finally {
    driver?.close()
    app.kill()
  }
}
run().then(finish).catch(error => { console.error(error); process.exit(1) })
