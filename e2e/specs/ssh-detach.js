// Detached windows of an SSH tab: the terminal moved to its own window and merged back (the same
// shell, the screen carried over both ways), and the SFTP panel popped out to a window and returned.
// Run by e2e/run.js, which starts e2e/support/sshd.js for specs named ssh-*.
const http = require('node:http')
const { sleep, createChecks, connect, pages, findPage, unlock, connectSsh, PANEL } = require('../support/driver')
const { check, finish } = createChecks()

;(async () => {
  const main = await connect()
  const { js, until, type, enter, shot } = main

  const mainText = () => js(`[...(${PANEL}?.querySelectorAll('.terminal-container[data-pane="main"] .xterm-rows > div') || [])].map(r => r.textContent).join('\\n')`)
  const sayInMain = async (word) => {
    await main.send('Page.bringToFront')
    await js(`${PANEL}.querySelector('.terminal-container[data-pane="main"] .xterm-helper-textarea').focus()`)
    await type(word)
    await enter()
    await until(`(${PANEL}?.textContent || '').includes(${JSON.stringify(word)})`, 8000)
  }
  // The server side of an SFTP view. Its text runs cells together ("etc11-10 09:00"), so a word
  // boundary never matches: the rows are read one by one. The test server's root holds etc and var.
  const REMOTE_TEXT = (root) => `[...document.querySelectorAll('${root} .remote-pane .file-item')].map(r => r.textContent.trim().slice(0, 24)).join(' | ').slice(0, 300)`
  const REMOTE_LISTED = (root) => `(() => { const rows = [...document.querySelectorAll('${root} .remote-pane .file-item')].map(r => r.textContent.trim()); return rows.some(t => t.startsWith('etc')) && rows.some(t => t.startsWith('var')) })()`
  const tabCount = () => js(`document.querySelectorAll('.terminal-tab').length`)
  const windowCount = async () => (await pages()).length

  await unlock(main)
  check('an SSH tab connects to the test server', await connectSsh(main))
  await sayInMain('IN-MAIN-WINDOW')

  // ================= Terminal to its own window =================
  // Drag straight out from the strip. The source gets dragend even though the pointer never
  // entered the terminal area. CDP pointer input does not start a native HTML drag.
  const dragOutside = selector => js(`(() => {
    const tab = document.querySelector(${JSON.stringify(selector)})
    const dataTransfer = new DataTransfer()
    tab.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }))
    tab.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer, clientX: innerWidth / 2, clientY: -24 }))
  })()`)
  await dragOutside('.terminal-tab')

  const terminalPage = await findPage((t) => t.url.includes('terminalMode'), 15000)
  check('dragging the tab straight above the window opens a terminal window', !!terminalPage, JSON.stringify((await pages()).map(p => p.url.split('?')[1] || 'main')))
  if (!terminalPage) return finish()
  check('the tab leaves the main window', await until(`document.querySelectorAll('.terminal-tab').length === 0`, 8000), String(await tabCount()))

  const term = await connect((t) => t.id === terminalPage.id)
  const windowText = () => term.js(`[...document.querySelectorAll('.terminal-window-container .xterm-rows > div')].map(r => r.textContent).join('\\n')`)
  check('the window shows a terminal', await term.until(`!!document.querySelector('.terminal-window-container .xterm-rows')`, 15000))
  check('with the screen the tab had', await term.until(`(document.querySelector('.terminal-window-container .xterm-rows')?.textContent || '').includes('IN-MAIN-WINDOW')`, 10000), (await windowText()).trim().slice(-120))
  await term.send('Page.bringToFront')
  await term.js(`document.querySelector('.terminal-window-container .xterm-helper-textarea').focus()`)
  await term.type('IN-OWN-WINDOW')
  await term.enter()
  check('it is the same shell and it answers in the window', await term.until(`(document.querySelector('.terminal-window-container .xterm-rows')?.textContent || '').includes('IN-OWN-WINDOW')`, 8000), (await windowText()).trim().slice(-120))
  check('no new login happened (one greeting of the test shell)', ((await windowText()).match(/fake shell/g) || []).length === 1, (await windowText()).trim().slice(0, 120))
  const terminalContent = `document.querySelector('.terminal-window-content')`
  const textarea = `${terminalContent}.querySelector('.xterm-helper-textarea')`
  const doesShow = text => `${terminalContent}.querySelector('.xterm-rows')?.textContent.includes(${JSON.stringify(text)})`
  const ctrlKey = (key, code, keyCode) => term.js(`(() => {
    const input = ${textarea}
    const options = ${JSON.stringify({ key, code, keyCode, ctrlKey: true, bubbles: true, cancelable: true })}
    const available = input.dispatchEvent(new KeyboardEvent('keydown', options))
    input.dispatchEvent(new KeyboardEvent('keyup', options))
    return available
  })()`)
  if (process.platform !== 'darwin') {
    // A synthetic key event cannot use the system clipboard. Supply the subsequent paste event ourselves.
    const shortcutKeptNative = await ctrlKey('v', 'KeyV', 86)
    await term.js(`(() => {
      const data = new DataTransfer()
      data.setData('text/plain', 'shell-count')
      ${textarea}.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
    })()`)
    await term.enter()
    check('Ctrl+V leaves the paste event available and sends the clipboard text once to the detached SSH shell',
      shortcutKeptNative && await term.until(doesShow('OPEN-SHELLS 1')) && ((await windowText()).match(/OPEN-SHELLS 1/g) || []).length === 1)
  }
  await term.js(`navigator.clipboard.readText = async () => 'll /var /etc'; navigator.clipboard.writeText = async value => { window.copiedTerminalText = value }`)
  const clipboardPoint = await term.center(terminalContent)
  const rightClick = () => term.click(...clipboardPoint, 'right')
  await rightClick()
  const clipboardMenu = await term.until(`!!${term.item('붙여넣기')} && !!${term.item('복사')} && !!${term.item('모두 선택')}`, 6000)
  check('the detached terminal offers its own clipboard menu', clipboardMenu)
  if (clipboardMenu) {
    await term.shot('ssh-detach-clipboard-menu')
    await term.pick('붙여넣기')
    const focused = await term.until(`document.activeElement === ${textarea}`)
    await term.enter()
    check('menu Paste uses the detached SSH shell and returns keyboard focus', focused && await term.until(doesShow('old.txt')) && await term.until(doesShow('hosts')))
    await rightClick()
    await term.pick('모두 선택')
    await rightClick()
    await term.pick('복사')
    check('the detached clipboard menu copies selected output', await term.until(`window.copiedTerminalText?.includes('IN-OWN-WINDOW')`))
    await term.js(`window.copiedTerminalText = ''`)
    await ctrlKey('c', 'KeyC', 67)
    check('Ctrl+C copies the selection in the detached terminal', await term.until(`window.copiedTerminalText?.includes('IN-OWN-WINDOW')`))
    await term.js(`delete navigator.clipboard.readText; delete navigator.clipboard.writeText`)
  }
  await term.shot('ssh-detach-1-window')

  const web = http.createServer((_request, response) => response.end('SSH web link'))
  await new Promise(resolve => web.listen(0, '127.0.0.1', resolve))
  try {
    const { port } = web.address()
    const address = `http://127.0.0.1:${port}/ssh-link`
    const label = 'SSH-LINK'
    await term.type(`web-link ${port}`)
    await term.enter()
    const row = `([...document.querySelectorAll('.terminal-window-content .xterm-rows > div')]
      .find(line => line.textContent.includes(${JSON.stringify(label)})))`
    if (!(await term.until(`!!${row}`, 8000))) throw new Error(`the detached terminal did not draw the OSC 8 link: ${(await windowText()).trim()}`)
    const point = await term.js(`(() => {
      const row = ${row}
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
      let index = row.textContent.indexOf(${JSON.stringify(label)}) + 2
      for (let node; (node = walker.nextNode()); index -= node.length) {
        if (index >= node.length) continue
        const range = document.createRange()
        range.setStart(node, index)
        range.setEnd(node, index + 1)
        const r = range.getBoundingClientRect()
        return [r.left + r.width / 2, r.top + r.height / 2]
      }
    })()`)
    await term.click(...point)
    check('the web link menu separates opening and copying without a trailing separator', await term.until(`
      [...document.querySelectorAll('.terminal-menu > .terminal-menu-item, .terminal-menu > .terminal-menu-separator')]
        .map(row => row.matches('.terminal-menu-separator') ? '|' : row.textContent.trim()).join(',') ===
        'ezShell 브라우저에서 열기,브라우저에서 열기,|,주소 복사'
    `, 5000))
    await term.pick('ezShell 브라우저에서 열기')
    check('a named SSH hyperlink opens an ezShell tab from the detached window', await main.until(`(() => {
      const id = document.querySelector('.terminal-tab.active[data-tab-id^="browser:"]')?.dataset.tabId
      return id && window.electronAPI.browserReviewState(id).then(state => state.url === ${JSON.stringify(address)} && !state.loading)
    })()`))
    await js(`document.querySelector('.terminal-tab.active[data-tab-id^="browser:"] .tab-close').click()`)
  } finally {
    web.close()
  }

  // ---- Merge back ----
  await term.js(`document.querySelector('[aria-label="메인 창으로 병합"]').click()`)
  check('병합 closes the window', await (async () => { const start = Date.now(); while (Date.now() - start < 10000) { if (!(await pages()).some(p => p.url.includes('terminalMode'))) return true; await sleep(300) } return false })())
  term.close()
  check('and the tab is back in the main window', await until(`document.querySelectorAll('.terminal-tab').length === 1`, 10000), String(await tabCount()))
  check('with what was typed in the window on its screen', await until(`(${PANEL}?.textContent || '').includes('IN-OWN-WINDOW')`, 10000), (await mainText()).trim().slice(-160))
  check('and not marked as disconnected', await js(`!document.querySelector('.connection-lost')`))
  await sleep(800)
  await sayInMain('BACK-IN-MAIN')
  check('the shell answers in the main window again', /BACK-IN-MAIN/.test(await mainText()), (await mainText()).trim().slice(-160))
  check('still the same shell (one greeting)', ((await mainText()).match(/fake shell/g) || []).length === 1)

  // ================= SFTP panel to its own window =================
  await js(`[...${PANEL}.querySelectorAll('.terminal-header-btn')].find(b => (b.title || b.dataset.heldTitle || '').includes('SFTP')).click()`)
  check('the SFTP panel opens', await until(`!!document.querySelector('.sftp-panel')`, 10000))
  check('and lists the server folder', await until(REMOTE_LISTED('.sftp-panel'), 10000), String(await js(REMOTE_TEXT('.sftp-panel'))))
  await sleep(500)
  await js(`[...document.querySelectorAll('.sftp-panel .sftp-btn')].find(b => (b.title || b.dataset.heldTitle || '').includes('새 창으로 열기')).click()`)

  const sftpPage = await findPage((t) => t.url.includes('sftpMode'), 15000)
  check('새 창으로 열기 opens an SFTP window', !!sftpPage, JSON.stringify((await pages()).map(p => p.url.split('?')[1] || 'main')))
  if (!sftpPage) return finish()
  check('the docked panel hides while the window is open', await until(`!document.querySelector('.sftp-panel')`, 8000))
  const sftp = await connect((t) => t.id === sftpPage.id)
  check('the window lists the server folder', await sftp.until(REMOTE_LISTED('.sftp-window'), 15000), String(await sftp.js(REMOTE_TEXT('.sftp-window'))))
  await sftp.shot('ssh-detach-2-sftp-window')
  // The terminal in the main window is not disturbed by the window using the same connection
  await sayInMain('WHILE-SFTP-WINDOW')
  check('the shell keeps answering while the SFTP window is open', /WHILE-SFTP-WINDOW/.test(await mainText()))

  await sftp.js(`document.querySelector('[aria-label="메인 창으로 병합"]').click()`)
  check('병합 closes the SFTP window', await (async () => { const start = Date.now(); while (Date.now() - start < 10000) { if (!(await pages()).some(p => p.url.includes('sftpMode'))) return true; await sleep(300) } return false })())
  sftp.close()
  check('and the docked panel comes back', await until(`!!document.querySelector('.sftp-panel')`, 10000))
  check('with the folder listed again', await until(REMOTE_LISTED('.sftp-panel'), 10000), String(await js(REMOTE_TEXT('.sftp-panel'))))
  check('only the main window is left', (await windowCount()) === 1, String(await windowCount()))
  await shot('ssh-detach-3-back')

  // The screen-split strip uses the same outside-drop path. A tab left inside the window stays there.
  check('a second SSH tab connects for the split-strip test', await connectSsh(main))
  const secondId = await js(`document.querySelector('.terminal-tab.active').dataset.tabId`)
  await js(`(() => {
    const tab = document.querySelector('.terminal-tab.active')
    const area = document.querySelector('.terminal-area')
    const dataTransfer = new DataTransfer()
    const box = area.getBoundingClientRect()
    window.splitSshTab = { tab, dataTransfer, x: box.right - 12, y: box.top + box.height / 2 }
    tab.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }))
  })()`)
  await js(`(() => {
    const { dataTransfer, x, y } = window.splitSshTab
    document.querySelector('.terminal-area').dispatchEvent(new DragEvent('dragover', {
      bubbles: true, cancelable: true, dataTransfer, clientX: x, clientY: y
    }))
  })()`)
  await until(`!!document.querySelector('.drop-zone-right.active')`)
  await js(`(() => {
    const { tab, dataTransfer, x, y } = window.splitSshTab
    tab.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer, clientX: x, clientY: y }))
  })()`)
  const splitSelector = '.split-pane[data-screen="1"] .split-pane-tab-item'
  check('the second SSH tab is in the split strip', await until(`document.querySelector(${JSON.stringify(splitSelector)})?.dataset.tabId === ${JSON.stringify(secondId)}`))
  await js(`(() => {
    const tab = document.querySelector(${JSON.stringify(splitSelector)})
    const area = document.querySelector('.terminal-area')
    const dataTransfer = new DataTransfer()
    const point = { clientX: innerWidth / 2, clientY: 10 }
    tab.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }))
    area.dispatchEvent(new DragEvent('dragleave', { bubbles: true, dataTransfer, ...point }))
    tab.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer, ...point }))
  })()`)
  check('leaving the terminal area but staying in the window keeps the SSH tab',
    await js(`document.querySelector(${JSON.stringify(splitSelector)})?.dataset.tabId === ${JSON.stringify(secondId)}`) && (await windowCount()) === 1)
  await dragOutside(splitSelector)
  const splitWindow = await findPage(target => target.url.includes('terminalMode'), 15000)
  check('dragging from the split strip detaches the same SSH session', !!splitWindow && new URL(splitWindow.url).searchParams.get('sessionId') === secondId)
  check('the first SSH tab remains in the main window', await until(`document.querySelectorAll('.terminal-tab').length === 1 && document.querySelector('.terminal-tab').dataset.tabId !== ${JSON.stringify(secondId)}`))

  finish()
})().catch((error) => { console.error(error); process.exit(1) })
