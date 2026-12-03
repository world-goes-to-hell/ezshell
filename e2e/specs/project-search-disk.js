// "이 PC" tab of the search panel (docs/plan/2026-12-01-disk-index-service.md) with the real bridge and no
// service installed: the tab opens without a project, says the fast search is off with its button, and the
// main process refuses searches and reveals that the service did not answer. The button is not pressed
// (it opens a UAC prompt). Needs the indexer built: npm run build:indexer (cargo).
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { connect, createChecks, findPage, pageProblems, sleep, unlock } = require('../support/driver')

const { check, finish } = createChecks()
const SET = `(el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })) }`

;(async () => {
  const exe = path.join(__dirname, '..', '..', 'native', 'indexer', 'target', 'release', 'ezshell-indexer.exe')
  if (process.platform !== 'win32' || !fs.existsSync(exe)) {
    console.log('SKIP  needs Windows and the built indexer (npm run build:indexer)')
    process.exit(0)
  }
  const driver = await connect()
  const { js, until, send, shot } = driver
  const key = (type, keyName, code, vk, modifiers = 0) => send('Input.dispatchKeyEvent', { type, key: keyName, code, windowsVirtualKeyCode: vk, modifiers })
  const firstRow = `document.querySelector('.project-search-row.is-disk')`
  // The tooltip keeps the title in a data attribute while the pointer is over the row.
  const rowPath = selector => `((${selector})?.getAttribute('title') ?? (${selector})?.dataset.heldTitle)`
  const openMenuAt = async (selector, nearRight = false) => {
    const point = await js(`(() => { const box = (${selector}).getBoundingClientRect();
      return [Math.round(${nearRight ? 'box.right - 40' : 'box.left + 60'}), Math.round(box.top + box.height / 2)] })()`)
    await driver.click(...point, 'right')
    return point
  }
  const menuAt = ([x, y]) => until(`(() => {
    const menu = document.querySelector('.project-search-menu')
    if (!menu) return false
    const rect = menu.getBoundingClientRect()
    const expectedLeft = Math.min(${x}, innerWidth - 8 - rect.width)
    return Math.abs(rect.left - expectedLeft) <= 2 && Math.abs(rect.top - ${y}) <= 2
  })()`, 3000)
  try {
    await unlock(driver)
    await sleep(800)
    for (let tap = 0; tap < 2; tap++) {
      await key('rawKeyDown', 'Shift', 'ShiftLeft', 16, 8)
      await key('keyUp', 'Shift', 'ShiftLeft', 16, 0)
      await sleep(80)
    }
    check('Shift twice opens the search panel', await until(`!!document.querySelector('.project-search')`, 5000))
    check('the main window shows four tabs and their assigned keys', await js(`[...document.querySelectorAll('.project-search-mode')].map(tab => tab.querySelector('kbd')?.textContent ?? tab.textContent.trim()).join('|')`) === 'Shift Shift|Ctrl+Shift+F|Ctrl+Shift+E|최근',
      await js(`[...document.querySelectorAll('.project-search-mode')].map(tab => tab.textContent).join('|')`))
    await key('rawKeyDown', 'Escape', 'Escape', 27)
    await key('keyUp', 'Escape', 'Escape', 27)
    check('Escape closes it', await until(`!document.querySelector('.project-search')`, 3000))
    await key('rawKeyDown', 'E', 'KeyE', 69, 2 | 8)
    await key('keyUp', 'E', 'KeyE', 69, 0)
    check('Ctrl+Shift+E opens the search on the 이 PC tab', await until(`document.querySelector('.project-search-mode[aria-selected="true"]')?.textContent.includes('이 PC')`, 3000))
    check('without a project it does not ask for a local terminal', !(await js(`document.querySelector('.project-search')?.textContent.includes('로컬 작업 탭에서 쓸 수 있습니다')`)))
    let status = await js(`window.electronAPI.diskIndexStatus()`)
    // E2E_DISK_TOGGLE=1: press the real buttons (a UAC prompt each, someone must approve them at the PC)
    const toggle = process.env.E2E_DISK_TOGGLE === '1' && status?.state === 'off'
    if (toggle) {
      await until(`!!document.querySelector('.project-search-disk-button')`, 10000)
      await js(`document.querySelector('.project-search-disk-button').click()`)
      console.log('  (approve the UAC prompt to turn the service on)')
      check('turning on reaches ready', await until(`document.querySelector('.project-search-disk-off') !== null`, 120000))
      status = await js(`window.electronAPI.diskIndexStatus()`)
    }
    if (status?.state === 'ready' || status?.state === 'indexing') {
      // The service is installed (turned on beforehand): results, their count and copying a path
      await js(`(${SET})(document.querySelector('.project-search-input > input'), 'package.json')`)
      check('results are listed', await until(`document.querySelectorAll('.project-search-row').length > 0`, 10000),
        await js(`document.querySelector('.project-search')?.innerText.slice(0, 300)`))
      const first = await js(rowPath(firstRow))
      check('a result is a full path on a drive', /^[A-Z]:\\/.test(first || ''), first)
      check('the footer counts them', await js(`/\\d+개/.test(document.querySelector('.project-search-total')?.textContent ?? '')`))
      check('the off switch is offered', await js(`!!document.querySelector('.project-search-disk-off')`))
      await shot('project-search-disk-ready').catch(error => console.log(`  (screenshot not saved: ${error.code ?? error.message}, the file may be open in a viewer)`))
      const users = await js(`window.electronAPI.diskIndexSearch('users\\\\', true)`)
      check('a path-word search answers', users?.success === true && users.results.length > 0, JSON.stringify(users).slice(0, 200))

      // A text file written now: found, its menu, and a double-click opens it in ezShell's file window
      const name = `ezsh-e2e-open-${Date.now()}.txt`
      fs.writeFileSync(path.join(process.env.E2E_PROFILE, name), 'hello from the disk search spec\n')
      // The service reads the change journal every 200 ms; the panel searches once per change of the text
      await sleep(1000)
      await js(`(${SET})(document.querySelector('.project-search-input > input'), ${JSON.stringify(name)})`)
      check('a file written a moment ago is found', await until(`${rowPath(firstRow)}?.endsWith(${JSON.stringify(name)})`, 10000))
      const diskPoint = await openMenuAt(firstRow)
      const menu = await until(`!!document.querySelector('.project-search-menu')`, 3000)
        ? await js(`[...document.querySelectorAll('.project-search-menu [role="menuitem"]')].map(item => item.textContent).join('|')`) : ''
      check('right-click offers opening, copying the path and handing it to an agent', menu === 'ezShell로 열기|파일 탐색기로 열기|경로 복사Ctrl+Shift+C|에이전트에게 전달…', menu)
      check('the menu is drawn above the dialog', await js(`getComputedStyle(document.querySelector('.project-search-menu')).zIndex === '10000'`))
      check('the This PC menu opens at the pointer', await menuAt(diskPoint))
      await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
      check('Escape closes the menu', await until(`!document.querySelector('.project-search-menu')`, 3000))
      check('a single click only selects (the panel stays)', await js(`(() => { document.querySelector('.project-search-row').click(); return !!document.querySelector('.project-search') })()`))
      const before = new Set((await (await fetch(`${process.env.E2E_CDP}/json`)).json()).map(target => target.id))
      await js(`document.querySelector('.project-search-row').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
      const opened = await findPage(target => target.url.includes('remoteFileMode') && !before.has(target.id), 15000).catch(() => null)
      check('a double-click opens the text file in ezShell', !!opened, opened?.url)
      check('and the search panel closes', await until(`!document.querySelector('.project-search')`, 5000))
      if (opened) {
        try { await fetch(`${process.env.E2E_CDP}/json/close/${opened.id}`) } catch { /* gone */ }
      }
      // Open again for the off switch below
      for (let tap = 0; tap < 2; tap++) {
        await key('rawKeyDown', 'Shift', 'ShiftLeft', 16, 8)
        await key('keyUp', 'Shift', 'ShiftLeft', 16, 0)
        await sleep(80)
      }
      await until(`!!document.querySelector('.project-search')`, 5000)
      await js(`[...document.querySelectorAll('.project-search-mode')].find(tab => tab.textContent.includes('이 PC'))?.click()`)
      await until(`!!document.querySelector('.project-search-disk-off')`, 10000)
      const recentTab = `[...document.querySelectorAll('.project-search-mode')].find(tab => tab.textContent.trim() === '최근')`
      const probe = await js(`window.electronAPI.diskIndexRecent('ezshell-recent-probe')`)
      await js(`${recentTab}.click()`)
      if (probe?.state === 'update') {
        check('an older running service shows the update action in Recent', await until(`document.querySelector('.project-search-disk-button')?.textContent === '색인기 업데이트'`))
        await shot('project-search-recent-update')
      } else {
        check('the installed service supports recent files', probe?.success === true, JSON.stringify(probe))
        const trial = fs.mkdtempSync(path.join(os.homedir(), 'ezshell-recent-test-'))
        const prefix = path.basename(trial)
        const files = ['a', 'b', 'c'].map(letter => path.join(trial, `${prefix}-${letter}.txt`))
        const agentDir = path.join(trial, '.codex')
        const agentFile = path.join(agentDir, `${prefix}-session.jsonl`)
        const row = file => `[...document.querySelectorAll('.project-search-row.is-disk')].find(row => ${rowPath('row')} === ${JSON.stringify(file)})`
        const selected = `document.querySelectorAll('.project-search-row[aria-checked="true"]').length`
        const input = `document.querySelector('.project-search-input > input')`
        const item = label => `[...document.querySelectorAll('.project-search-menu [role="menuitem"]')].find(row => row.textContent.includes(${JSON.stringify(label)}))`
        const escape = async () => { await key('rawKeyDown', 'Escape', 'Escape', 27); await key('keyUp', 'Escape', 'Escape', 27) }
        try {
          await js(`(${SET})(${input}, ${JSON.stringify(prefix)})`)
          fs.writeFileSync(files[0], 'first test file\n')
          check('Recent polls for a new file inside the user folder', await until(`!!${row(files[0])}?.textContent.includes('추가')`, 12000))
          fs.writeFileSync(files[1], 'second test file\n')
          check('the latest file goes first', await until(`${rowPath(firstRow)} === ${JSON.stringify(files[1])}`, 12000))
          await js(`${row(files[1])}.click(); ${row(files[0])}.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))`)
          check('Ctrl+click keeps both files selected', await until(`${selected} === 2 && document.querySelector('.project-search-selection')?.textContent.includes('2개 선택')`))
          fs.writeFileSync(files[2], 'third test file\n')
          check('polling retains the two selected paths after a newer row appears', await until(`!!${row(files[2])} && ${selected} === 2`, 12000))
          await js(`navigator.clipboard.writeText = async value => { window.copiedRecentPaths = value }; ${input}.focus()`)
          await key('rawKeyDown', 'C', 'KeyC', 67, 2 | 8)
          await key('keyUp', 'C', 'KeyC', 67)
          const chosen = [files[1], files[0]]
          check('Ctrl+Shift+C copies the selected paths one per line', await until(`window.copiedRecentPaths === ${JSON.stringify(chosen.join('\n'))}`))
          const recentPoint = await openMenuAt(row(files[1]))
          check('the menu offers both actions for the two selected paths', await until(`!!${item('선택한 2개 에이전트에게 전달…')} && !!${item('선택한 2개 경로 복사')}`))
          check('the Recent menu opens at the pointer', await menuAt(recentPoint))
          await shot('project-search-recent-selection')
          await driver.click(...await driver.center(item('선택한 2개 에이전트에게 전달…')))
          const message = '이 파일들을 확인해 주세요:\n' + chosen.map(file => '- ' + file).join('\n')
          check('the existing agent dialog opens with both paths and no message is sent', await until(`document.querySelector('.copied-text-agent-dialog textarea')?.value === ${JSON.stringify(message)}`))
          await escape()
          await until(`!!${row(files[2])}`)
          await send('Emulation.setDeviceMetricsOverride', { width: 720, height: 640, deviceScaleFactor: 1, mobile: false })
          try {
            const edgePoint = await openMenuAt(row(files[2]), true)
            check('right-click outside the selection scopes the menu to that file only', await until(`${selected} === 1 && !!${item('에이전트에게 전달…')} && !${item('선택한 2개')}`))
            check('the menu shifts just enough to stay inside the right edge', await menuAt(edgePoint))
            await escape()
            check('Escape closes the menu and returns focus to search', await until(`!document.querySelector('.project-search-menu') && document.activeElement === ${input}`))
          } finally {
            await send('Emulation.clearDeviceMetricsOverride')
          }
          await escape()
          check('Escape clears selection and leaves the search panel open', await until(`${selected} === 0 && !!document.querySelector('.project-search')`))
          await key('rawKeyDown', ' ', 'Space', 32, 2)
          await key('keyUp', ' ', 'Space', 32)
          await key('rawKeyDown', 'ArrowDown', 'ArrowDown', 40, 8)
          await key('keyUp', 'ArrowDown', 'ArrowDown', 40)
          check('Ctrl+Space and Shift+Down select a keyboard range', await until(`${selected} === 2`))
          const filter = "document.querySelector('.project-search-agent-filter')"
          fs.mkdirSync(agentDir)
          fs.writeFileSync(agentFile, 'test fixture\n')
          check('Recent includes an agent file while the filter is off', await until(
            `!!${row(agentFile)} && ${filter}?.getAttribute('aria-pressed') === 'false'`, 12000))
          await js(`${filter}.click()`)
          check('the filter hides the agent file and keeps ordinary files visible', await until(
            `!!${row(files[0])} && !${row(agentFile)} && ${filter}.getAttribute('aria-pressed') === 'true'`))
          check('the filter selection is saved', await js(
            "JSON.parse(localStorage.getItem('ezshell.projectSearch')).state.hideRecentAgentFiles"))
          const diskTab = "[...document.querySelectorAll('.project-search-mode')].find(tab => tab.textContent.includes('이 PC'))"
          await js(`${diskTab}.click()`)
          check('the agent filter is only shown in Recent', await until(`!${filter}`))
          await js(`${recentTab}.click()`)
          check('returning to Recent keeps the filter active', await until(`${filter}?.getAttribute('aria-pressed') === 'true' && !!${row(files[0])} && !${row(agentFile)}`))
          await js(`${filter}.click()`)
          check('turning off the filter restores the agent file', await until(`!!${row(agentFile)}`))
        } finally {
          if (fs.existsSync(agentFile)) fs.unlinkSync(agentFile)
          if (fs.existsSync(agentDir)) fs.rmdirSync(agentDir)
          for (const file of files) if (fs.existsSync(file)) fs.unlinkSync(file)
          fs.rmdirSync(trial)
        }
      }
      if (toggle) {
        await js(`[...document.querySelectorAll('.project-search-mode')].find(tab => tab.textContent.includes('이 PC'))?.click()`)
        await until(`!!document.querySelector('.project-search-disk-off')`, 10000)
        await js(`document.querySelector('.project-search-disk-off').click()`)
        console.log('  (approve the UAC prompt to turn the service off)')
        check('turning off brings the button back', await until(`document.querySelector('.project-search-disk-button')?.textContent === '빠른 전체 검색 켜기'`, 60000))
      }
    } else {
      check('with no service it says the fast search is off, with its button',
        await until(`document.querySelector('.project-search-disk-button')?.textContent === '빠른 전체 검색 켜기'`, 10000),
        await js(`document.querySelector('.project-search')?.innerText.slice(0, 300)`))
      check('the regex switch is hidden on this tab', !(await js(`!!document.querySelector('.project-search-regex')`)))
      await js(`(${SET})(document.querySelector('.project-search-input > input'), 'main.js')`)
      await sleep(400)
      check('nothing is listed while it is off', await js(`document.querySelectorAll('.project-search-row').length === 0`))
      check('the footer tells Enter opens and Ctrl+Shift+C copies', await js(`document.querySelector('.project-search-foot')?.textContent.includes('Ctrl+Shift+C경로 복사')`))
      await shot('project-search-disk-off')

      check('status says off', status?.success === true && status.state === 'off', JSON.stringify(status))
      const search = await js(`window.electronAPI.diskIndexSearch('main.js')`)
      check('a search is refused while off', search?.success === false && search.state === 'off', JSON.stringify(search))
    }
    const reveal = await js(`window.electronAPI.diskIndexReveal('C:\\\\Windows\\\\notepad.exe')`)
    check('reveal refuses a path no search returned', reveal?.success === false, JSON.stringify(reveal))
    const bad = await js(`window.electronAPI.diskIndexSearch('${'a'.repeat(300)}')`)
    check('a query over 256 characters is refused before the bridge', bad?.success === false && !bad.state, JSON.stringify(bad))
    const problems = await pageProblems(driver)
    check('no console errors or CSP refusals', problems.length === 0, problems.join(' | '))
  } catch (error) {
    check('the spec ran', false, error.stack)
  }
  finish()
})()
