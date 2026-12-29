// Where the arrival notice shows: beside the receiver's button or tab when it can be seen, otherwise in the
// status bar (docs/fix/2026-12-29-agent-delivery-notice-place.md)
const fs = require('fs')
const path = require('path')
const { connect, createChecks, sleep, unlock, openLocalAgent, pickTabGroup, pageProblems } = require('../support/driver')

const { check, finish } = createChecks()
const file = name => path.join(process.env.E2E_PROFILE, name)

async function run() {
  if (process.env.E2E_APP || process.platform !== 'win32') {
    console.log('SKIP local agent fixture needs the Windows development build')
    return
  }
  const driver = await connect()
  try {
    const { js, send, until, click, center } = driver
    await unlock(driver)
    // No flight: the notice shows at once
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    const [alpha, beta] = ['alpha', 'beta'].map(file)
    for (const folder of [alpha, beta]) fs.mkdirSync(folder)
    await js(`localStorage.setItem('ezshell.localProjects', ${JSON.stringify(JSON.stringify([alpha, beta]))});
      window.dispatchEvent(new Event('ezshell:local-projects-changed'))`)
    const mail = id => `document.querySelector('[aria-label="${id} 메시지함"]')`
    for (const [kind, id] of [['codex', 'codex-1'], ['claude', 'claude-2']]) {
      await openLocalAgent(driver, kind, alpha)
      if (!await until(`!!${mail(id)}`, 20000)) throw new Error(`${id} did not open`)
    }
    if (!await until(`window.electronAPI.agentMessagesSnapshot().then(state =>
      state.agents.length === 2 && state.agents.every(agent => agent.mcpConnected))`, 30000)) throw new Error('the agents did not connect')
    const tabId = id => js(`${mail(id)}.closest('[data-local-tab-id]').dataset.localTabId`)
    const tab = id => `document.querySelector('.terminal-tab[data-tab-id="${id}"]')`
    const [sender, receiver] = [await tabId('codex-1'), await tabId('claude-2')]
    const card = `[...document.querySelectorAll('.agent-delivery-notice')].find(item => item.offsetWidth > 0)`
    const line = `document.querySelector('.app-footer .agent-delivery-line')`
    let count = 0
    const deliver = async () => {
      if (!await until(`!${card} && !${line}`, 5000)) throw new Error('the last notice stayed')
      count++
      fs.rmSync(file('codex-1-result'), { force: true })
      fs.writeFileSync(file('codex-1-command'), `ezshell message send --to claude-2 --text note-${count} --request-id note-${count} --json`)
      if (!await until(`!!(${card} || ${line})`, 15000)) {
        const result = file('codex-1-result')
        throw new Error('no arrival was shown: ' + (fs.existsSync(result) ? fs.readFileSync(result, 'utf8') : 'the CLI did not answer'))
      }
    }
    const below = anchor => until(`(() => {
      const box = ${card}?.getBoundingClientRect(), at = ${anchor}?.getBoundingClientRect()
      return !!box && !!at && !${line} && box.left < at.right && box.right > at.left && Math.abs(box.top - at.bottom - 8) < 2
    })()`, 1200)
    // Inside the status bar, on none of its other items, naming both agents
    const inFooter = () => until(`(() => {
      const box = ${line}?.getBoundingClientRect()
      if (!box || ${card} || !['codex-1', 'claude-2', '메시지 도착'].every(text => ${line}.textContent.includes(text))) return false
      const bar = document.querySelector('.app-footer').getBoundingClientRect()
      return box.width > 0 && box.top >= bar.top && box.bottom <= bar.bottom &&
        box.left >= document.querySelector('.footer-left').getBoundingClientRect().right &&
        box.right <= document.querySelector('.footer-right').getBoundingClientRect().left
    })()`, 1200)

    await deliver()
    check('a receiver on screen keeps the card below its button', await below(mail('claude-2')))
    await js(`${tab(sender)}.querySelector('.terminal-tab-select').click()`)
    await deliver()
    check('a receiver in a background tab keeps the card below that tab', await below(tab(receiver)) || await below(`${tab(receiver)}.querySelector('.agent-tab-mail')`))

    await js(`${tab(receiver)}.querySelector('.terminal-tab-select').click()`)
    await deliver()
    await js(`${tab(sender)}.querySelector('.terminal-tab-select').click()`)
    check('switching tabs moves a shown card to the receiver\'s tab', await below(`${tab(receiver)}.querySelector('.agent-tab-mail')`))

    await js(`document.querySelector('.btn-quick-connect').click()`)
    await until(`!!document.querySelector('.quick-connect-modal')`)
    await deliver()
    check('nothing is drawn over an open dialog', await inFooter())
    for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await until(`!document.querySelector('.quick-connect-modal')`)

    for (let index = 0; index < 9; index++) {
      const before = await js(`document.querySelectorAll('.terminal-tab').length`)
      await openLocalAgent(driver, undefined, alpha)
      await until(`document.querySelectorAll('.terminal-tab').length > ${before}`)
    }
    await sleep(500)
    // The tab ends 150px left of the strip: under the sidebar, still inside the window
    await js(`(() => {
      const strip = document.querySelector('.terminal-tab-items')
      strip.scrollLeft = 0
      strip.scrollLeft = ${tab(receiver)}.getBoundingClientRect().right - strip.getBoundingClientRect().left + 150
    })()`)
    await deliver()
    check('a tab scrolled under the sidebar sends the notice to the status bar', await inFooter())
    await driver.shot('local-agent-delivery-footer')
    await js(`document.querySelector('.terminal-tab-items').scrollLeft = 99999`)
    await deliver()
    check('a tab scrolled out of the window does too', await inFooter())

    await openLocalAgent(driver, undefined, beta)
    if (!await until(`!${tab(receiver)}`, 3000)) await pickTabGroup(driver, 'beta')
    await deliver()
    check('a receiver in another work group does not cover the window buttons', await inFooter())
    check('the status bar notice goes away by itself', await until(`!${line}`, 3500))
    const problems = await pageProblems(driver)
    check('no console errors', problems.length === 0, problems.join('\n'))
  } finally {
    driver.close()
  }
}

run().then(finish).catch(error => { console.error(error); process.exitCode = 1 })
