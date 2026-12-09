// The sidebar's local work tree: registered work folders → their Git worktrees → the local terminals
// open in each, then the other local terminals. Folding is remembered. Past agent sessions are not
// listed in the tree (the agent history panel shows them). Run by e2e/run.js (fresh profile, no
// server needed). Makes a small Git repository with one extra worktree in the profile.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { sleep, createChecks, connect, unlock } = require('../support/driver')
const { check, finish } = createChecks()

;(async () => {
  const driver = await connect()
  const { send, js, until, shot } = driver
  const q = (selector) => `document.querySelector(${JSON.stringify(selector)})`
  const profile = process.env.E2E_PROFILE
  const registerProjects = (...folders) => js(`
    localStorage.setItem('ezshell.localProjects', ${JSON.stringify(JSON.stringify(folders))})
    window.dispatchEvent(new Event('ezshell:local-projects-changed'))
  `)

  // A repository with a commit and a second worktree on branch "feature"
  const repo = path.join(profile, 'work app')
  const feature = path.join(profile, 'work app-feature')
  fs.mkdirSync(repo, { recursive: true })
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe', windowsHide: true })
  git(repo, 'init', '-b', 'main')
  fs.writeFileSync(path.join(repo, 'README.md'), 'demo\n')
  git(repo, 'add', '.')
  git(repo, '-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', 'commit', '-m', 'init')
  git(repo, 'remote', 'add', 'origin', path.join(profile, 'origin'))
  git(repo, 'update-ref', 'refs/remotes/origin/dev', 'HEAD')

  await unlock(driver)
  const rightRail = q('.workspace-rail')
  const workspaceClose = q('.workspace-header .workspace-close')
  for (const section of ['history', 'files', 'changes', 'git', 'run']) {
    const shortcut = q(`#workspace-rail-${section}`)
    const tab = q(`#workspace-tab-${section}`)
    await driver.click(...await driver.center(shortcut))
    check(`the ${section} shortcut replaces the right rail with its own docked tab`, await until(`
      !${rightRail} && ${tab}?.getAttribute('aria-selected') === 'true' && !!${q('#workspace-content')}
    `))
    await driver.click(...await driver.center(workspaceClose))
    check(`closing ${section} restores its shortcut and focus`, await until(`
      ${rightRail}?.getBoundingClientRect().width === 46 && document.activeElement === ${shortcut}
    `))
  }
  await js(`${q('.workspace-indicator')}.click()`)
  const filesTab = q('#workspace-tab-files')
  const changesTab = q('#workspace-tab-changes')
  await until(`!!${filesTab}`)
  await js(`${filesTab}.click(); ${filesTab}.focus()`)
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
  check('the visible workspace section labels support arrow-key selection', await until(`
    document.activeElement === ${changesTab} && ${changesTab}.getAttribute('aria-selected') === 'true' &&
    ${changesTab}.querySelector('.workspace-section-label').textContent === '변경' &&
    ${filesTab}.tabIndex === -1 && ${changesTab}.tabIndex === 0
  `))
  const setViewport = width => send('Emulation.setDeviceMetricsOverride', { width, height: 720, deviceScaleFactor: 1, mobile: false })
  const terminalWidth = `${q('.main-area')}.getBoundingClientRect().width`
  await setViewport(1000)
  check('a 1000px window reserves at least 420px for the main area with both panels open', await until(`
    innerWidth === 1000 && ${terminalWidth} >= 419 && !${q('.sidebar.rail')} &&
    ${q('.workspace-resize')}.getAttribute('aria-valuemax') === '300'
  `))
  await setViewport(800)
  check('the sidebar folds into a rail at 800px and leaves the terminal usable', await until(`
    innerWidth === 800 && ${terminalWidth} >= 419 && !!${q('.sidebar.rail')}
  `))
  await driver.click(...await driver.center(q('[data-peek-target="sessions"]')))
  check('a user can still dock the left list without closing the workspace at 800px', await until(`
    ${q('.sidebar:not(.rail)[data-sidebar-section="sessions"]')} && ${changesTab}?.getAttribute('aria-selected') === 'true'
  `))
  // Return to the default sidebar mode before checking its automatic expansion.
  await js(`${q('.sidebar-toggle')}.click()`)
  await js(`${workspaceClose}.click()`)
  await js(`${q('[data-peek-target="sessions"]')}.focus()`)
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'B', code: 'KeyB', modifiers: 10, windowsVirtualKeyCode: 66 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'B', code: 'KeyB', modifiers: 10, windowsVirtualKeyCode: 66 })
  await until(`!${q('.sidebar.rail')}`)
  await js(`${q('.workspace-indicator')}.click()`)
  await setViewport(1120)
  check('the sidebar expands again when there is room for both panels', await until(`
    innerWidth === 1120 && ${terminalWidth} >= 419 && !${q('.sidebar.rail')} && !!${q('.workspace-panel')}
  `))
  await send('Emulation.clearDeviceMetricsOverride')
  await js(`${q('.workspace-panel .workspace-close')}.click()`)
  check('without folders or local terminals only the local work actions are shown', await js(`
    !!${q('.local-terms-btn[aria-label="새 로컬 터미널"]')} &&
    !!${q('.local-terms-btn[aria-label="작업 폴더 추가"]')} &&
    !${q('.local-terms-scroll')} && !${q('.local-terms-divider')}
  `))

  // Registered the way the 로컬 작업 dialog does it
  await registerProjects(repo)
  const branchBadge = q('.local-project-heading .local-branch-switch')
  const branchDialog = q('.nested-branch-dialog')
  const chooseBranch = async name => {
    const choice = `${branchDialog}?.querySelector(${JSON.stringify(`[data-branch="${name}"]`)})`
    if (!await until(`!!${choice}`, 10000)) throw new Error(`Branch ${name} is missing from the dialog`)
    await js(`${choice}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
    if (!await until(`!${branchDialog}`, 10000)) throw new Error(await js(`${branchDialog}.textContent`))
  }
  if (!await until(`${branchBadge}?.textContent === 'main'`, 15000)) throw new Error('Project branch is missing')
  check('the project name is on the left, with the branch and fold button at the right edge', await js(`(() => {
    const head = ${q('.local-project-head')}
    const name = head.querySelector('.local-project-name').getBoundingClientRect()
    const branch = ${branchBadge}.getBoundingClientRect()
    const fold = head.querySelector('.local-project-fold').getBoundingClientRect()
    return name.right < branch.left && branch.right <= fold.left && fold.left - branch.right <= 12 &&
      head.getBoundingClientRect().right - fold.right <= 4 && !head.querySelector('.local-project-remove')
  })()`))
  await js(`${branchBadge}.click()`)
  check('a project branch opens its choices without folding the project', await until(`!!${branchDialog} && ${q('.local-project-row')}.getAttribute('aria-expanded') === 'true'`))
  await chooseBranch('dev')
  check('switching to a remote-only branch creates its tracking branch and updates the project label',
    await until(`${branchBadge}?.textContent === 'dev'`) && git(repo, 'rev-parse', '--abbrev-ref', '@{upstream}').toString().trim() === 'origin/dev')
  await js(`${q('.local-project-head')}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))`)
  await driver.pick('브랜치 변경…')
  await chooseBranch('main')
  check('the project menu can switch back to main', await until(`${branchBadge}?.textContent === 'main'`))

  const loneRow = q('.local-worktree.is-lone .local-worktree-row')
  await js(`${loneRow}.querySelector('.local-worktree-open').click()`)
  check('a single worktree shows its terminal without an inline close button', await until(`
    !!${q('.local-worktree.is-lone[data-local-session-id]')} && !${loneRow}.querySelector('.local-terms-close')
  `, 20000))
  await driver.click(...await driver.center(loneRow), 'right')
  await until(`[...document.querySelectorAll('.terminal-menu-item')].some(item =>
    item.textContent.trim() === '탭과 세션 모두 닫기') &&
    !${q('.terminal-menu')}?.textContent.includes('기동 명령 찾는 중…')`)
  await driver.pick('탭과 세션 모두 닫기')
  const question = q('.confirm-dialog')
  const cancel = q('.confirm-dialog .btn-secondary')
  const confirm = q('.confirm-dialog .btn-danger')
  const closeQuestion = await until(`
    ${question}?.textContent.includes('로컬 터미널 탭 닫기') && document.activeElement === ${confirm}
  `)
  if (!closeQuestion) throw new Error(await js(`JSON.stringify({
    dialog: ${question}?.textContent, menu: ${q('.terminal-menu')}?.textContent,
    focus: document.activeElement?.className
  })`))
  check('closing from the terminal row menu asks before ending sessions', closeQuestion)
  await driver.enter()
  check('confirming closes the terminal and keeps the project registered', await until(`
    !${q('.terminal-tab')} && !!${loneRow} && ${branchBadge}?.textContent === 'main'
  `))

  git(repo, 'worktree', 'add', '-b', 'feature', feature)
  await registerProjects(repo)
  const worktreeRow = (dir) => `[...document.querySelectorAll('.local-worktree')].find(el => el.dataset.worktreePath.toLowerCase() === ${JSON.stringify(dir.toLowerCase())})`
  check('the registered folder shows up with its two worktrees', await until(`${q('.local-project-name')}?.textContent === 'work app' && document.querySelectorAll('.local-worktree').length === 2`, 15000),
    await js(`${q('.local-terms')}?.textContent`))
  check('the main checkout is tagged and each shows its branch', await js(`${worktreeRow(repo)}.textContent.includes('기본') && ${worktreeRow(repo)}.textContent.includes('main') && ${worktreeRow(feature)}.textContent.includes('feature') && !${worktreeRow(feature)}.textContent.includes('기본')`))
  const featureBadge = `${worktreeRow(feature)}.querySelector('.local-branch-switch')`
  await js(`${featureBadge}.click()`)
  await chooseBranch('dev')
  check('switching the linked worktree updates only its own branch',
    await until(`${featureBadge}?.textContent === 'dev'`) && git(repo, 'branch', '--show-current').toString().trim() === 'main')
  await js(`${featureBadge}.click()`)
  await chooseBranch('feature')
  check('the linked worktree branch updates again without opening a terminal', await until(`${featureBadge}?.textContent === 'feature' && !document.querySelector('.terminal-tab')`))
  check('no worktree has an open terminal yet', await js(`!document.querySelector('.local-worktree-dot.is-on')`))

  check('no past agent sessions are listed in the tree', await js(`!document.querySelector('.local-history, .local-history-row')`))

  // A single tab shares the worktree's own row.
  await js(`${worktreeRow(feature)}.querySelector('.local-worktree-open').click()`)
  check('clicking a worktree opens a local terminal tab', await until(`document.querySelectorAll('.terminal-tab').length === 1`, 20000))
  check('the worktree row shows the tab status and close button without a repeated row', await until(`
    ${worktreeRow(feature)}.dataset.localSessionId === document.querySelector('.terminal-tab.active')?.dataset.tabId &&
    ${worktreeRow(feature)}.classList.contains('is-current') &&
    !!${worktreeRow(feature)}.querySelector('.local-worktree-dot.is-on') &&
    !!${worktreeRow(feature)}.querySelector('.local-worktree-row > .local-terms-close') &&
    !${worktreeRow(feature)}.querySelector('.local-terms-item, .local-worktree-fold')
  `, 10000))
  check('the tab is named after the project and branch', await js(`document.querySelector('.terminal-tab.active')?.textContent.includes('work app · feature')`), await js(`document.querySelector('.terminal-tab.active')?.textContent`))
  await js(`${worktreeRow(feature)}.querySelector('.local-worktree-open').click()`)
  await sleep(800)
  check('clicking it again goes to that tab instead of opening another', (await js(`document.querySelectorAll('.terminal-tab').length`)) === 1)

  // A plain local terminal (home folder) is listed apart
  await js(`${q('.local-terms-btn[aria-label="새 로컬 터미널"]')}.click()`)
  check('a terminal outside the worktrees goes under "다른 로컬 터미널"', await until(`document.querySelectorAll('.terminal-tab').length === 2 && ${q('.local-terms-group')}?.textContent === '다른 로컬 터미널' && document.querySelectorAll('.local-terms-scroll > .local-terms-list > .local-terms-item').length === 1`, 20000))
  await shot('local-workspace-1')

  const featureSession = `${worktreeRow(feature)}?.dataset.localSessionId`
  const featureId = JSON.stringify(await js(featureSession))
  const otherSession = `${q('.local-terms-scroll > .local-terms-list > .local-terms-item')}?.dataset.localSessionId`
  const otherId = JSON.stringify(await js(otherSession))
  const closeFeature = `${worktreeRow(feature)}.querySelector('.local-worktree-row > .local-terms-close')`
  await js(`${closeFeature}.click()`)
  // Asked right after choosing to close the tab: Enter goes ahead, Escape or 취소 keeps it
  check('the worktree tab close warns that every session in the tab will end, with 모두 종료 focused for Enter', await until(`
    ${q('.confirm-dialog-message')}?.textContent.includes('이 탭에 열려 있는 세션이 모두 종료됩니다.') &&
    ${confirm}?.textContent === '모두 종료' && document.activeElement === ${confirm} && ${featureSession} === ${featureId}
  `))
  await driver.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await driver.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  check('Escape keeps the worktree tab open', await until(`!${question} && ${featureSession} === ${featureId}`))
  await js(`${closeFeature}.click()`)
  await until(`!!${confirm} && document.activeElement === ${confirm}`)
  await driver.enter()
  check('Enter closes the worktree tab and leaves the other tab open', await until(`
    !${featureSession} && !${closeFeature} && ${otherSession} === ${otherId}
  `))
  await js(`${worktreeRow(feature)}.querySelector('.local-worktree-open').click()`)
  check('the worktree can be opened again', await until(`${featureSession} && ${featureSession} !== ${featureId}`))

  // 2026-11-30: a running shell has no dot on its row; one that ended is marked 종료됨
  check('a running worktree terminal shows no running dot and no ended mark', await until(`
    !!${worktreeRow(feature)}?.querySelector('.local-worktree-open') && !${worktreeRow(feature)}.querySelector('.local-terms-dot, .local-terms-ended')
  `))
  await until(`document.activeElement?.classList.contains('xterm-helper-textarea')`, 10000)
  await sleep(800)
  await driver.type('exit')
  await driver.enter()
  check('a worktree terminal whose shell ended is marked 종료됨', await until(`${worktreeRow(feature)}?.querySelector('.local-terms-ended')?.textContent === '종료됨'`, 15000))

  // No half-height cap: the pane may grow until the session list keeps about three rows
  check('the pane is not capped at half of the list area', await js(`getComputedStyle(${q('.local-terms')}).maxHeight !== '50%'`), await js(`getComputedStyle(${q('.local-terms')}).maxHeight`))

  const toggleSidebar = () => js(`${q('.sidebar-toggle')}.click()`)
  const sessionTarget = q('[data-peek-target="sessions"]')
  const localTarget = q('[data-peek-target="local"]')
  const foldedSidebar = q('.sidebar.rail:not(.peek-open)')
  const mainLeft = `${q('#main-content')}.getBoundingClientRect().left`
  await driver.move(430, 235)
  await js(`${q('.local-terms-toggle')}.click()`)
  const storedPane = await js(`localStorage.getItem('sidebarLocalPane')`)
  await toggleSidebar()
  check('the folded rail groups sessions and local work around its center', await until(`(() => {
    const rail = ${foldedSidebar}?.getBoundingClientRect()
    const sessions = ${sessionTarget}.getBoundingClientRect()
    const local = ${localTarget}.getBoundingClientRect()
    return Boolean(rail) && sessions.bottom < local.top &&
      Math.abs((sessions.top + local.bottom) / 2 - (rail.top + rail.bottom) / 2) < 1
  })()`))
  await until(`${q('.sidebar-panel')}.offsetWidth === ${foldedSidebar}.offsetWidth && !${q('.sidebar-content')}.getAnimations().some(a => a.playState === 'running')`)
  await shot('sidebars-folded')
  const foldedLeft = await js(mainLeft)
  await driver.move(...await driver.center(localTarget))
  check('the local shortcut previews the full local tree even if the docked tree was collapsed', await until(`
    ${q('.sidebar.peek-open[data-peek-section="local"]')} && ${q('.local-terms.is-full .local-worktree')} &&
    ${q('.local-terms')}.offsetHeight === ${q('.sidebar-lists')}.offsetHeight &&
    getComputedStyle(${q('.sidebar-lists > .session-list-empty')}).display === 'none' &&
    ${mainLeft} === ${foldedLeft}
  `))
  await until(`${q('.sidebar-panel')}.offsetWidth >= 270`)
  await driver.move(170, 245)
  await sleep(380)
  check('the local preview stays open when the pointer enters its panel', await js(`Boolean(${q('.sidebar.peek-open[data-peek-section="local"]')})`))
  await driver.move(430, 235)
  check('leaving the local preview folds it', await until(`Boolean(${foldedSidebar})`))

  await driver.move(...await driver.center(sessionTarget))
  check('the session shortcut previews the session list beside the clickable rail', await until(`
    ${q('.sidebar.peek-open[data-peek-section="sessions"]')} &&
    ${q('.sidebar-lists > .session-list-empty')}.offsetHeight === ${q('.sidebar-lists')}.offsetHeight &&
    getComputedStyle(${q('.local-terms')}).display === 'none' && ${mainLeft} === ${foldedLeft} &&
    !${q('.rail-summary')}.inert && ${q('.sidebar-panel')}.getBoundingClientRect().left === ${foldedLeft}
  `))
  const switchButton = q('.sidebar-peek-switch')
  await until(`${q('.sidebar-panel')}.offsetWidth >= 270`)
  await driver.click(...await driver.center(switchButton))
  check('the bottom switch opens local work directly from the session preview', await until(`
    ${q('.sidebar.rail.peek-open[data-peek-section="local"]')} && ${q('.local-terms.is-full .local-worktree')} &&
    ${switchButton}.textContent.trim() === '세션 목록으로 전환' && ${mainLeft} === ${foldedLeft}
  `))
  await driver.enter()
  check('the same switch returns to sessions and retains keyboard focus', await until(`
    ${q('.sidebar.rail.peek-open[data-peek-section="sessions"]')} &&
    ${switchButton}.textContent.trim() === '로컬 작업으로 전환' && document.activeElement === ${switchButton}
  `))
  await driver.move(430, 235)
  await until(`Boolean(${foldedSidebar})`)
  await driver.move(...await driver.center(sessionTarget))
  await until(`!!${q('.sidebar.peek-open[data-peek-section="sessions"]')}`)
  await driver.click(...await driver.center(sessionTarget))
  check('clicking the hovered session shortcut docks that list and removes its rail', await until(`
    ${q('.sidebar:not(.rail)[data-sidebar-section="sessions"]')} && ${mainLeft} > ${foldedLeft} &&
    ${q('.rail-summary')}.inert && !!${rightRail}
  `))
  await toggleSidebar()
  await until(`Boolean(${foldedSidebar})`)
  await js(`${localTarget}.focus()`)
  await driver.enter()
  check('activating the local shortcut from the keyboard docks local work and focuses its close button', await until(`
    ${q('.sidebar:not(.rail)[data-sidebar-section="local"]')} && document.activeElement === ${q('.sidebar-toggle')}
  `))
  await driver.click(...await driver.center(q('#workspace-rail-files')))
  check('opening the files panel leaves the local work sidebar docked', await until(`
    !${rightRail} && ${filesTab}?.getAttribute('aria-selected') === 'true' && !!${q('.sidebar:not(.rail)[data-sidebar-section="local"]')}
  `))
  await shot('sidebars-open')
  await toggleSidebar()
  check('closing local work restores its shortcut and leaves the files panel open', await until(`
    ${foldedSidebar} && document.activeElement === ${localTarget} && ${filesTab}?.getAttribute('aria-selected') === 'true'
  `))
  await driver.click(...await driver.center(workspaceClose))
  await driver.move(...await driver.center(localTarget))
  await until(`!!${q('.sidebar.peek-open[data-peek-section="local"]')} && ${q('.sidebar-panel')}.offsetWidth >= 270`)
  await toggleSidebar()
  check('pinning restores both lists and the saved local collapse preference', await until(`
    !${q('.sidebar.rail')} && !${switchButton} && ${q('.local-terms.is-collapsed')} && !${q('.local-terms.is-full')} &&
    ${q('.sidebar-lists > .session-list-empty')}.offsetHeight > 0 &&
    localStorage.getItem('sidebarLocalPane') === ${JSON.stringify(storedPane)}
  `))
  await js(`${q('.local-terms-toggle')}.click()`)

  // Folding a project is remembered across a reload
  await js(`${q('.local-project-row')}.click()`)
  check('folding the project hides its worktrees', await until(`${q('.local-project-row')}.getAttribute('aria-expanded') === 'false' && !document.querySelector('.local-worktree')`))
  await send('Page.reload')
  await sleep(1500)
  await unlock(driver)
  check('the folded project stays folded after a reload', await until(`${q('.local-project-row')}?.getAttribute('aria-expanded') === 'false'`, 15000))
  await js(`${q('.local-project-row')}.click()`)
  check('and opens again', await until(`document.querySelectorAll('.local-worktree').length === 2`))

  const otherProject = path.join(profile, 'work api')
  fs.mkdirSync(otherProject)
  const projectCard = folder => `[...document.querySelectorAll('.local-project')].find(card => card.dataset.projectFolder === ${JSON.stringify(folder)})`
  const mainCard = projectCard(repo)
  const secondCard = projectCard(otherProject)
  await registerProjects(repo, otherProject)
  if (!await until(`!!${secondCard}?.querySelector('.local-worktree-open')`, 15000)) throw new Error('Second project did not load')
  const boundaries = await js(`(() => {
    const cards = [${mainCard}, ${secondCard}]
    const borders = cards.map(card => getComputedStyle(card))
    return { colors: cards.map(card => getComputedStyle(card.querySelector('.local-project-icon')).color),
      widths: borders.map(style => style.borderInlineStartWidth), separator: borders[1].borderBlockStartWidth,
      guide: getComputedStyle(cards[0].querySelector('.local-worktrees')).borderInlineStartWidth }
  })()`)
  check('project rows have one divider and an indented tree, with their own icon colors',
    boundaries.separator === '1px' && boundaries.guide === '1px' && boundaries.widths.every(width => width === '0px') &&
    boundaries.colors[0] !== boundaries.colors[1], JSON.stringify(boundaries))
  await shot('local-workspace-projects')
  await js(`${secondCard}.querySelector('.local-project-row').click()`)
  check('folding one project keeps its header and leaves the neighbor open', await until(`
    ${secondCard}.querySelector('.local-project-row').getAttribute('aria-expanded') === 'false' &&
    !${secondCard}.querySelector('.local-worktrees') && ${mainCard}.querySelectorAll('.local-worktree').length === 2
  `))
  await registerProjects(otherProject, repo)
  check('automatic project colors follow sidebar order after reordering', await until(`
    ${q('.local-project')} === ${secondCard} &&
    getComputedStyle(${secondCard}.querySelector('.local-project-icon')).color === ${JSON.stringify(boundaries.colors[0])} &&
    getComputedStyle(${mainCard}.querySelector('.local-project-icon')).color === ${JSON.stringify(boundaries.colors[1])}
  `))

  const colorDialog = q('.project-color-dialog')
  const rose = `${colorDialog}?.querySelector('.project-color-swatch[aria-label="장미"]')`
  const hue = card => `Number(${card}.style.getPropertyValue('--local-project-hue'))`
  await js(`${mainCard}.querySelector('.local-project-head').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))`)
  await driver.pick('색상…')
  await until(`!!${rose}`)
  await js(`${rose}.click()`)
  check('the selected rose color goes on the work app project', await until(`${hue(mainCard)} === 350`))
  await js(`${colorDialog}.querySelector('.modal-actions button').click()`)
  await until(`!${colorDialog}`)
  await registerProjects(repo, otherProject)
  check('a project color picked by the user follows its folder after reordering', await until(`
    ${q('.local-project')} === ${mainCard} && ${hue(mainCard)} === 350 &&
    getComputedStyle(${secondCard}.querySelector('.local-project-icon')).color === ${JSON.stringify(boundaries.colors[0])}
  `))

  // Taking the project off the list: a second registered folder of the same repository goes with it
  await registerProjects(repo, feature)
  await sleep(1500)
  check('a worktree registered as well adds no second project', await js(`document.querySelectorAll('.local-project').length === 1`))
  const tabsBefore = await js(`document.querySelectorAll('.terminal-tab').length`)
  const registrationBefore = await js(`localStorage.getItem('ezshell.localProjects')`)
  const removeProject = async () => {
    await js(`${mainCard}.querySelector('.local-project-head').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))`)
    await driver.pick('목록에서 빼기')
  }
  await removeProject()
  check('removing a local work asks first and names the project', await until(`
    ${question}?.textContent.includes('로컬 작업 목록에서 빼기') &&
    ${q('.confirm-dialog-message')}?.textContent.includes('work app') &&
    document.activeElement === ${cancel} &&
    localStorage.getItem('ezshell.localProjects') === ${JSON.stringify(registrationBefore)}
  `))
  await js(`${cancel}.click()`)
  check('cancel leaves the registration and both worktrees in place', await until(`
    !${question} && document.querySelectorAll('.local-worktree').length === 2 &&
    localStorage.getItem('ezshell.localProjects') === ${JSON.stringify(registrationBefore)}
  `))
  await removeProject()
  await until(`!!${confirm}`)
  await js(`${confirm}.click()`)
  check('confirming takes the project and its worktrees off the tree', await until(`!document.querySelector('.local-project') && !document.querySelector('.local-worktree')`))
  check('both registered folders are gone from the list', await js(`localStorage.getItem('ezshell.localProjects') === '[]'`), await js(`localStorage.getItem('ezshell.localProjects')`))
  check('the project files are still on disk', fs.existsSync(path.join(repo, 'README.md')) && fs.existsSync(path.join(feature, 'README.md')))
  check('the open local terminals stay', await js(`document.querySelectorAll('.terminal-tab').length === ${tabsBefore}`), `${tabsBefore} → ${await js(`document.querySelectorAll('.terminal-tab').length`)}`)

  // Both project headings offer a new terminal, including a plain folder with no nested repositories.
  await registerProjects(feature, otherProject)
  const featureCard = projectCard(feature)
  if (!await until(`!!${featureCard}?.querySelector('.local-worktree-tag') && !!${secondCard}?.querySelector('.local-project-row')`, 15000)) {
    throw new Error('The linked checkout and plain folder did not load')
  }
  const plainRow = `${secondCard}.querySelector('.local-project-row')`
  if (await js(`${plainRow}.getAttribute('aria-expanded') === 'true'`)) await js(`${plainRow}.click()`)
  const firstAction = q('.terminal-menu [role="menuitem"]')
  const launchFromProject = async folder => {
    const count = `window.electronAPI.localShellList().then(shells => shells.filter(shell => shell.cwd?.toLowerCase() === ${JSON.stringify(folder.toLowerCase())}).length)`
    const before = await js(count)
    await js(`${projectCard(folder)}.querySelector('.local-project-head').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))`)
    if (!await until(`${firstAction}?.textContent.trim() === '터미널 실행'`, 5000)) {
      const menu = await js(`${q('.terminal-menu')}?.textContent`)
      throw new Error(`Missing first action for ${folder}: ${menu}`)
    }
    await driver.pick('터미널 실행')
    return until(`${count}.then(count => count === ${before + 1})`, 10000)
  }
  check('a collapsed plain project offers a new terminal in its folder', await launchFromProject(otherProject))
  check('a Git project opens a new terminal in its registered linked checkout, even with a terminal already there', await launchFromProject(feature))

  finish()
})().catch((error) => { console.error(error); process.exit(1) })
