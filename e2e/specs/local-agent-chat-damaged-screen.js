// A damaged screen under the chat is drawn again instead of leaving the chat (docs/fix/2026-12-31-chat-damaged-screen-redraw.md)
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
    const state = `window.electronAPI.agentChatScreenState(${JSON.stringify(shellId)})`
    const composer = `${state}.then(screen => screen?.composer ?? null)`
    if (!await until(`${composer}.then(value => value === 'empty')`)) throw new Error('No composer')
    const damage = async () => {
      fs.writeFileSync(path.join(profile, id + '-damaged'), '')
      fs.writeFileSync(path.join(profile, id + '-screen'), Array(12).fill('#'.repeat(60)).join('\r\n'))
      return until(`${composer}.then(value => value === null)`)
    }

    await sleep(1500)
    await js(`(window.__leftChat = false, new MutationObserver(() => { if (!${input}) window.__leftChat = true }).observe(document.body, { childList: true, subtree: true }))`)
    check('the damaged screen hides the composer', await damage())
    check('it comes back by itself', await until(`${composer}.then(value => value === 'empty')`, 9000))
    await sleep(1500)
    check('and the pane stayed a chat', await js(`!!${input} && !window.__leftChat`))
    check('no key was sent for it', !fs.existsSync(path.join(profile, id + '-chat-text')))

    // Not again within ten seconds
    await sleep(9000)
    await damage()
    await js(`${input}.focus()`)
    await send('Input.insertText', { text: '화면이 깨져도 보내기' })
    await press('Enter', 13)
    let sent = false
    let toast = ''
    for (let i = 0; i < 80 && !sent; i++) {
      await sleep(100)
      toast ||= await js(`document.querySelector('.toast')?.textContent ?? ''`)
      try { sent = fs.readFileSync(path.join(profile, id + '-chat-text'), 'utf8') === '화면이 깨져도 보내기' } catch { /* not yet */ }
    }
    check('a message goes out over a damaged screen', sent, toast)
    await shot('chat-damaged-screen')

    // A screen of the CLI's own is still there once drawn again: the terminal shows it
    await sleep(10500)
    fs.writeFileSync(path.join(profile, id + '-screen'), 'Settings\r\n  Theme      dark\r\n  Esc to close')
    check('a real screen of the CLI still opens the terminal', await until(`!${cover} && !!document.querySelector('.agent-screen-return')`, 12000))
    const problems = await pageProblems(driver)
    check('no console errors', !problems.length, JSON.stringify(problems))
  } finally {
    driver.close()
  }
}
run().then(finish).catch(error => { console.error(error); process.exit(1) })
