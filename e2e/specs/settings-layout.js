// The settings window's layout (2026-11-27 user request): the categories in a column on the left of a wider
// dialog, only the content scrolling; a narrow window picks the category from a list at the top instead.
// Run by e2e/run.js (fresh profile, no server needed).
const { createChecks, connect, unlock, pageProblems, sleep } = require('../support/driver')
const { check, finish } = createChecks()

;(async () => {
  const driver = await connect()
  const { send, js, until, shot } = driver
  await send('Page.bringToFront')
  await send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await unlock(driver)
  await js(`window.electronAPI.saveSessions(Array.from({length: 47}, (_, i) => ({
    id: 'layout-' + i, name: '서버 ' + i, host: 'test.invalid', username: 'tester', port: 22, authType: 'password'
  })))`)
  await send('Page.reload')
  await sleep(1200)
  await unlock(driver)

  const openSettings = async () => {
    const comma = { key: ',', code: 'Comma', windowsVirtualKeyCode: 188, modifiers: process.platform === 'darwin' ? 4 : 2 }
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...comma })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...comma })
    return until(`!!document.querySelector('.settings-tabs-list')`, 5000)
  }
  const selectTab = label => js(`[...document.querySelectorAll('.settings-tabs-list > [role=tab]')]
    .find(tab => tab.textContent.trim() === ${JSON.stringify(label)})
    .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`)
  const visible = selector => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && el.getClientRects().length > 0 })()`

  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false })
  const previousFocus = `document.querySelector('.title-bar-min')`
  await js(`${previousFocus}.focus()`)
  if (!await openSettings()) throw new Error('settings did not open')
  await until(`!document.querySelector('.settings-modal')?.getAnimations().length`, 3000)

  const wide = await js(`(() => {
    // Layout sizes: the opening animation scales the dialog for a moment
    const dialog = { width: document.querySelector('.settings-modal').offsetWidth }
    const list = document.querySelector('.settings-tabs-list').getBoundingClientRect()
    const listWidth = document.querySelector('.settings-tabs-list').offsetWidth
    const tabs = [...document.querySelectorAll('.settings-tabs-list > [role=tab]')]
    const rects = tabs.map(tab => tab.getBoundingClientRect())
    const content = document.querySelector('.settings-tabs > .settings-tab-content:not([hidden])').getBoundingClientRect()
    return {
      width: dialog.width, listWidth, viewport: innerWidth, labels: tabs.map(tab => tab.textContent.trim()),
      column: rects.every(rect => Math.abs(rect.left - rects[0].left) < 1) && rects.every((rect, i) => i === 0 || rect.top >= rects[i - 1].bottom - 1),
      labelsWhole: tabs.every(tab => tab.scrollWidth <= tab.clientWidth),
      contentRight: content.left >= list.right - 1,
      orientation: document.querySelector('.settings-tabs-list').getAttribute('aria-orientation')
    }
  })()`)
  // 진단 정보 shows once main offers it (docs/plan/2026-11-28-diagnostics.md)
  const categories = ['테마', '터미널', '브라우저', '키보드 단축키', '백업', 'MCP', '원격 접속', '로켓챗', '개발 도구', 'Claude 계정']
  if (await js(`typeof window.electronAPI.diagnosticsReport === 'function'`)) categories.push('진단 정보')
  check(`the wide dialog is 980px with a 180px column of the ${categories.length} categories, each name whole`,
    wide.width === 980 && wide.listWidth === 180 && wide.labels.join('|') === categories.join('|') && wide.column && wide.labelsWhole && wide.contentRight,
    JSON.stringify(wide))
  check('the column is a vertical tab list and the narrow list is hidden', wide.orientation === 'vertical' && !(await js(visible('.settings-category-picker'))))
  await shot('settings-layout-wide')
  check('theme summary names the selected preview', await js(`
    !!document.querySelector('.theme-preview-work') &&
    document.querySelector('.theme-current strong')?.textContent === document.querySelector('.theme-card.selected .theme-name')?.textContent
  `))

  const filter = `document.querySelector('[role=group][aria-label="테마 필터"]')`
  const selectedFilter = `${filter}?.querySelector('[aria-pressed=true]')`
  check('the named theme filter group starts on 전체', await js(`${selectedFilter}?.textContent.trim() === '전체'`))
  await js(`[...${filter}.querySelectorAll('button')].find(button => button.textContent.trim() === '다크').click()`)
  check('choosing 다크 updates the reported filter and the cards', await until(`
    ${selectedFilter}?.textContent.trim() === '다크' && ${filter}.querySelectorAll('[aria-pressed=true]').length === 1 &&
    document.querySelectorAll('.theme-card').length > 0 &&
    [...document.querySelectorAll('.theme-card .theme-category')].every(category => category.textContent.trim() === '다크')
  `))

  // Only the content scrolls: the column stays where it is (a lower window, so a long category overflows)
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 620, deviceScaleFactor: 1, mobile: false })
  await selectTab('백업')
  check('all sessions share the outer scroller and export stays in view', await until(`(() => {
    const list = document.querySelector('.session-backup .session-list')
    const scroll = list?.closest('.settings-content')
    if (!scroll || list.querySelectorAll('.is-session').length !== 47) return false
    const button = scroll.querySelector('.backup-btn-primary')
    const visible = () => button.getBoundingClientRect().bottom <= scroll.getBoundingClientRect().bottom + 1
    if (!visible() || list.scrollHeight > list.clientHeight + 1) return false
    scroll.scrollTop = scroll.scrollHeight
    const result = scroll.scrollTop > 0 && visible()
    scroll.scrollTop = 0
    return result
  })()`))
  await shot('settings-backup')
  await js("document.querySelector('.backup-search').focus()")
  await send('Input.insertText', { text: '서버 46' })
  check('search narrows the export selection', await until("document.querySelectorAll('.backup-tree .is-session').length === 1"))
  for (const [key, code, windowsVirtualKeyCode] of [['Tab','Tab',9], [' ','Space',32]]) {
    for (const type of ['rawKeyDown','keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode })
  }
  check('Space selects just the matching session', await until("document.querySelector('.backup-btn-primary')?.textContent.includes('(1)')"))
  await selectTab('로켓챗')
  check('Rocket.Chat save is visible before scrolling', await until(`(() => {
    const save = document.querySelector('.rocketchat-fields button[type=submit]')
    return save && save.getBoundingClientRect().bottom <= save.closest('.settings-content').getBoundingClientRect().bottom + 1
  })()`))
  await shot('settings-rocketchat')
  let scrolled = null
  for (const label of ['원격 접속', '개발 도구', '백업', '터미널']) {
    await selectTab(label)
    await new Promise(resolve => setTimeout(resolve, 600))
    scrolled = await js(`(() => {
      // The category's own scroller (.settings-content), or the content box
      const tab = document.querySelector('.settings-tabs > .settings-tab-content:not([hidden])')
      const content = tab.querySelector('.settings-content') ?? tab
      if (content.scrollHeight <= content.clientHeight) return null
      const before = document.querySelector('.settings-tabs-list').getBoundingClientRect().top
      content.scrollTop = content.scrollHeight
      return { label: ${JSON.stringify(label)}, moved: content.scrollTop > 0, listStays: document.querySelector('.settings-tabs-list').getBoundingClientRect().top === before }
    })()`)
    if (scrolled) break
  }
  check('a long category scrolls on its own while the column stays', !!scrolled && scrolled.moved && scrolled.listStays, JSON.stringify(scrolled))
  await selectTab('키보드 단축키')
  check('the chosen category is marked in the column', await until(`document.querySelector('.settings-tabs-list [data-state=active]')?.textContent.trim() === '키보드 단축키'`, 3000))

  // A narrow window: the list at the top shows the category and picks another
  await send('Emulation.setDeviceMetricsOverride', { width: 640, height: 760, deviceScaleFactor: 1, mobile: false })
  check('a narrow dialog hides the column and shows the list with the current category', await until(`
    !${visible('.settings-tabs-list')} && ${visible('.settings-category-picker')} &&
    document.querySelector('.settings-category-picker select').value === 'shortcuts'`, 3000))
  check('the content takes the dialog’s whole width', await js(`(() => {
    const dialog = document.querySelector('.settings-modal').getBoundingClientRect()
    const content = document.querySelector('.settings-tabs > .settings-tab-content:not([hidden])').getBoundingClientRect()
    return content.left - dialog.left < 2 && dialog.right - content.right < 2
  })()`))
  await js(`(() => { const select = document.querySelector('.settings-category-picker select'); select.value = 'terminal'; select.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  check('picking from the list opens that category', await until(`
    document.querySelector('.settings-tabs > .settings-tab-content:not([hidden]) .settings-section-title')?.textContent.includes('글꼴 크기')`, 3000))
  await shot('settings-layout-narrow')

  await send('Emulation.clearDeviceMetricsOverride')
  const escape = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...escape })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...escape })
  check('Escape after Ctrl+, returns focus to the previously focused button', await until(`
    !document.querySelector('.settings-modal') && document.activeElement === ${previousFocus}
  `, 3000))

  const settingsTrigger = `document.querySelector('.title-bar button[aria-label="설정"]')`
  const close = `document.querySelector('.settings-modal button[aria-label="설정 닫기"]')`
  await driver.click(...await driver.center(settingsTrigger))
  if (!await until(`!!${close} && !document.querySelector('.settings-modal').getAnimations().length`)) throw new Error('settings did not reopen')
  await driver.click(...await driver.center(close))
  check('clicking 설정 닫기 returns focus to the title bar settings button', await until(`
    !document.querySelector('.settings-modal') && document.activeElement === ${settingsTrigger}
  `, 3000))

  const problems = await pageProblems(driver)
  check('no console errors', problems.length === 0, problems.join(' | '))
  finish()
})().catch(error => { console.error(error); process.exit(1) })
