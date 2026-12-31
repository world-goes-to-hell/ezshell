const fs = require('node:fs')
const path = require('node:path')
const { connect, createChecks, openLocalAgent, pageProblems, sleep, unlock } = require('../support/driver')
const { check, finish } = createChecks()

;(async () => {
  if (process.platform !== 'win32' || process.env.E2E_APP) {
    console.log('SKIP local agent fixture needs the Windows development build')
    return
  }
  const driver = await connect()
  const { send, js, until, center, click, move } = driver
  const syncKey = async (key, windowsVirtualKeyCode) => {
    const options = { key, code: key, windowsVirtualKeyCode }
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...options })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...options })
  }
  const tab = () => syncKey('Tab', 9)
  // A shortcut as the window gets it: modifiers Alt 1, Ctrl 2, Shift 8 (CDP)
  const chord = async (key, code, windowsVirtualKeyCode, modifiers) => {
    const options = { key, code, windowsVirtualKeyCode, modifiers }
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...options })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...options })
  }
  // The work overview's default shortcut, Ctrl+Alt+Space (Tab Tab until 2026-11-24)
  const overview = () => chord(' ', 'Space', 32, 3)
  const esc = () => syncKey('Escape', 27)
  const q = selector => `document.querySelector(${JSON.stringify(selector)})`
  const dialog = q('.work-overview')
  const row = id => q(`.work-overview-agent[data-agent-id="${id}"]`)
  const project = id => `${row(id)}?.closest('.work-overview-project')`
  const pane = id => `${q(`[aria-label="${id} 메시지함"]`)}?.closest('[data-local-shell-id]')`
  const preview = q('.work-overview-preview-host')
  const activeTab = `${q('.terminal-tab.active')}?.dataset.tabId`
  const profile = process.env.E2E_PROFILE
  const service = path.join(profile, 'service')
  const tools = path.join(profile, 'tools')
  fs.mkdirSync(service)
  fs.mkdirSync(tools)

  await unlock(driver)
  await send('Page.bringToFront')
  await js(`localStorage.setItem('ezshell.localProjects', ${JSON.stringify(JSON.stringify([service, tools]))});
    window.dispatchEvent(new Event('ezshell:local-projects-changed'))`)
  await openLocalAgent(driver, 'codex', service)
  if (!(await until(`!!${pane('codex-1')}`))) throw new Error('Codex fixture did not open')
  const codexTab = await js(`${pane('codex-1')}.dataset.localTabId`)
  await openLocalAgent(driver, 'claude', tools)
  if (!(await until(`${pane('claude-2')}?.dataset.localTabId === ${activeTab} && !!${activeTab}`))) throw new Error('Claude fixture did not open')
  const claudeTab = await js(activeTab)
  // The disk search opens over the other program instead (global-disk-search)
  for (const [mode, label] of [['file', '파일']]) {
    fs.writeFileSync(path.join(profile, 'test-search-' + mode), '')
    check('external search focuses ' + mode, await until(`
      document.querySelector('.project-search-mode[aria-selected=true]')?.textContent.startsWith('${label}') &&
      document.activeElement.matches('.project-search-input input') && ${activeTab} === ${JSON.stringify(claudeTab)}`, 5000))
    await esc()
    await until(`!document.querySelector('.project-search')`, 3000)
  }
  const originalSize = await js('[outerWidth, outerHeight, screenX, screenY].join()')
  const originalBounds = `[outerWidth, outerHeight, screenX, screenY].join() === ${JSON.stringify(originalSize)}`
  await js(`window.overviewResizeCount = 0; window.addEventListener('resize', () => { window.overviewResizeCount++ })`)
  const codexShell = await js(`${pane('codex-1')}.dataset.localShellId`)
  fs.writeFileSync(path.join(profile, 'codex-1-program-status'), 'state=blocked:app=codex:kind=question:msg=VGVzdA==')
  fs.writeFileSync(path.join(profile, 'claude-2-program-status'), 'state=working:app=claude-code')

  const openSessions = q('.local-open-sessions details')
  const summaryToggle = q('.local-open-sessions-toggle')
  const attention = q('.local-open-sessions-attention')
  check('the sidebar starts with a compact session count and shows the project that needs a reply', await until(`
    ${openSessions}?.open === false && ${summaryToggle}?.textContent.includes('2세션') &&
    ${attention}?.textContent === '응답 필요 1service' && !${q('.local-open-sessions .local-agent-chip')}
  `))
  await js(`${attention}.click()`)
  check('an attention row goes to the session that waits', await until(`
    ${activeTab} === ${JSON.stringify(codexTab)} && ${pane('codex-1')}?.contains(document.activeElement)
  `))
  await js(`${summaryToggle}.click()`)
  check('expanding the session summary shows a count for each project', await until(`
    ${openSessions}?.open && [...document.querySelectorAll('.local-open-sessions-list .local-open-sessions-jump')]
      .map(button => button.textContent).join(',') === 'service1세션,tools1세션'
  `))
  const openRow = name => `[...document.querySelectorAll('.local-open-sessions-jump')].find(row => row.textContent.startsWith('${name}'))`
  await js(`${openRow('tools')}.click(); ${openRow('service')}.click()`)
  const sessionRows = `[...document.querySelectorAll('.local-open-sessions-session')]`
  check('a project opens its sessions in place, with their agents and states', await until(`
    ${sessionRows}.map(row => row.textContent).join(',') === 'Codex 1응답 필요,Claude Code 2작업 중'
  `), await js(`${sessionRows}.map(row => row.textContent).join(',')`))
  await driver.shot('local-work-sidebar-session-summary')
  await js(`${sessionRows}[1].click()`)
  check('a session row goes to its terminal', await until(`
    ${activeTab} === ${JSON.stringify(claudeTab)} && ${pane('claude-2')}?.contains(document.activeElement)
  `))
  await js(`${openRow('tools')}.click()`)
  check('pressing the project again folds its sessions', await until(`${sessionRows}.length === 1`))
  await js(`${summaryToggle}.click()`)

  await js(`${q('.project-hud-indicator')}.click()`)
  const hud = await connect(target => target.url.endsWith('/project-hud.html'))
  const hudAgent = id => q(`.project-hud-panel [data-agent-id="${id}"]`)
  try {
    check('the HUD groups the live agent chips by registered project and reflects their status', await hud.until(`
      ${hudAgent('codex-1')}?.closest('li').querySelector('.project-hud-name').textContent === 'service' &&
      ${hudAgent('codex-1')}?.dataset.status === 'blocked' &&
      ${hudAgent('claude-2')}?.closest('li').querySelector('.project-hud-name').textContent === 'tools' &&
      ${hudAgent('claude-2')}?.dataset.status === 'working'
    `))
    await hud.js(`${hudAgent('codex-1')}.click()`)
    check('clicking a HUD agent opens its project and focuses its exact terminal pane', await until(`
      ${activeTab} === ${JSON.stringify(codexTab)} && ${pane('codex-1')}?.contains(document.activeElement)
    `))
    await hud.js(`${hudAgent('claude-2')}.click()`)
    await until(`${activeTab} === ${JSON.stringify(claudeTab)}`)
    await hud.shot('local-project-hud-agents')
    await hud.js(`${q('.project-hud-close')}.click()`)
  } finally { hud.close() }

  // Pressed while the Claude pane's terminal has the keyboard: a shell's Tab Tab completion opened it before
  await js(`${pane('claude-2')}.querySelector('.xterm-helper-textarea')?.focus()`)
  await tab()
  await tab()
  await sleep(200)
  check('Tab Tab no longer opens the work overview', await js(`!${dialog}`))
  await overview()
  check('Ctrl+Alt+Space in a terminal shows both workspaces and the live agent states', await until(`
    ${row('codex-1')}?.closest('.work-overview-project').querySelector('h3').textContent === 'service' &&
    ${row('claude-2')}?.closest('.work-overview-project').querySelector('h3').textContent === 'tools' &&
    ${row('codex-1')}?.dataset.status === 'blocked' && ${row('claude-2')}?.dataset.status === 'working' &&
    getComputedStyle(${q('.work-overview-backdrop')}).backdropFilter === 'none' &&
    getComputedStyle(${project('codex-1')}).animationName === 'none'
  `), await js(`${dialog}?.textContent`))
  check('the overview lays out project cards within the existing window', await until(`
    ${originalBounds} && window.overviewResizeCount === 0 &&
    ${q('.work-overview-grid')}.children.length === 2 &&
    getComputedStyle(${q('.work-overview-grid')}).gridTemplateColumns.split(' ').length > 1
  `), await js('JSON.stringify({ bounds: [outerWidth, outerHeight, screenX, screenY], resizes: window.overviewResizeCount })'))

  await click(...await center(`${project('codex-1')}?.querySelector('h3')`))
  check('clicking inside a project card keeps the overview open', await js(`!!${dialog}`))
  const gap = await js(`(() => {
    const first = ${project('codex-1')}.getBoundingClientRect()
    const second = ${project('claude-2')}.getBoundingClientRect()
    return [(first.right + second.left) / 2, first.top + first.height / 2]
  })()`)
  await click(...gap)
  check('clicking the empty space between cards closes the overview without resizing the window', await until(`
    !${dialog} && ${originalBounds} && window.overviewResizeCount === 0
  `))
  await overview()
  if (!(await until(`!!${row('codex-1')}`))) throw new Error('The overview did not reopen after clicking the background')

  await js(`window.overviewTestPane = ${pane('codex-1')}`)
  await move(...await center(row('codex-1')))
  check('hover shows the real Codex shell while Claude remains the active tab', await until(`
    ${preview}?.contains(${pane('codex-1')}) && ${activeTab} === ${JSON.stringify(claudeTab)}
  `))
  // Most of the viewport height (2026-11-24 user request: 460px showed only a few lines)
  const previewHeight = await js(`(() => {
    const box = document.querySelector('.work-overview-preview').getBoundingClientRect()
    return { height: Math.round(box.height), top: Math.round(box.top), bottom: Math.round(box.bottom), viewport: innerHeight }
  })()`)
  check('the preview takes most of the viewport height and stays within it',
    previewHeight.height >= Math.min(Math.round(previewHeight.viewport * 0.8), previewHeight.viewport - 40) - 2 &&
    previewHeight.top >= 0 && previewHeight.bottom <= previewHeight.viewport, JSON.stringify(previewHeight))
  await driver.shot('local-work-overview')
  const screen = `${pane('codex-1')}?.querySelector('.xterm-screen')`
  await move(...await center(q('.work-overview-preview .work-overview-header')))
  await move(...await center(screen))
  await sleep(2700)
  const stillPreviewing = await js(`${preview}?.contains(${pane('codex-1')}) === true`)
  check('moving from the preview header into the terminal keeps it open without a click', stillPreviewing)
  if (!stillPreviewing) throw new Error('The preview closed while the pointer was inside the terminal')
  await click(...await center(screen))
  const inputPath = path.join(profile, codexShell.replace(':', '-') + '-input')
  const readInput = () => fs.existsSync(inputPath) ? fs.readFileSync(inputPath, 'utf8') : ''
  const offset = readInput().length
  await send('Input.insertText', { text: 'preview answer' })
  await driver.enter()
  for (let attempt = 0; attempt < 20 && !readInput().slice(offset).includes('preview answer\r'); attempt++) await sleep(100)
  check('typing and Enter in the temporary view reach the selected shell', readInput().slice(offset).includes('preview answer\r'))
  check('interacting with the preview keeps the other workspace active', await js(`${activeTab} === ${JSON.stringify(claudeTab)}`))
  const background = await js('[innerWidth / 2, innerHeight - 10]')
  await move(...background)
  await sleep(650)
  check('leaving the preview keeps it open while its input has focus', await js(`
    ${preview}?.contains(document.activeElement) && ${preview}.contains(${pane('codex-1')})
  `))

  await move(...await center(screen))
  const overviewBounds = await js('[outerWidth, outerHeight, screenX, screenY].join()')
  const previewBounds = await js(`JSON.stringify(${preview}.parentElement.getBoundingClientRect())`)
  fs.writeFileSync(path.join(profile, 'test-mcp-approval'), '')
  const approval = q('.mcp-approval')
  const deny = q('.mcp-approval .btn-secondary')
  if (!await until(`!!${approval} && ${approval}.contains(document.activeElement)`)) throw new Error('MCP approval did not take focus')
  await esc()
  await click(...background)
  await sleep(550)
  check('MCP approval stays in front without shifting the overview or its preview', await js(`
    ${approval}?.contains(document.activeElement) &&
    [outerWidth, outerHeight, screenX, screenY].join() === ${JSON.stringify(overviewBounds)} &&
    ${preview}?.contains(window.overviewTestPane) &&
    JSON.stringify(${preview}.parentElement.getBoundingClientRect()) === ${JSON.stringify(previewBounds)} &&
    getComputedStyle(${q('.mcp-approval-overlay')}).backdropFilter === 'none'
  `))
  if (!await until(`!!${deny} && !${deny}.disabled`)) throw new Error('MCP deny action did not become available')
  await click(...await center(deny))
  check('denying an MCP request returns focus to the same previewed terminal', await until(`
    !${approval} && ${preview}?.contains(document.activeElement) &&
    ${preview}.contains(window.overviewTestPane)
  `))

  await esc()
  check('Escape returns the same terminal node to its regular tab and back to the list', await until(`
    ${dialog} && !${preview} && window.overviewTestPane === ${pane('codex-1')} && ${pane('codex-1')}?.closest('.terminal-wrapper') &&
    document.activeElement === ${row('codex-1')} && ${activeTab} === ${JSON.stringify(claudeTab)}
  `))
  await move(...await center(row('codex-1')))
  await until(`${preview}?.contains(${pane('codex-1')})`)
  await move(...await center(screen))
  await move(...background)
  check('leaving an unfocused terminal preview returns to the list', await until(`${dialog} && !${preview}`))
  await click(...await center(row('codex-1')))
  check('click switches workspaces and focuses the selected agent', await until(`
    !${dialog} && ${activeTab} === ${JSON.stringify(codexTab)} && ${pane('codex-1')}?.contains(document.activeElement)
  `))
  check('window bounds stay fixed through opening, previewing and closing the overview', await until(`
    ${originalBounds} && window.overviewResizeCount === 0
  `))

  const [x, y] = await center(screen)
  await driver.menuPick(x, y, '분할', '좌우 분할')
  const splitPanes = `[...${pane('codex-1')}.parentElement.querySelectorAll('.local-terminal-pane[data-local-shell-id]')]`
  check('the agent tab has two panes before previewing', await until(`${splitPanes}.length === 2`))
  check('the summary counts both sessions in a split terminal', await until(`${summaryToggle}?.textContent.includes('3세션')`))
  await overview()
  if (!(await until(`!!${row('codex-1')}`))) throw new Error('The overview did not reopen')
  await move(...await center(row('codex-1')))
  check('preview isolates the selected pane in a split tab', await until(`
    ${preview}?.contains(${pane('codex-1')}) &&
    ${splitPanes}.filter(pane => pane.checkVisibility()).length === 1 && ${pane('codex-1')}.checkVisibility()
  `), await js(`JSON.stringify({ inPreview: !!${preview}?.contains(${pane('codex-1')}), preview: !!document.querySelector('.work-overview-preview'), panes: ${splitPanes}.map(p => [p.dataset.localShellId, p.checkVisibility(), getComputedStyle(p).display, Math.round(p.getBoundingClientRect().height)]) })`))
  await click(...background)
  check('clicking the blank background with a preview open closes the overview and restores both panes', await until(`
    !${dialog} && ${splitPanes}.every(pane => pane.checkVisibility())
  `))

  await openLocalAgent(driver, undefined, service)
  if (!(await until(`!!${activeTab} && ${activeTab} !== ${JSON.stringify(codexTab)}`))) throw new Error('Second service tab did not open')
  const secondTab = await js(activeTab)
  await js(`(() => {
    const tab = document.querySelector('.terminal-tab.active')
    const dataTransfer = new DataTransfer()
    tab.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }))
    window.overviewTestDrag = { tab, dataTransfer }
  })()`)
  await sleep(250)
  const dropAtEdge = type => js(`(() => {
    const { dataTransfer } = window.overviewTestDrag
    const rect = document.querySelector('.terminal-area').getBoundingClientRect()
    const clientX = rect.right - 15
    const clientY = rect.top + rect.height / 2
    const target = document.elementFromPoint(clientX, clientY)
    target.dispatchEvent(new DragEvent(${JSON.stringify(type)}, { bubbles: true, cancelable: true, dataTransfer, clientX, clientY }))
  })()`)
  await dropAtEdge('dragover')
  if (!(await until(`!!${q('.drop-zone-right.active')}`, 3000))) throw new Error('The right edge did not become a drop target')
  await dropAtEdge('drop')
  await js(`(() => {
    const { tab, dataTransfer } = window.overviewTestDrag
    tab.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }))
  })()`)
  const activeScreenTab = `${q('.split-pane.active-pane .split-pane-tab-item.active')}?.dataset.tabId`
  check('the second terminal is focused in the work’s split-screen layout', await until(`${activeScreenTab} === ${JSON.stringify(secondTab)}`))
  await overview()
  await until(`!!${row('claude-2')}`)
  await js(`${row('claude-2')}.click()`)
  await until(`${activeTab} === ${JSON.stringify(claudeTab)}`)
  await overview()
  await until(`!!${row('codex-1')}`)
  await js(`${row('codex-1')}.click()`)
  check('jumping back restores the screens and focuses the chosen agent’s tab', await until(`
    !${dialog} && document.querySelectorAll('.split-pane[data-screen]').length === 2 &&
    ${activeScreenTab} === ${JSON.stringify(codexTab)} && ${pane('codex-1')}.contains(document.activeElement)
  `))

  // Settings > 키보드 단축키 changes it (2026-11-24 user request)
  await js(`document.querySelector('.title-bar-btn[title="설정"]').click()`)
  if (!(await until(`!!document.querySelector('.settings-tab-trigger')`))) throw new Error('settings did not open')
  await js(`[...document.querySelectorAll('.settings-tab-trigger')].find(t => t.textContent.includes('단축키')).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`)
  const change = q('[aria-label="로컬 작업 현황 열기 단축키 바꾸기"]')
  if (!(await until(`!!${change}`))) throw new Error('the work overview shortcut is not in settings')
  check('settings list the work overview shortcut as Ctrl+Alt+Space with where it works', await js(`
    ${change}.textContent.replace(/\\s/g, '') === 'Ctrl+Alt+Space' &&
    ${change}.closest('.shortcut-item').textContent.includes('다른 프로그램과 터미널에서도')
  `), await js(`${change}?.closest('.shortcut-item').textContent`))
  await js(`${change}.click()`)
  await chord('o', 'KeyO', 79, 2)
  check('one modifier is refused with the reason', await until(`${q('.shortcut-problem')}?.textContent.includes('두 개 이상')`))
  await chord('O', 'KeyO', 79, 10)
  check('Ctrl+Shift+O is saved for the work overview', await until(`
    !document.querySelector('.shortcut-change-btn.is-recording') && ${change}.textContent.replace(/\\s/g, '') === 'Ctrl+Shift+O'
  `))
  await esc()
  if (!(await until(`!document.querySelector('.settings-tab-trigger')`))) throw new Error('settings did not close')
  await js(`${pane('codex-1')}.querySelector('.xterm-helper-textarea')?.focus()`)
  await overview()
  await sleep(300)
  check('the old shortcut no longer opens the overview', await js(`!${dialog}`))
  await chord('O', 'KeyO', 79, 10)
  check('the new shortcut opens it from the terminal', await until(`!!${row('codex-1')}`))
  await esc()
  await until(`!${dialog}`)

  const external = () => fs.writeFileSync(path.join(profile, 'test-external-work-overview'), '')
  external()
  const overlay = await connect(target => target.url.endsWith('/work-overview.html'))
  try {
    check('the external shortcut opens a separate overview without resizing the main window', await overlay.until(`
      ${row('codex-1')}?.dataset.status === 'blocked' && !!${row('claude-2')}
    `) && await js(`!${dialog} && ${originalBounds} && window.overviewResizeCount === 0`))
    await overlay.shot('local-work-overview-external')
    await overlay.js(`${row('codex-1')}.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`)
    check('the separate overview shows the selected terminal output', await overlay.until(`
      ${q('.work-overview-preview .work-overview-output')}?.textContent.trim() &&
      !['불러오는 중…', '표시할 터미널 출력이 없습니다.'].includes(${q('.work-overview-preview .work-overview-output')}.textContent)
    `))
    await overlay.js(`${q('[aria-label="로컬 작업 현황 닫기"]')}.click()`)
    await overlay.until(`!${dialog}`)
    external()
    await overlay.until(`!!${row('claude-2')}`)
    await overlay.js(`${row('claude-2')}.click()`)
    check('selecting an agent closes the overlay and focuses its terminal in place', await overlay.until(`!${dialog}`) && await until(`
      ${activeTab} === ${JSON.stringify(claudeTab)} && ${pane('claude-2')}?.contains(document.activeElement) && ${originalBounds}
    `))
    const problems = await pageProblems(overlay)
    check('the separate overview has no renderer or CSP errors', problems.length === 0, problems)
  } finally { overlay.close() }
  finish()
})().catch(error => { console.error(error); process.exit(1) })
