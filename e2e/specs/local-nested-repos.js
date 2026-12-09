const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { connect, createChecks, unlock, sleep } = require('../support/driver')

const { check, finish } = createChecks()
const profile = process.env.E2E_PROFILE
const project = path.join(profile, 'shop-msa')
const catalog = path.join(project, 'services', 'catalog')
const parent = path.join(profile, 'git-parent')
const source = path.join(profile, 'source')
const git = (cwd, ...args) => execFileSync('git', args, { cwd, windowsHide: true, stdio: 'pipe', encoding: 'utf8' }).trim()

// An HTTPS server on this PC that answers every Git request with 401 (a self-signed certificate made with
// openssl, Git for Windows ships one); null without openssl
async function loginServer() {
  const openssl = ['openssl', 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe', 'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe']
    .find(command => { try { execFileSync(command, ['version'], { stdio: 'ignore', windowsHide: true }); return true } catch { return false } })
  if (!openssl) return null
  const key = path.join(profile, 'login.key')
  const cert = path.join(profile, 'login.crt')
  execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=127.0.0.1'],
    { stdio: 'ignore', windowsHide: true })
  let count = 0
  const server = require('node:https').createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (request, response) => {
    count++
    response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="fixture"', 'Content-Type': 'text/plain' })
    response.end('login needed')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { port: server.address().port, requests: () => count, close: () => server.close() }
}

function commit(cwd, filename) {
  fs.writeFileSync(path.join(cwd, filename), filename)
  git(cwd, 'add', '--', filename)
  git(cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', filename)
}

function fixture() {
  fs.mkdirSync(path.dirname(catalog), { recursive: true })
  const remote = path.join(profile, 'remote.git')
  git(profile, 'init', '--bare', '-b', 'main', remote)
  git(profile, 'clone', remote, source)
  commit(source, 'initial')
  git(source, 'switch', '-c', 'feature/catalog')
  git(source, 'push', '-u', 'origin', 'feature/catalog')
  git(source, 'push', 'origin', 'main')
  git(source, 'push', 'origin', 'main:refs/heads/topic/next')
  git(path.dirname(catalog), 'clone', '-b', 'feature/catalog', remote, catalog)
  git(catalog, 'branch', 'main')
  git(project, 'clone', remote, 'orders')
  git(project, 'clone', remote, 'payments')
  fs.writeFileSync(path.join(project, 'orders', 'draft'), 'local only')
  commit(source, 'incoming')
  git(source, 'push')
  git(catalog, 'fetch')
  fs.mkdirSync(parent)
  git(parent, 'init', '-b', 'main')
  commit(parent, 'parent-readme')
  git(parent, '-c', 'protocol.file.allow=always', 'submodule', 'add', remote, 'child')
  return git(source, 'rev-parse', 'HEAD')
}

;(async () => {
  const updated = fixture()
  const driver = await connect()
  const { js, until, shot, type, enter, send } = driver
  const card = `document.querySelector('.local-project[data-project-folder=' + CSS.escape(${JSON.stringify(project)}) + ']')`
  const section = `document.querySelector('.workspace-panel .nested-repositories[data-nested-root=' + CSS.escape(${JSON.stringify(project)}) + ']')`
  const row = name => `${section}?.querySelector('[data-nested-repo="${name}"]')`
  const result = name => `${row(name)}?.querySelector('.nested-repository-result')`
  const menuItem = label => `[...document.querySelectorAll('.terminal-menu [role="menuitem"]')].find(item => item.textContent.trim() === ${JSON.stringify(label)})`
  try {
    await unlock(driver)
    const saved = await js(`window.electronAPI.runPresetsSave(${JSON.stringify(project)}, ${JSON.stringify({
      kind: 'custom', name: '카탈로그 실행', relative: 'services/catalog', command: 'node --version'
    })})`)
    if (!saved?.preset) throw new Error(`Could not create the preset: ${JSON.stringify(saved)}`)
    await js(`localStorage.setItem('ezshell.localProjects', ${JSON.stringify(JSON.stringify([project, parent]))})
      window.dispatchEvent(new Event('ezshell:local-projects-changed'))`)
    const preset = `${card}?.querySelector('[data-run-preset="${saved.preset.id}"]')`
    const chip = kind => `${preset}?.querySelector('[data-kind="${kind}"]')`
    // 2026-11-30 user request: the nested repositories' branch read as the plain folder's own. A folder that is
    // not a Git repository shows a red Git mark with its count; each nested repository is its own card below
    const head = `${card}?.querySelector(':scope > .local-project-head')`
    check('a plain parent shows a not-a-repository mark with the count, then the repositories to pull', await until(
      `${head}?.querySelector('.local-project-git.is-not-repo')?.textContent === '하위 3개'
        && ${head}?.querySelector('.nested-repository-summary')?.textContent === '↓1개'
        && ${head}?.querySelector('.nested-repository-summary .nested-repository-behind')?.title === '받을 커밋이 있는 저장소 1개'
        && !${card}?.querySelector(':scope > .local-worktrees > .local-worktree > .local-worktree-row')`))
    const nestedCard = folder => `[...(${card}?.querySelectorAll('.local-project.is-nested-work') ?? [])].find(item => item.dataset.nestedFolder === ${JSON.stringify(folder)})`
    check('the nested repository list has a visible label above its cards', await until(
      // A fold header since 2026-12-01 (the section folds as a whole); it still names the list above its cards
      `${card}?.querySelector('.local-nested-works > .local-section-row .local-worktree-name')?.textContent === '하위 저장소 3개'`))
    check('each nested repository is a local work card with its Git mark and branch', await until(
      `${card}?.querySelectorAll('.local-project.is-nested-work').length === 3
        && ${nestedCard('services/catalog')}?.querySelector('.local-project-name')?.textContent === 'services/catalog'
        && ${nestedCard('services/catalog')}?.querySelector('.local-project-git:not(.is-not-repo)')?.textContent === 'feature/catalog'
        && ${nestedCard('orders')}?.querySelector('.local-project-git')?.textContent === 'main'`),
      await js(`[...(${card}?.querySelectorAll('.local-project.is-nested-work') ?? [])].map(item => item.textContent).join(' | ')`))
    // 2026-11-30 user report: every nested card showed its work's hue (all red); each takes a colour of its own
    check('nested repository cards take colours of their own', await js(`(() => {
      const colors = [...(${card}?.querySelectorAll('.local-project.is-nested-work .local-project-icon') ?? [])].map(icon => getComputedStyle(icon).color)
      return colors.length === 3 && new Set(colors).size === 3 && !colors.includes(getComputedStyle(${card}.querySelector('.local-project-icon')).color)
    })()`), await js(`[...(${card}?.querySelectorAll('.local-project.is-nested-work .local-project-icon') ?? [])].map(icon => getComputedStyle(icon).color).join(' ')`))
    const parentHead = `[...document.querySelectorAll('.local-project')].find(card => card.dataset.projectFolder === ${JSON.stringify(parent)})?.querySelector(':scope > .local-project-head')`
    check('a Git parent shows its Git mark and branch, then its nested repository count', await until(
      `${parentHead}?.querySelector('.local-project-git:not(.is-not-repo)')?.textContent === 'main'
        && ${parentHead}?.querySelector('.nested-repository-summary')?.textContent.startsWith('하위 1개')
        && [...document.querySelectorAll('.local-project')].some(card => card.dataset.projectFolder === ${JSON.stringify(parent)}
          && card.querySelector('.local-worktree-row') && card.querySelector('.local-project.is-nested-work'))`))
    check('the sidebar shows the project branches without a duplicate repository list', await js(`!document.querySelector('.sidebar .nested-repositories')`))
    // 2026-11-30 user report: "main" twice on a project line, and details cut to "ma…"
    const parentCard = `[...document.querySelectorAll('.local-project')].find(card => card.dataset.projectFolder === ${JSON.stringify(parent)})`
    check('a Git project and its nested repositories on the same branch show that branch once', await until(
      `${parentCard}?.querySelectorAll(':scope > .local-project-head .local-project-branch').length === 1
        && ${parentCard}?.querySelector(':scope > .local-project-head .local-project-branch')?.textContent === 'main'`))
    const cutDetails = `[...document.querySelectorAll('.local-project-extras')].flatMap(box => {
      const edge = box.getBoundingClientRect()
      return [...box.querySelectorAll('.local-project-branch, .nested-repository-summary > *, .local-project-note')].filter(item => {
        const rect = item.getBoundingClientRect()
        const onLine = rect.top < edge.bottom - 1
        return onLine && (rect.right > edge.right + 0.5 || rect.width < item.scrollWidth - 0.5)
      }).map(item => item.textContent)
    })`
    const sidebar = `document.querySelector('.sidebar')`
    // The sidebar is as wide as --sidebar-width (280px); narrower stands for a longer project name
    for (const narrow of [260, 200, 160]) {
      await js(`${sidebar}?.style.setProperty('--sidebar-width', '${narrow}px')`)
      await sleep(150)
      check(`at ${narrow}px no project detail is cut`, (await js(`JSON.stringify(${cutDetails})`)) === '[]', await js(`JSON.stringify(${cutDetails})`))
    }
    // The narrowing took effect: some detail went to the clipped line and the name was not squeezed for it
    check('at 160px a detail that does not fit is left out whole', await js(`(() => {
      const box = ${card}?.querySelector('.local-project-extras')
      const edge = box?.getBoundingClientRect()
      const items = box ? [...box.querySelectorAll('.nested-repository-summary > *')] : []
      return items.some(item => item.getBoundingClientRect().top >= edge.bottom - 1)
    })()`), await js(`${card}?.querySelector('.local-project-head')?.getBoundingClientRect().width`))
    await driver.shot('local-nested-repos-narrow-head')
    await js(`${sidebar}?.style.removeProperty('--sidebar-width')`)
    const hiddenSection = `${card}?.querySelector('.local-hidden-repositories')`
    const hiddenToggle = `${hiddenSection}?.querySelector('.local-section-toggle')`
    const changeVisibility = async label => {
      await js(`${nestedCard('orders')}?.querySelector('.local-project-head')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))`)
      if (!await until(`!!${menuItem(label)}`)) throw new Error(`Missing repository action: ${label}`)
      await js(`${menuItem(label)}.click()`)
    }
    await changeVisibility('숨기기')
    const hiddenAndCollapsed = `!${nestedCard('orders')} && ${hiddenSection}?.matches(':last-child')
      && ${hiddenToggle}?.textContent === '숨긴 저장소' && ${hiddenToggle}?.getAttribute('aria-expanded') === 'false'
      && ${card}?.querySelectorAll('.is-nested-work').length === 2`
    check('hiding a repository moves it to a collapsed section below the visible repositories', await until(hiddenAndCollapsed))
    await send('Page.reload')
    await sleep(1500)
    await unlock(driver)
    check('the hidden repository stays hidden after reloading', await until(hiddenAndCollapsed, 15000))
    await js(`${hiddenToggle}.click()`)
    check('expanding the section shows the hidden repository inside it', await until(
      `${hiddenToggle}?.getAttribute('aria-expanded') === 'true' && ${nestedCard('orders')}?.closest('.local-hidden-repositories') === ${hiddenSection}`))
    await shot('local-nested-repos-hidden')
    await changeVisibility('보이기')
    check('showing the repository returns it to the main list and removes the empty section', await until(
      `!!${nestedCard('orders')} && !${hiddenSection} && ${card}?.querySelectorAll('.is-nested-work').length === 3`))

    check('the preset name and actions have their own line above the folder and Git details', await until(
      `(() => {
        const line = ${preset}?.querySelector('.run-preset-main')
        const name = line?.querySelector('.run-preset-name')
        const details = ${preset}?.querySelector('.run-preset-details')
        const folder = details?.querySelector('.run-preset-folder')
        const branch = ${chip('branch')}
        const incoming = ${chip('behind')}
        return name?.textContent === '카탈로그 실행' && name.scrollWidth === name.clientWidth
          && !!line.querySelector('[data-action="start"]') && !!line.querySelector('[aria-label="카탈로그 실행 더 보기"]')
          && details?.contains(branch) && details.contains(incoming) && folder?.textContent === 'services/catalog/'
          && details.getBoundingClientRect().top >= line.getBoundingClientRect().bottom
          && branch.title === 'feature/catalog' && incoming.textContent === '↓1'
          && incoming.getBoundingClientRect().right <= ${preset}.getBoundingClientRect().right
      })()`))
    await js(`${card}.querySelector('.local-project-head').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))`)
    if (!await until(`!!${menuItem('터미널 실행')}`)) throw new Error('Missing project terminal action')
    await js(`${menuItem('터미널 실행')}.click()`)
    if (!await until(`!!document.querySelector('.workspace-indicator')`)) throw new Error('Missing workspace panel indicator')
    await js(`document.querySelector('.workspace-indicator').click()`)
    await js(`document.querySelector('#workspace-tab-changes').click()`)
    if (!await until(`!!${section}`)) throw new Error('Missing nested repositories in Workspace Changes')
    await js(`${section}.querySelector('.nested-repositories-toggle').click()`)
    const trustSwitch = `${section}?.querySelector('[role="switch"]')`
    const remoteCheck = `[...${section}.querySelectorAll('button')].find(button => button.textContent.trim() === '원격 확인')`
    check('new projects start with automatic remote checks off', await until(`${trustSwitch}?.checked === false && !!${remoteCheck}`))
    check('different filter hides clean matching repositories and includes dirty ones', await until(
      `!!${row('services/catalog')} && ${row('orders')}?.textContent.includes('수정 1') && !${row('payments')}`))
    await shot('local-nested-repos-before')
    const workspaceTab = id => js(`document.querySelector('#workspace-tab-${id}').click()`)
    const picker = 'document.querySelector(".workspace-git-picker button")'
    const pickRepository = async label => {
      await driver.click(...await driver.center(picker))
      const option = `[...document.querySelectorAll('[role="menuitemradio"]')].find(item => item.textContent.trim() === ${JSON.stringify(label)})`
      if (!await until(`!!${option}`)) throw new Error(`Missing workspace repository: ${label}`)
      await driver.click(...await driver.center(`(${option})`))
    }
    const workspacePath = 'document.querySelector(".workspace-git-picker")?.title'
    const workspaceFile = name => `[...document.querySelectorAll('.workspace-tree-row')].some(row => row.textContent.trim() === ${JSON.stringify(name)})`
    const ordersFolder = path.join(project, 'orders')
    const localTabCount = `document.querySelectorAll('.terminal-tab[data-tab-id^="local:"]').length`
    const originalTabCount = await js(localTabCount)
    await js(`${row('services/catalog')}.querySelector('.nested-repository-more').click()`)
    if (!await until(`!!${menuItem('작업 공간에서 보기')}`)) throw new Error('Missing workspace navigation action')
    await js(`${menuItem('작업 공간에서 보기')}.click()`)
    check('a nested repository opens in Changes without opening another terminal', await until(
      `${workspacePath} === ${JSON.stringify(catalog)} && document.querySelector('.workspace-branch')?.title === 'feature/catalog'
        && !!document.querySelector('.workspace-uncommitted') && ${localTabCount} === ${originalTabCount}`))
    await workspaceTab('files')
    check('Files uses the selected nested repository as its root', await until(
      `${workspacePath} === ${JSON.stringify(catalog)} && ${workspaceFile('initial')} && !${workspaceFile('orders')}`))
    await pickRepository('orders')
    check('Files switches directly to a sibling repository and replaces the tree', await until(
      `${workspacePath} === ${JSON.stringify(ordersFolder)} && ${workspaceFile('draft')} && !${workspaceFile('services')}`))
    await shot('local-nested-repos-files')
    await workspaceTab('changes')
    check('Changes follows the repository selected in Files', await until(
      `${workspacePath} === ${JSON.stringify(ordersFolder)} && !!document.querySelector('.workspace-uncommitted [data-path="draft"]')`))
    await workspaceTab('git')
    check('Git history follows the repository selected in Files', await until(
      `${workspacePath} === ${JSON.stringify(ordersFolder)} && document.querySelector('.workspace-commit-subject')?.textContent === 'initial'`))
    await pickRepository('services/catalog')
    await workspaceTab('files')
    check('switching back to the first repository removes the sibling file', await until(
      `${workspacePath} === ${JSON.stringify(catalog)} && ${workspaceFile('initial')} && !${workspaceFile('draft')}`))
    await pickRepository('작업 폴더 · shop-msa')
    check('the same picker restores the non-Git parent and its folder tree', await until(
      `${workspacePath} === ${JSON.stringify(project)} && ${workspaceFile('orders')} && ${workspaceFile('services')} && !${workspaceFile('initial')}`))
    await workspaceTab('changes')
    await js(`${row('services/catalog')}.querySelector('.nested-repository-more').click()`)
    if (!await until(`!!${menuItem('기동 설정…')}`)) throw new Error('Missing repository context menu')
    await js(`${menuItem('기동 설정…')}.click()`)
    check('configuration dialog opens at the nested repository', await until(
      `[...document.querySelectorAll('.run-preset-dialog input')].some(input => input.value.replace(/\\\\/g, '/') === 'services/catalog')`))
    await js(`[...document.querySelectorAll('.run-preset-dialog button')].find(button => button.textContent === '취소')?.click()`)
    await js(`${chip('behind')}.click()`)
    check('clicking the incoming chip fast-forwards only its repository', await until(
      `${row('services/catalog')}?.querySelector('[data-result="received"]')?.textContent === '받음 1' && !${chip('behind')}`))
    check('pull advanced HEAD to the remote commit and kept other worktrees intact',
      git(catalog, 'rev-parse', 'HEAD') === updated && fs.existsSync(path.join(project, 'orders', 'draft')))
    await shot('local-nested-repos-after')
    const receivedColor = await js(`getComputedStyle(${result('services/catalog')}).color`)
    const pullAll = `[...${section}.querySelectorAll('.nested-repository-pull')].find(button => button.textContent.trim() === '모두 최신으로')`
    await js(`${pullAll}.click()`)
    check('the result colors distinguish a successful pull, no incoming commits and a blocked pull', await until(`(() => {
      const current = ${result('payments')}
      const dirty = ${result('orders')}
      if (${pullAll}.disabled || current?.dataset.reason !== 'current' || dirty?.dataset.reason !== 'dirty') return false
      const colors = [${JSON.stringify(receivedColor)}, getComputedStyle(current).color, getComputedStyle(dirty).color]
      return new Set(colors).size === 3 && current.textContent.includes('받을 커밋이 없습니다.') && dirty.textContent.includes('수정한 파일이 있습니다.')
    })()`))
    await shot('local-nested-repos-pull-results')

    commit(source, 'manual-fetch')
    git(source, 'push')
    const manualHead = git(source, 'rev-parse', 'HEAD')
    await js(`${remoteCheck}.click()`)
    check('manual remote check updates an untrusted project without updating HEAD',
      await until(`${chip('behind')}?.textContent === '↓1'`) && git(catalog, 'rev-parse', 'HEAD') === updated)
    commit(source, 'automatic-fetch')
    git(source, 'push')
    const autoHead = git(source, 'rev-parse', 'HEAD')
    const automatic = `window.electronAPI.localNestedRepositoriesStatus(${JSON.stringify({
      project, roots: [project], fetch: true, excluded: [project, parent], trusted: true
    })})`
    const forged = await js(automatic)
    check('a renderer trust claim cannot trigger automatic fetch',
      forged.success && !forged.trusted && git(catalog, 'rev-parse', '@{upstream}') === manualHead)
    await js(`${trustSwitch}.click()`)
    const declined = await until(`${trustSwitch} && !${trustSwitch}.checked && !${trustSwitch}.disabled`)
    check('declining the native trust confirmation leaves automatic checks off',
      declined && fs.existsSync(path.join(profile, 'nested-trust-prompt.txt')))
    fs.writeFileSync(path.join(profile, 'accept-nested-trust'), '')
    await js(`${trustSwitch}.click()`)
    check('accepting the native trust confirmation enables the project switch', await until(`${trustSwitch}?.checked === true`))
    await js(`window.dispatchEvent(new Event('focus'))`)
    check('confirmed project refreshes the current upstream on focus',
      await until(`${chip('behind')}?.textContent === '↓2'`) && git(catalog, 'rev-parse', '@{upstream}') === autoHead)
    check('project badge counts repositories while the nested repository row counts commits', await until(
      `${card}?.querySelector('.nested-repository-summary .nested-repository-behind')?.textContent === '↓1개'
        && ${row('services/catalog')}?.querySelector('.nested-repository-behind')?.textContent === '↓2'`))
    await shot('local-nested-repos-trusted')

    git(path.join(project, 'payments'), 'config', '--local', 'remote.origin.uploadpack', 'git-upload-pack')
    await js(`window.dispatchEvent(new Event('focus'))`)
    check('refresh keeps unsafe settings visible and clears the finished pull status', await until(
      `${row('payments')}?.textContent.includes('저장소 설정 확인 필요')
        && !${row('services/catalog')}?.querySelector('[data-result="received"]')`))

    await js(`document.querySelector('#workspace-tab-run').click()`)
    const runProject = `document.querySelector('select[aria-label="실행 프로젝트"]')`
    const selectRunProject = async folder => {
      await js(`${runProject}.value = ${JSON.stringify(folder)}; ${runProject}.dispatchEvent(new Event('change', { bubbles: true }))`)
    }
    if (!await until(`!!${runProject}`)) throw new Error('Missing Workspace Run project selector')
    await selectRunProject(parent)
    check('Workspace Run lists only the selected project’s repositories even without presets', await until(
      `!!document.querySelector('.workspace-runs .nested-repositories[data-nested-root=' + CSS.escape(${JSON.stringify(parent)}) + ']')
        && !${section} && document.querySelector('.workspace-runs-total')?.textContent === '0개'`))
    await selectRunProject(project)
    if (!await until(`!!${row('services/catalog')} && document.querySelector('.workspace-runs')?.contains(${section})`)) {
      throw new Error('Missing catalog repository in Workspace Run')
    }
    await shot('local-nested-repos-run')
    await js(`${row('services/catalog')}.querySelector('.nested-repository-more').click()`)
    if (!await until(`!!${menuItem('최신으로 받기')}`)) throw new Error('Missing Workspace Run pull action')
    await js(`${menuItem('최신으로 받기')}.click()`)
    check('pulling from Workspace Run fast-forwards the selected repository', await until(
      `${row('services/catalog')}?.querySelector('[data-result="received"]')?.textContent === '받음 2'`)
      && git(catalog, 'rev-parse', 'HEAD') === autoHead)

    const branchDialog = 'document.querySelector(".nested-branch-dialog")'
    const branch = name => `${branchDialog}?.querySelector('[data-branch="${name}"]')`
    await js(`[...${section}.querySelectorAll('.nested-repository-filter button')].find(button =>
      button.textContent === '전체').click()`)
    await js(`${row('services/catalog')}.querySelector('.nested-repository-more').click()`)
    if (!await until(`!!${menuItem('브랜치 변경…')}`)) throw new Error('Missing branch switch item')
    await js(`${menuItem('브랜치 변경…')}.click()`)
    check('the branch dialog shows the current branch and a remote-only branch', await until(
      `${branch('feature/catalog')}?.textContent.includes('현재') && ${branch('topic/next')}?.textContent.includes('원격')`))
    await shot('local-nested-repos-branches')
    await js(`${branchDialog}.querySelector('input').focus()`)
    await type('main')
    await enter()
    check('switching branches from Workspace Run refreshes the repository and project summary', await until(
      `!${branchDialog} && ${row('services/catalog')}?.querySelector('.nested-repository-ref')?.textContent.trim() === 'main'
        && ${nestedCard('services/catalog')}?.querySelector('.local-project-git')?.textContent === 'main'`)
      && git(catalog, 'branch', '--show-current') === 'main')

    await js(`document.querySelector('#workspace-tab-changes').click()`)
    if (!await until(`!!${row('services/catalog')}`)) throw new Error('Repository controls did not return in Workspace Changes')
    await js(`${row('services/catalog')}.querySelector('.nested-repository-open').click()`)
    const hasShell = name => `(() => {
      const tab = [...document.querySelectorAll('.terminal-tab[data-tab-id^="local:"]')].find(tab =>
        tab.querySelector('[data-tab-label]')?.textContent === ${JSON.stringify(name)})
      return !!tab && [...${card}.querySelectorAll('.local-terms-item')].some(item =>
        item.dataset.localSessionId === tab.dataset.tabId && item.querySelector('.local-terms-name')?.textContent === ${JSON.stringify(name)})
    })()`
    check('a nested repository row names its terminal for the repository folder in the tab and sidebar', await until(hasShell('catalog · main')))
    check('the same project keeps repository management expanded after the new terminal’s Git view loads', await until(
      `!!document.querySelector('.workspace-panel .workspace-uncommitted') && !!${row('orders')}`))

    const catalogCard = nestedCard('services/catalog')
    const sidebarBranch = `${catalogCard}?.querySelector('button.local-branch-switch')`
    await js(`${sidebarBranch}.click()`)
    check('clicking the sidebar branch opens that nested repository without folding its open terminal', await until(
      `${branchDialog}?.querySelector('.nested-branch-folder')?.textContent === 'services/catalog'
        && ${branch('main')}?.textContent.includes('현재') && ${branch('topic/next')}?.textContent.includes('원격')
        && ${catalogCard}?.querySelector('.local-project-row')?.getAttribute('aria-expanded') === 'true'`))
    await shot('local-nested-repos-sidebar-branches')
    await js(`${branchDialog}.querySelector('input').focus()`)
    await type('topic/next')
    await enter()
    check('a sidebar checkout switches only the nested repository and refreshes both branch displays', await until(
      `!${branchDialog} && ${sidebarBranch}?.textContent === 'topic/next'
        && ${row('services/catalog')}?.querySelector('.nested-repository-ref')?.textContent.trim() === 'topic/next'`)
      && git(catalog, 'branch', '--show-current') === 'topic/next'
      && git(catalog, 'rev-parse', '--abbrev-ref', '@{upstream}') === 'origin/topic/next'
      && git(parent, 'branch', '--show-current') === 'main'
      && git(path.join(project, 'orders'), 'branch', '--show-current') === 'main')

    await js(`${catalogCard}.querySelector('.local-project-head').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))`)
    if (!await until(`!!${menuItem('브랜치 변경…')}`)) throw new Error('Missing nested sidebar branch switch item')
    await js(`${menuItem('브랜치 변경…')}.click()`)
    check('the nested sidebar context menu opens the same branch picker', await until(
      `${branchDialog}?.querySelector('.nested-branch-folder')?.textContent === 'services/catalog'
        && ${branch('topic/next')}?.textContent.includes('현재')`))
    await js(`${branchDialog}.querySelector('input').focus()`)
    await type('main')
    await enter()
    check('switching back from the context menu restores the card to main', await until(`!${branchDialog} && ${sidebarBranch}?.textContent === 'main'`)
      && git(catalog, 'branch', '--show-current') === 'main')

    await js(`${row('orders')}.querySelector('.nested-repository-more').click()`)
    if (!await until(`!!${menuItem('로컬 터미널 열기')}`)) throw new Error('Missing repository terminal item')
    await js(`${menuItem('로컬 터미널 열기')}.click()`)
    check('another repository on the same branch has its own title when opened via the menu',
      await until(`${hasShell('orders · main')} && ${hasShell('catalog · main')}`))

    // Smart checkout (2026-11-27 user request): an edit the target branch also changed opens the checkout problem step
    const fixtureCommit = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qam']
    git(catalog, 'config', '--local', 'core.autocrlf', 'false')
    git(catalog, 'switch', '-q', '-c', 'e2e/conflict')
    fs.appendFileSync(path.join(catalog, 'initial'), '\nbranch change')
    git(catalog, ...fixtureCommit, 'conflict')
    git(catalog, 'switch', '-q', 'main')
    fs.appendFileSync(path.join(catalog, 'initial'), '\nlocal change')
    const dialogButton = label => `[...${branchDialog}.querySelectorAll('button')].find(button => button.textContent === ${JSON.stringify(label)})`
    const openConflictProblem = async () => {
      await js(`${row('services/catalog')}.querySelector('.nested-repository-ref').click()`)
      if (!await until(`!!${branch('e2e/conflict')}`)) throw new Error('Branch label did not open the branch dialog')
      await js(`${branch('e2e/conflict')}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
      return until(`${branchDialog}?.querySelector('.nested-checkout-problem[data-step="choose"]')
        ?.querySelector('.nested-checkout-files')?.textContent === 'initial'
        && ${branchDialog}.querySelector('.modal-title').textContent.includes('체크아웃 문제')`)
    }
    check('an overlapping edit lists the file with force, smart and cancel choices and changes nothing',
      await openConflictProblem() && !!await js(`!!${dialogButton('강제 체크아웃')} && !!${dialogButton('스마트 체크아웃')}`)
      && git(catalog, 'branch', '--show-current') === 'main' && git(catalog, 'stash', 'list') === '')
    await shot('local-nested-repos-checkout-problem')
    await js(`${dialogButton('체크아웃 안 함')}.click()`)
    check('checkout cancelled returns to the branch list on the same branch', await until(`!!${branch('e2e/conflict')}`)
      && git(catalog, 'branch', '--show-current') === 'main')
    await js(`${dialogButton('취소')}.click()`)
    await until(`!${branchDialog}`)

    if (!await openConflictProblem()) throw new Error('Checkout problem step did not open again')
    await js(`${dialogButton('스마트 체크아웃')}.click()`)
    check('smart checkout switches, applies the edit again and lists the conflict while keeping the stash', await until(
      `${branchDialog}?.querySelector('.nested-checkout-problem[data-step="done"]')?.textContent.includes('충돌')
        && ${branchDialog}.querySelector('.nested-checkout-files')?.textContent === 'initial'
        && ${row('services/catalog')}?.querySelector('.nested-repository-ref')?.textContent.trim() === 'e2e/conflict'`)
      && git(catalog, 'branch', '--show-current') === 'e2e/conflict'
      && git(catalog, 'stash', 'list', '--format=%s').includes('ezShell 스마트 체크아웃: main → e2e/conflict')
      && fs.readFileSync(path.join(catalog, 'initial'), 'utf8').includes('<<<<<<<'))
    await shot('local-nested-repos-checkout-conflict')
    await js(`${dialogButton('닫기')}.click()`)
    await until(`!${branchDialog}`)
    git(catalog, 'reset', '-q', '--hard')
    git(catalog, 'switch', '-q', 'main')
    git(catalog, 'stash', 'clear')

    // Remote addresses (2026-11-27 user request): a pull refused for an http:// remote is fixed from its row
    const orders = path.join(project, 'orders')
    const remoteRepo = path.join(profile, 'remote.git')
    const httpUrl = 'http://git.example.invalid/team/orders.git'
    fs.rmSync(path.join(orders, 'draft'))
    git(orders, 'remote', 'set-url', 'origin', httpUrl)
    await js(`${row('orders')}.querySelector('.nested-repository-more').click()`)
    if (!await until(`!!${menuItem('최신으로 받기')}`)) throw new Error('Missing repository pull item')
    await js(`${menuItem('최신으로 받기')}.click()`)
    const remoteAction = `${row('orders')}?.querySelector('.nested-repository-result-action')`
    check('a pull refused for an http:// remote offers to change the address', await until(
      `${row('orders')}?.querySelector('[data-result="failed"]')?.textContent.includes('HTTPS, SSH') && !!${remoteAction}`))
    await js(`${remoteAction}.click()`)
    const remoteDialog = 'document.querySelector(".nested-remote-dialog")'
    const origin = `${remoteDialog}?.querySelector('[data-remote="origin"]')`
    const addForm = `${remoteDialog}?.querySelector('.nested-remote-add')`
    const backup = `${remoteDialog}?.querySelector('[data-remote="backup"]')`
    const button = (scope, label) => `[...(${scope}?.querySelectorAll('button') ?? [])].find(button =>
      button.textContent.trim() === ${JSON.stringify(label)})`
    check('the remote dialog shows the address and why fetching refuses it', await until(
      `${origin}?.querySelector('input')?.value === ${JSON.stringify(httpUrl)} && ${origin}.textContent.includes('받을 수 없음')`))
    await shot('local-nested-repos-remotes')
    await js(`${button(origin, 'HTTPS 로 바꾸기')}.click()`)
    const httpsUrl = httpUrl.replace('http://', 'https://')
    check('HTTPS 로 바꾸기 fills in the https address', await until(`${origin}.querySelector('input').value === ${JSON.stringify(httpsUrl)}`))
    await js(`${button(origin, '저장')}.click()`)
    check('saving writes the address and clears the refusal in the dialog and the row', await until(
      `${origin}?.textContent.includes('저장했습니다') && !${origin}.textContent.includes('받을 수 없음')
        && !!${row('orders')} && !${row('orders')}.querySelector('[data-result="failed"]')`)
      && git(orders, 'config', 'remote.origin.url') === httpsUrl)

    const fill = async (label, text) => {
      await js(`(() => { const input = ${addForm}.querySelector('[aria-label="${label}"]'); input.focus(); input.select() })()`)
      await type(text)
    }
    await fill('새 원격 이름', 'secret')
    await fill('새 원격 주소', 'https://user:pw@git.example.invalid/team/orders.git')
    await js(`${button(addForm, '추가')}.click()`)
    check('an address with a password is refused', await until(`${addForm}?.textContent.includes('비밀번호가 든 주소')`)
      && !git(orders, 'remote').split(/\r?\n/).includes('secret'))
    await fill('새 원격 이름', 'backup')
    await fill('새 원격 주소', remoteRepo)
    await js(`${button(addForm, '연결 확인')}.click()`)
    check('the connection check reaches a remote on this PC before adding it', await until(`${addForm}?.textContent.includes('연결됨 · 브랜치')`, 15000))
    await js(`${button(addForm, '추가')}.click()`)
    check('a remote can be added', await until(`!!${backup}`) && git(orders, 'config', 'remote.backup.url') === remoteRepo)
    await js(`${button(backup, '삭제')}.click()`)
    check('removing a remote asks for a second press', await until(`!!${button(backup, '한 번 더 누르면 지웁니다')}`)
      && git(orders, 'remote').split(/\r?\n/).includes('backup'))
    await js(`${button(backup, '한 번 더 누르면 지웁니다')}.click()`)
    check('the second press removes the remote', await until(`!${backup}`) && git(orders, 'remote') === 'origin')

    // A server asking for a login Git cannot give with its prompts off (2026-11-27 user report: an https
    // remote with only the http:// login saved): a Korean notice and 터미널에서 로그인
    const login = await loginServer()
    if (login) {
      try {
        git(orders, 'config', '--local', 'http.sslVerify', 'false')
        // Git Credential Manager writes what it detects for a new host to the user's global config
        // (credential.https://127.0.0.1:<port>.provider); named here, it detects and writes nothing
        git(orders, 'config', '--local', 'credential.provider', 'generic')
        const loginUrl = `https://127.0.0.1:${login.port}/team/orders.git`
        await fill('새 원격 주소', loginUrl)
        await js(`${button(addForm, '연결 확인')}.click()`)
        check('a server asking for a login says so in Korean and offers 터미널에서 로그인', await until(
          `${addForm}?.textContent.includes('Git 로그인이 필요합니다') && !${addForm}.textContent.includes('terminal prompts')
            && !!${button(addForm, '터미널에서 로그인')}`, 40000), await js(`${addForm}?.textContent`))
        const shellsBefore = (await js('window.electronAPI.localShellList()')).map(shell => shell.id)
        // Git Credential Manager looks at the server first: count from here, so a command run by itself shows
        const requestsBefore = login.requests()
        await js(`${button(addForm, '터미널에서 로그인')}.click()`)
        const typed = `git ls-remote --heads -- ${loginUrl}`
        check('터미널에서 로그인 closes the dialog and types the command in a terminal of the repository, without running it', await until(`(async () => {
          if (${remoteDialog}) return false
          const shells = await window.electronAPI.localShellList()
          if (shells.length !== ${shellsBefore.length + 1}) return false
          // The new one: an orders terminal was opened earlier in this spec
          const shell = shells.find(item => !${JSON.stringify(shellsBefore)}.includes(item.id))
          if (shell?.cwd?.toLowerCase() !== ${JSON.stringify(orders.toLowerCase())}) return false
          const state = shell && await window.electronAPI.localShellAttach(shell.id)
          // PowerShell colors the command and wraps it at the terminal's width
          const screen = state ? state.backlog.replace(/\\x1b\\[[0-9;?]*[ -\\/]*[@-~]/g, '').replace(/[\\r\\n]/g, '') : ''
          return screen.includes(${JSON.stringify(typed)}) && !screen.includes('could not read Username')
        })()`, 20000) && login.requests() === requestsBefore, `requests ${requestsBefore} → ${login.requests()}`)
        await shot('local-nested-repos-git-login')
      } finally {
        login.close()
      }
    } else {
      console.log('SKIP  login check: openssl not found to make a test certificate')
      await js(`${button(remoteDialog, '닫기')}.click()`)
    }
    if (!await until(`!${remoteDialog}`)) throw new Error('The remote dialog did not close')

    // 2026-12-01 user request: no "로컬 터미널" row on nested cards (a new terminal is on the right-click menu);
    // a card lists its open terminals and folds only when it has some
    check('a nested card lists its open terminal, has no terminal row, and one without a terminal does not fold', await until(
      `!!${nestedCard('services/catalog')}?.querySelector('.local-terms-item')
        && !${card}?.querySelector('.local-project.is-nested-work .local-worktree-open')
        && ${nestedCard('payments')}?.querySelector('.local-project-row')?.getAttribute('aria-expanded') === null`))
    await js(`${nestedCard('payments')}.querySelector('.local-project-head').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))`)
    if (!await until(`!!${menuItem('터미널 실행')}`)) throw new Error('Missing 터미널 실행 on the nested card menu')
    await js(`${menuItem('터미널 실행')}.click()`)
    check('a terminal opened from a nested card menu is listed under that card, which opens', await until(
      `!!${nestedCard('payments')}?.querySelector('.local-terms-item')
        && ${nestedCard('payments')}?.querySelector('.local-project-row')?.getAttribute('aria-expanded') === 'true'
        && [...${card}.querySelectorAll('.local-terms-item')].filter(item => item.querySelector('.local-terms-name')?.textContent === 'payments').length === 1`, 15000),
      await js(`[...${card}.querySelectorAll('.local-terms-item')].map(item => item.textContent).join(' | ')`))
    // The section of nested repositories folds as a whole
    const nestedSection = `${card}?.querySelector('.local-nested-works > .local-section-row .local-section-toggle')`
    check('the nested repository section has its own fold with the count', await js(`${nestedSection}?.textContent.includes('하위 저장소') && ${nestedSection}?.getAttribute('aria-expanded') === 'true'`),
      await js(`${nestedSection}?.textContent`))
    await js(`${nestedSection}.click()`)
    check('folding the section hides the nested cards', await until(`${nestedSection}?.getAttribute('aria-expanded') === 'false' && !${card}?.querySelector('.local-project.is-nested-work')`))
    await js(`${nestedSection}.click()`)
    await until(`!!${nestedCard('payments')}`)
    check('a nested repository Git could not read says so briefly, uncut, the reason in its tooltip', await js(`(() => {
      const note = ${nestedCard('payments')}?.querySelector('.local-project-note')
      return note?.textContent === '확인 필요' && !!note.title && note.scrollWidth <= note.clientWidth + 0.5
    })()`))
    await shot('local-nested-repos-nested-card')
    await js(`${row('services/catalog')}.querySelector('.nested-repository-more').click()`)
    if (!await until(`!!${menuItem('따로 로컬 작업으로 올리기')}`)) throw new Error('Missing repository promotion')
    await js(`${menuItem('따로 로컬 작업으로 올리기')}.click()`)
    check('explicit registration removes the repository from its parent list', await until(
      `!${row('services/catalog')} && [...document.querySelectorAll('.local-project')].some(card =>
        card.dataset.projectFolder === ${JSON.stringify(catalog)} && card.querySelector('.local-worktree-row'))`))
    // Promotion also refreshes the other registered roots. Wait for their Git reads before the runner
    // force-stops the app, so a Windows Git child cannot hold the app's CDP socket open.
    const refreshed = await js(`Promise.all(${JSON.stringify([catalog, project, parent])}.map(folder =>
      window.electronAPI.localNestedRepositoriesStatus({
        project: folder, roots: [folder], fetch: false, excluded: ${JSON.stringify([catalog, project, parent])}
      })))`)
    check('promoted and parent projects can refresh independently', refreshed.every(result => result.success))
  } finally {
    driver.close()
  }
  finish()
})().catch(error => { console.error(error); process.exit(1) })
