// Claude counts down to refusing a permission request by itself: the chat's card stays the same one, with its
// buttons ready (docs/fix/2026-12-31-chat-approval-countdown-flicker.md)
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
    const card = `${cover}?.querySelector('.agent-chat-approval')`
    const option = `${card}?.querySelector('.agent-chat-approval-option:last-child')`
    const draw = seconds => fs.writeFileSync(path.join(profile, id + '-approval'), [
      ' │ timeout 100 node late1.cjs 1', '╌'.repeat(50),
      ` ⚠ Claude Code will automatically block this request in 1:${String(seconds).padStart(2, '0')}, to`,
      ' avoid holding up an unattended session', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No',
      ' ↑ 45 more lines', ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
    ].join('\r\n'))
    fs.writeFileSync(path.join(profile, id + '-approval-answer'), '')
    draw(30)
    check('the request shows as a card with its answers ready', await until(`${option}?.disabled === false`, 8000))
    // Every change of the card or of its buttons from here on
    await js(`(window.__card = ${card}, window.__locked = 0, window.__watch = new MutationObserver(() => {
      if (${card} !== window.__card || ${option}?.disabled) window.__locked++
    }), window.__watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] }))`)
    for (let seconds = 29; seconds > 23; seconds--) {
      draw(seconds)
      await sleep(1000)
    }
    check('the time left moves on in the card', await until(`${card}?.textContent.includes('in 1:24, to')`))
    check('the card stays the same one and its buttons never lock', await js(`window.__locked === 0 && ${card} === window.__card`), await js('window.__locked'))
    await shot('chat-approval-countdown')
    await js('window.__watch.disconnect()')
    const at = await js(`(() => { const box = ${option}.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 } })()`)
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 })
    const answered = () => { try { return fs.readFileSync(path.join(profile, id + '-approval-answer'), 'utf8') } catch { return '' } }
    for (let i = 0; i < 30 && !answered(); i++) await sleep(100)
    check('one press answers it', answered().startsWith('2'), JSON.stringify(answered()))
    const problems = await pageProblems(driver)
    check('no console errors', !problems.length, JSON.stringify(problems))
  } finally {
    driver.close()
  }
}
run().then(finish).catch(error => { console.error(error); process.exit(1) })
