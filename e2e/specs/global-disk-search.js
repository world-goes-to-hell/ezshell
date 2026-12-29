// Ctrl+Shift+E while another program is in front: the search panel in its own window, the main window untouched
// (docs/plan/2026-12-29-disk-search-overlay.md). The helper's signal and the index are stand-ins (localAgentApp.js).
const fs = require('fs')
const path = require('path')
const { connect, createChecks, sleep, unlock, openLocalAgent, pageProblems, SET } = require('../support/driver')
const { check, finish } = createChecks()

async function run() {
  if (process.platform !== 'win32' || process.env.E2E_APP) {
    console.log('SKIP the fixture needs the Windows development build')
    return
  }
  const driver = await connect()
  let panel
  try {
    const { js, until } = driver
    await unlock(driver)
    const folder = path.join(process.env.E2E_PROFILE, 'work')
    fs.mkdirSync(folder)
    await openLocalAgent(driver, 'claude', folder)
    await until(`window.electronAPI.agentMessagesSnapshot().then(state => state.agents.some(agent => agent.mcpConnected))`, 30000)
    await js(`window.focusCount = 0; window.addEventListener('focus', () => { window.focusCount++ })`)
    const press = () => fs.writeFileSync(path.join(process.env.E2E_PROFILE, 'test-search-disk'), '')
    press()
    panel = await connect(target => target.url.endsWith('/disk-search.html'))
    const input = `document.querySelector('.project-search-input > input')`
    const row = `document.querySelector('.project-search-row.is-disk')`
    check('the panel opens in its own window with the search box focused', await panel.until(`document.activeElement === ${input} && !!${input}`, 8000))
    check('the main window shows no search panel and is not brought forward', await js(`!document.querySelector('.project-search') && window.focusCount === 0`))
    check('only the tabs that need no project are there', await panel.js(`[...document.querySelectorAll('.project-search-mode')].map(tab => tab.firstElementChild.nextSibling.textContent).join() === '이 PC,최근'`))
    check('it has the main window\'s theme', await panel.js('document.documentElement.dataset.theme') === await js('document.documentElement.dataset.theme'))
    await panel.js(`(${SET})(${input}, 'probe')`)
    check('typing lists the files of this PC', await panel.until(`${row}?.title.endsWith('probe-report.txt')`))
    check('the page behind the panel is see-through', await panel.js(`getComputedStyle(document.body).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(document.documentElement).backgroundColor === 'rgba(0, 0, 0, 0)'`))
    await panel.shot('global-disk-search')
    await panel.js(`${row}.querySelector('.project-search-forget').click()`)
    check('a path can be copied, with its notice', await panel.until(`document.querySelector('.toast')?.textContent.includes('복사됨')`))
    check('the main window cannot open what only the panel found', (await js(`window.electronAPI.diskIndexReveal(${JSON.stringify(path.join(process.env.E2E_PROFILE, 'probe-report.txt'))})`)).success === false)

    await panel.js(`${input}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
    check('Escape closes it', await panel.until(`!document.querySelector('.project-search')`))
    check('a closed panel cannot search', (await panel.js(`window.electronAPI.diskIndexSearch('probe')`)).success === false)
    press()
    check('the next opening keeps the search', await panel.until(`${input}?.value === 'probe' && !!${row}`))

    await panel.js(`${row}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }))`)
    const send = `[...document.querySelectorAll('.project-search-menu [role="menuitem"]')].find(item => item.textContent.includes('에이전트에게 전달'))`
    await panel.until(`!!${send}`)
    await panel.js(`${send}.click()`)
    check('handing a file to an agent goes on in the main window', await until(`document.querySelector('.copied-text-agent-dialog textarea')?.value.includes('probe-report.txt')`))
    check('and the panel closes', await panel.until(`!document.querySelector('.project-search')`))
    await sleep(100)
    const problems = [...await pageProblems(panel), ...await pageProblems(driver)]
    check('no console errors', problems.length === 0, problems.join('\n'))
  } finally {
    panel?.close()
    driver.close()
  }
}

run().then(finish).catch(error => { console.error(error); process.exitCode = 1 })
