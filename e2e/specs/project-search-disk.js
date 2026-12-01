// "이 PC" tab of the search panel (docs/plan/2026-12-01-disk-index-service.md) with the real bridge and no
// service installed: the tab opens without a project, says the fast search is off with its button, and the
// main process refuses searches and reveals that the service did not answer. The button is not pressed
// (it opens a UAC prompt). Needs the indexer built: npm run build:indexer (cargo).
const fs = require('node:fs')
const path = require('node:path')
const { connect, createChecks, pageProblems, sleep, unlock } = require('../support/driver')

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
  try {
    await unlock(driver)
    await sleep(800)
    for (let tap = 0; tap < 2; tap++) {
      await key('rawKeyDown', 'Shift', 'ShiftLeft', 16, 8)
      await key('keyUp', 'Shift', 'ShiftLeft', 16, 0)
      await sleep(80)
    }
    check('Shift twice opens the search panel', await until(`!!document.querySelector('.project-search')`, 5000))
    await js(`[...document.querySelectorAll('.project-search-mode')].find(tab => tab.textContent.includes('이 PC'))?.click()`)
    check('the 이 PC tab is in front', await until(`document.querySelector('.project-search-mode[aria-selected="true"]')?.textContent.includes('이 PC')`, 3000))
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
      const first = await js(`document.querySelector('.project-search-row')?.title`)
      check('a result is a full path on a drive', /^[A-Z]:\\/.test(first || ''), first)
      check('the footer counts them', await js(`/\\d+개/.test(document.querySelector('.project-search-total')?.textContent ?? '')`))
      check('the off switch is offered', await js(`!!document.querySelector('.project-search-disk-off')`))
      await shot('project-search-disk-ready')
      const users = await js(`window.electronAPI.diskIndexSearch('users\\\\', true)`)
      check('a path-word search answers', users?.success === true && users.results.length > 0, JSON.stringify(users).slice(0, 200))
      if (toggle) {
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
      check('the footer tells Enter reveals and Shift+Enter copies', await js(`document.querySelector('.project-search-foot')?.textContent.includes('탐색기에서 위치 열기') && document.querySelector('.project-search-foot')?.textContent.includes('경로 복사')`))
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
