// A terminal in a tab that is not in front does not redraw while its program writes (2026-11-30 usage check:
// every hidden tab redrew its rows like the front one). It shows the latest output, at the current size, when
// it comes back to the front.
const { connect, createChecks, unlock, sleep } = require('../support/driver')

const { check, finish } = createChecks()

;(async () => {
  const driver = await connect()
  const { js, until, send } = driver
  try {
    await unlock(driver)
    const stripTabs = `[...document.querySelectorAll('.terminal-tabs .terminal-tab')]`
    const shown = `[...document.querySelectorAll('.xterm')].find(x => getComputedStyle(x).visibility !== 'hidden' && x.getBoundingClientRect().width > 0)`
    const openLocal = async count => {
      await js(`document.querySelector('.local-terms-btn[aria-label="새 로컬 터미널"]').click()`)
      await until(`${stripTabs}.length === ${count}`, 15000)
      await sleep(2500)
    }
    await openLocal(1)
    await js(`${shown}.querySelector('.xterm-helper-textarea').focus()`)
    // A counter that rewrites one row ~12 times a second, like an agent's status line
    await send('Input.insertText', { text: "$n=0; while(1){$n++; [Console]::Write([char]13+'tick '+$n); Start-Sleep -m 80}" })
    for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'rawKeyDown' ? { text: '\r' } : {}) })
    const firstRows = `${stripTabs}.length && [...document.querySelectorAll('.xterm')][0]`
    check('the counter runs in the first tab', await until(`/tick \\d+/.test(${firstRows}.querySelector('.xterm-rows').textContent)`, 8000))
    const firstCols = await js(`${firstRows}.querySelector('.xterm-rows > div').textContent.length`)

    await openLocal(2)
    const count = await js(`(async () => {
      const rows = ${firstRows}.querySelector('.xterm-rows')
      let changes = 0
      const observer = new MutationObserver(records => { changes += records.length })
      observer.observe(rows, { childList: true, subtree: true, characterData: true })
      await new Promise(r => setTimeout(r, 2000))
      observer.disconnect()
      return { changes, hidden: getComputedStyle(${firstRows}).visibility === 'hidden' }
    })()`)
    check('a hidden tab does not redraw its terminal while the program writes', count.hidden && count.changes === 0, JSON.stringify(count))

    // Widen the sidebar while the first tab is hidden (the terminal area narrows): it fits the new size once
    // it is in front again
    const sidebar = `document.querySelector('.sidebar')`
    const sidebarWidth = await js(`${sidebar}.style.getPropertyValue('--sidebar-width')`)
    await js(`${sidebar}.style.setProperty('--sidebar-width', (${sidebar}.getBoundingClientRect().width + 240) + 'px')`)
    await sleep(800)
    const lastSeen = await js(`+(${firstRows}.querySelector('.xterm-rows').textContent.match(/tick (\\d+)/g) || ['tick 0']).at(-1).slice(5)`)
    await js(`${stripTabs}[0].click()`)
    check('back in front it shows the latest output at once', await until(`(() => {
      const ticks = ${firstRows}.querySelector('.xterm-rows').textContent.match(/tick (\\d+)/g) || []
      return ticks.length > 0 && +ticks.at(-1).slice(5) > ${lastSeen} + 10
    })()`, 3000))
    const cols = await js(`${firstRows}.querySelector('.xterm-rows > div').textContent.length`)
    check('and fits the size the window took while it was hidden', cols < firstCols, JSON.stringify({ firstCols, cols }))
    const after = await js(`(async () => {
      const rows = ${firstRows}.querySelector('.xterm-rows')
      let changes = 0
      const observer = new MutationObserver(records => { changes += records.length })
      observer.observe(rows, { childList: true, subtree: true, characterData: true })
      await new Promise(r => setTimeout(r, 1000))
      observer.disconnect()
      return changes
    })()`)
    check('in front it redraws as the program writes', after > 5, String(after))
    await js(`${sidebar}.style.setProperty('--sidebar-width', ${JSON.stringify(sidebarWidth)})`)
    await driver.shot('local-hidden-tab-render')
  } finally {
    driver.close()
  }
  finish()
})().catch(error => { console.error(error); process.exit(1) })
