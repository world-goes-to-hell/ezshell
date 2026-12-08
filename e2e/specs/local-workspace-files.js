// The workspace panel opens what it lists (docs/plan/2026-11-19-workspace-files-and-git-details.md):
// folders expand in place, a file opens in the file window and saves to disk, the file window compares
// with Git HEAD, the Git tab lists the uncommitted changes and a commit's files with their diffs.
// Folders outside the open local shell's folder and repository are refused.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { connect, createChecks, unlock, findPage, pages, pageProblems, sleep, SET } = require('../support/driver')
const { wordDocument, workbook, workbookCellText, presentation, previewWebAddress } = require('../support/documentFixture')

const { check, finish } = createChecks()

;(async () => {
  const repo = path.join(process.env.E2E_PROFILE, 'files repo')
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
  fs.mkdirSync(path.join(repo, 'mockups', 'assets'), { recursive: true })
  const htmlName = '미리보기 #1.HTML'
  const htmlPath = `mockups/${htmlName}`
  const htmlFile = path.join(repo, htmlPath)
  const html = `<!doctype html><meta charset="utf-8"><title>Workspace HTML fixture</title>
    <link rel="stylesheet" href="assets/page.css"><script src="assets/page.js" defer></script>
    <h1 id="demo">테스트 페이지</h1><img src="assets/mark.svg" alt="테스트 이미지">`
  fs.writeFileSync(htmlFile, html)
  fs.writeFileSync(path.join(repo, 'mockups', 'assets', 'page.css'), 'h1 { color: rgb(8, 92, 147); }')
  fs.writeFileSync(path.join(repo, 'mockups', 'assets', 'page.js'), 'document.body.dataset.preview = "ready"')
  fs.writeFileSync(path.join(repo, 'mockups', 'assets', 'mark.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="#085c93"/></svg>')
  fs.writeFileSync(path.join(repo, 'README.md'), `# Hello\n\n- **item** <script>alert(1)</script>\n\n[웹 문서](${previewWebAddress})\n`)
  fs.writeFileSync(path.join(repo, 'proposal.docx'), wordDocument())
  fs.writeFileSync(path.join(repo, 'pictures.xlsx'), workbook({ extraRows: 180 }))
  fs.writeFileSync(path.join(repo, 'pictures.pptx'), presentation())
  fs.writeFileSync(path.join(repo, 'report.tsv'), `서버\t코드\r\n서울, 본사\t007\r\n링크\t${previewWebAddress}\r\n`)
  const csvName = 'metrics.CSV'
  const lateCsvValue = '가상 데이터가 들어 있는 가장 긴 셀입니다. '.repeat(3).trim()
  fs.writeFileSync(path.join(repo, csvName), '이름,시각,코드,값\r\n"서울, 서버",1796184936308511600,007,=1+1\r\n' +
    Array.from({ length: 240 }, (_, index) => `서버 ${index + 1},${index},000,${index === 239 ? lateCsvValue : '값'}\r\n`).join(''))
  fs.writeFileSync(path.join(repo, 'application.properties'), '# comment\nserver.port=8080\n')
  fs.writeFileSync(path.join(repo, 'src', 'app.txt'), 'one\n')
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Files Test', '-c', 'user.email=files@example.invalid', ...args], { cwd: repo, stdio: 'pipe', windowsHide: true, encoding: 'utf8' })
  git('init', '-b', 'main')
  // The panel's commit uses the repository's own identity (not the test's -c values)
  git('config', 'user.name', 'Panel Tester')
  git('config', 'user.email', 'panel@example.invalid')
  git('add', '.')
  git('commit', '-m', 'Create files')
  fs.writeFileSync(path.join(repo, 'src', 'app.txt'), 'one\ntwo\n')
  git('commit', '-am', 'Add a second line', '-m', 'Historical detail [second]')
  const oldCommit = git('rev-parse', 'HEAD').trim()
  // Keep both original commits outside the initial 100 rows, without changing their file tree.
  const timestamp = Math.floor(Date.now() / 1000) + 1
  const history = Array.from({ length: 101 }, (_, index) => {
    const subject = `Recent commit ${index + 1}`
    return ['commit refs/heads/main', `committer Recent Fixture <recent@example.invalid> ${timestamp + index} +0000`,
      `data ${subject.length}`, subject, ...(index === 0 ? [`from ${oldCommit}`] : []), ''].join('\n')
  }).join('\n')
  execFileSync('git', ['fast-import', '--quiet'], { cwd: repo, input: `${history}\n`, windowsHide: true })

  const driver = await connect()
  const { js, until } = driver
  const setSearch = (label, query) => js(`(${SET})(document.querySelector('input[aria-label="${label}"]'), ${JSON.stringify(query)})`)
  const clearSearch = () => js(`document.querySelector('.workspace-search button')?.click()`)
  const searchRow = relative => {
    const parent = path.posix.dirname(relative)
    return `[...document.querySelectorAll('.workspace-tree-results .workspace-tree-row')].find(row =>
      row.querySelector('.workspace-tree-name')?.textContent === ${JSON.stringify(path.posix.basename(relative))} &&
      (row.querySelector('.workspace-tree-result-path')?.textContent ?? '') === ${JSON.stringify(parent === '.' ? '' : parent)})`
  }
  const openTreeRow = selector => js(`(${selector}).dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }))`)
  const doubleClick = async (selector, page = driver) => {
    const [x, y] = await page.center(selector)
    await page.move(x, y)
    for (const clickCount of [1, 2]) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount })
      }
    }
  }
  const dragSheetEdge = async (page, handle, dx, dy) => {
    const [x, y] = await page.center(handle)
    await page.move(x, y)
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + dx, y: y + dy, button: 'none', buttons: 1 })
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + dx, y: y + dy, button: 'left', buttons: 0, clickCount: 1 })
  }
  const copyPathItem = `[...document.querySelectorAll('.terminal-menu-item')].find(item => item.querySelector(':scope > span')?.textContent === '경로 복사')`
  const copyPathFromMenu = async () => driver.click(...await driver.center(copyPathItem))
  const copyPathShortcut = async () => {
    const modifiers = 8 | (process.platform === 'darwin' ? 4 : 2)
    for (const type of ['rawKeyDown', 'keyUp']) {
      await driver.send('Input.dispatchKeyEvent', { type, key: 'C', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers })
    }
  }
  const fileMenu = `Array.from(document.querySelectorAll('.terminal-menu > .terminal-menu-item, .terminal-menu > .terminal-menu-separator'),
    item => item.classList.contains('terminal-menu-separator') ? '|' : item.querySelector(':scope > span').textContent.trim()).join(',')`
  const rightClickFile = async (selector, web = false) => {
    await js(`(${selector}).scrollIntoView({ block: 'nearest' })`)
    await driver.click(...await driver.center(selector), 'right')
    return until(`${fileMenu} === '${web ? '브라우저로 열기,' : ''}ezShell로 열기,|,파일 탐색기로 열기,경로 복사'`, 5000)
  }
  try {
    await unlock(driver)
    await js(`localStorage.setItem('ezshell.localProjects', ${JSON.stringify(JSON.stringify([repo]))});
      window.dispatchEvent(new Event('ezshell:local-projects-changed'))`)
    await until(`!!document.querySelector('.local-worktree-open')`)
    await js(`document.querySelector('.local-worktree-open').click()`)
    await until(`!!document.querySelector('.local-terminal-host .xterm-helper-textarea')`)
    await js(`document.querySelector('.workspace-indicator').click()`)
    await js(`document.querySelector('#workspace-tab-files').click()`)

    const row = name => `[...document.querySelectorAll('.workspace-tree-row')].find(r => r.textContent.trim() === ${JSON.stringify(name)})`
    check('the tree lists the folder and the file at the top', await until(`!!${row('src')} && !!${row('README.md')}`, 15000))

    await js(`navigator.clipboard.writeText = async text => { window.copiedWorkspacePath = text }`)
    const copiedPath = absolute => until(`window.copiedWorkspacePath === ${JSON.stringify(absolute)} && !document.querySelector('.terminal-menu')`)
    await driver.click(...await driver.center(row('README.md')))
    check('a single click selects a file without opening a file window',
      await until(`${row('README.md')}.getAttribute('aria-pressed') === 'true'`) &&
      !(await pages()).some(page => page.url.includes('remoteFileMode')))
    await driver.click(...await driver.center(row('src')))
    check('a single click selects the folder without expanding it and clears the previous selection', await until(`
      ${row('src')}.getAttribute('aria-pressed') === 'true' && ${row('src')}.getAttribute('aria-expanded') === 'false' &&
      ${row('README.md')}.getAttribute('aria-pressed') === 'false'`))
    await copyPathShortcut()
    check('the focused file tree copies the selected absolute path with a toast', await copiedPath(path.join(repo, 'src')) &&
      await until(`document.body.textContent.includes('복사됨')`))
    await js(`window.copiedWorkspacePath = null; document.querySelector('input[aria-label="파일·폴더 검색"]').focus()`)
    await copyPathShortcut()
    check('the copy shortcut is local to the file tree', await js(`window.copiedWorkspacePath === null`))
    await driver.click(...await driver.center(row('src')), 'right')
    check('a folder in the tree offers Open in File Explorer and Copy Path', await until(`${fileMenu} === '파일 탐색기로 열기,경로 복사'`, 5000))
    check('the copy-path menu item shows the platform shortcut', await js(`${copyPathItem}.querySelector('kbd')?.textContent === ${JSON.stringify(process.platform === 'darwin' ? '⌘ ⇧ C' : 'Ctrl+Shift+C')}`))
    await copyPathFromMenu()
    check('copying a folder puts its absolute path on the clipboard without opening it', await copiedPath(path.join(repo, 'src')) &&
      await js(`${row('src')}.getAttribute('aria-expanded') === 'false'`))

    const expandMockups = `${row('mockups')}.nextElementSibling`
    await driver.click(...await driver.center(expandMockups))
    check('clicking the folder chevron expands the tree immediately', await until(`${row('mockups')}.getAttribute('aria-expanded') === 'true'`))
    await until(`!!${row(htmlName)}`)
    check('an HTML file in the tree offers Open in Browser', await rightClickFile(row(htmlName), true))
    await driver.shot('workspace-file-copy-path')
    await copyPathFromMenu()
    check('copying a nested file keeps its full path, spaces and Korean file name', await copiedPath(htmlFile))
    const fileSearch = `document.querySelector('input[aria-label="파일·폴더 검색"]')`
    await driver.click(...await driver.center(fileSearch))
    await driver.type('미리보기')
    const htmlMatch = searchRow(htmlPath)
    if (!await until(`!!${htmlMatch}`, 6000)) {
      throw new Error(`The HTML result was missing: ${await js(`JSON.stringify({ value: ${fileSearch}?.value, note: document.querySelector('.workspace-note')?.textContent,
        results: [...document.querySelectorAll('.workspace-tree-results button')].map(row => row.title) })`)}`)
    }
    check('the same action appears in file search results', await rightClickFile(htmlMatch, true))
    await driver.pick('브라우저로 열기')
    const preview = await findPage(p => p.url.startsWith('ezshell-workspace://'), 10000)
    check('opening the result creates a workspace browser page', !!preview)
    if (preview) {
      const page = await connect(p => p.id === preview.id)
      check('the page renders its sibling stylesheet, script and SVG without app APIs', await page.until(`
        document.querySelector('h1')?.textContent === '테스트 페이지' &&
        getComputedStyle(document.querySelector('h1')).color === 'rgb(8, 92, 147)' &&
        document.body.dataset.preview === 'ready' && document.querySelector('img')?.naturalWidth === 24 &&
        typeof window.electronAPI === 'undefined' && typeof window.require === 'undefined'
      `))
      const address = `document.querySelector('.browser-review input[aria-label="로컬 파일 경로"]')`
      check('the app browser displays the readable file path', await until(`${address}?.value === ${JSON.stringify(htmlPath)} && ${address}.readOnly`))
      await page.shot('workspace-html-browser')
      fs.writeFileSync(htmlFile, html.replace('테스트 페이지', '새로 고침 완료'))
      await js(`document.querySelector('.browser-review button[aria-label="새로고침"]').click()`)
      check('Reload reads edits from disk', await page.until(`document.querySelector('h1')?.textContent === '새로 고침 완료'`))
      fs.writeFileSync(htmlFile, html)
      page.close()
      const previewTab = `.terminal-tab[data-tab-id="browser:${new URL(preview.url).host}"] .tab-close`
      await js(`document.querySelector(${JSON.stringify(previewTab)})?.click()`)
      await until(`!document.querySelector('.browser-review')`)
    }
    await clearSearch()

    await until(`!!${row('src')}`)
    await js(`${row('src')}.focus()`)
    await driver.enter()
    check('Enter expands a folder in place', await until(`!!${row('app.txt')} && ${row('src')}.getAttribute('aria-expanded') === 'true'`, 8000))
    check('a file in the tree offers the explorer and ezShell actions', await rightClickFile(row('app.txt')))
    await driver.click(...await driver.center(row('src')))
    await until(`!document.querySelector('.terminal-menu')`)
    await openTreeRow(row('src'))
    await driver.click(...await driver.center(fileSearch))
    await setSearch('파일·폴더 검색', 'SRC\\APP.TXT')
    const fileMatch = searchRow('src/app.txt')
    check('file search finds a file in a collapsed folder by its case-insensitive path', await until(`
      ${fileMatch}?.querySelector('.workspace-tree-result-path')?.textContent === 'src'
    `))

    await setSearch('파일·폴더 검색', 'fresh-search.txt')
    await until(`document.querySelector('.workspace-note')?.textContent.includes('일치하는 파일·폴더가 없습니다.')`)
    const freshFile = path.join(repo, 'src', 'fresh-search.txt')
    fs.writeFileSync(freshFile, 'new')
    await js(`document.querySelector('.workspace-browser-header [aria-label="새로 고침"]').click()`)
    check('refresh indexes newly created files for the current search', await until(`
      !!${searchRow('src/fresh-search.txt')}
    `))
    fs.unlinkSync(freshFile)
    await setSearch('파일·폴더 검색', 'SRC\\APP.TXT')
    await until(`!!${fileMatch}`)

    // ---- The file window: edit and save ----
    await js(`${fileMatch}.scrollIntoView({ block: 'nearest' })`)
    await driver.click(...await driver.center(fileMatch))
    check('a single click in search results only selects the file',
      await until(`${fileMatch}?.getAttribute('aria-pressed') === 'true'`) &&
      !(await pages()).some(page => page.url.includes('remoteFileMode')))
    await doubleClick(fileMatch)
    await clearSearch()
    check('clearing file search returns to the same tree', await until(`!${fileMatch} && ${row('src')}?.getAttribute('aria-expanded') === 'false'`))
    await openTreeRow(row('src'))
    const target = await findPage(t => t.url.includes('remoteFileMode'), 15000)
    check('a file search result opens in the file window', !!target)
    if (target) {
      const page = await connect(t => t.id === target.id)
      check('the editor shows the file', await page.until(`(document.querySelector('.cm-content')?.textContent || '').includes('two')`, 15000))
      await page.send('Page.bringToFront')
      await page.js(`document.querySelector('.cm-content').focus()`)
      await page.type('EDITED ')
      await page.js(`[...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '').startsWith('저장'))?.click()`)
      const review = `document.querySelector('.remote-file-save-dialog')`
      const confirm = `document.querySelector('.remote-file-save-dialog .btn-primary')`
      const appFile = path.join(repo, 'src', 'app.txt')
      check('the save review describes a local write', await page.until(`
        ${review}?.querySelector('.modal-title').textContent.trim() === '로컬 파일에 저장' &&
        ${review}.querySelector('.remote-file-dialog-text').textContent.includes('로컬 파일에 저장합니다.') &&
        ${confirm}.textContent.trim() === '저장'`, 8000))

      fs.appendFileSync(appFile, 'changed outside the editor\n')
      await page.js(`${confirm}.click()`)
      const conflict = `document.querySelector('.remote-file-dialog:has(.remote-file-dialog-actions)')`
      check('the save conflict describes the local file on disk', await page.until(`
        ${conflict}?.querySelector('.modal-title').textContent.trim() === '로컬 파일이 바뀌었습니다' &&
        ${conflict}.querySelector('.remote-file-dialog-text').textContent.includes('디스크의 최신 내용')`, 8000))
      await page.js(`${conflict}.querySelector('.btn-primary').click()`)
      await page.until(`!!${confirm} && !${confirm}.disabled`, 8000)
      await page.js(`${confirm}.click()`)
      const saved = await (async () => { for (let i = 0; i < 40; i++) { if (fs.readFileSync(appFile, 'utf8').includes('EDITED')) return true; await sleep(200) } return false })()
      check('saving writes the file on disk', saved, fs.readFileSync(appFile, 'utf8'))
      await page.js(`[...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Git 이력 비교')?.click()`)
      check('the comparison list offers the file at Git HEAD', await page.until(`[...document.querySelectorAll('.remote-backup-item')].some(i => i.classList.contains('is-server') && !!i.querySelector('.is-git'))`, 8000))

      const selected = `document.querySelector('.remote-file-tab-select[aria-selected="true"] .remote-file-tab-name')?.textContent`
      const visibleEditor = `document.querySelector('.remote-file-pane:not([hidden]) .cm-content')`
      const cursorLabel = `[...document.querySelectorAll('.remote-file-pane:not([hidden]) .remote-file-status span')].find(span => span.textContent.startsWith('줄 '))?.textContent`
      const tab = name => `[...document.querySelectorAll('.remote-file-tab-select')].find(t => t.querySelector('.remote-file-tab-name').textContent === ${JSON.stringify(name)})`
      await openTreeRow(row('application.properties'))
      check('opening a second file adds a tab to the same window', await page.until(`${selected} === 'application.properties' && !!${tab('app.txt')}`) &&
        (await pages()).filter(p => p.url.includes('remoteFileMode')).length === 1)
      await openTreeRow(row('app.txt'))
      check('reopening a file selects its existing tab', await page.until(`${selected} === 'app.txt' && document.querySelectorAll('.remote-file-tab-select').length === 2`))

      await page.send('Page.bringToFront')
      await page.js(`${visibleEditor}.focus()`)
      await page.send('Input.insertText', { text: 'UNSAVED ' })
      check('the edited tab shows an unsaved marker', await page.until(`!!${tab('app.txt')}.querySelector('.remote-file-tab-dirty')`))
      const cursorBeforeDetach = await page.js(cursorLabel)

      const dragTab = async (down) => {
        const [x, y] = await page.center(tab('app.txt'))
        const endX = down ? x : x + 22
        const endY = down ? y + 85 : y
        await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: endX, y: endY, buttons: 1 })
        await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: endX, y: endY, button: 'left', clickCount: 1 })
      }
      await dragTab(false)
      check('dragging within the bar keeps the file in its tab', await page.js(`!!${tab('app.txt')}`) &&
        (await pages()).filter(p => p.url.includes('remoteFileMode')).length === 1)
      await dragTab(true)
      const detached = await findPage(p => p.url.includes('remoteFileMode') && p.id !== target.id, 8000)
      check('dropping a tab away from the bar opens a new window', !!detached && await page.until(`!${tab('app.txt')} && ${selected} === 'application.properties'`))
      if (detached) {
        const detachedPage = await connect(p => p.id === detached.id)
        check('the detached editor preserves the unsaved text', await detachedPage.until(`(${visibleEditor}?.textContent ?? '').includes('UNSAVED')`) &&
          !fs.readFileSync(path.join(repo, 'src', 'app.txt'), 'utf8').includes('UNSAVED'))
        check('the caret stays at the same place', Boolean(cursorBeforeDetach) && await detachedPage.js(`${cursorLabel} === ${JSON.stringify(cursorBeforeDetach)}`))
        await detachedPage.send('Page.bringToFront')
        await detachedPage.js(`${visibleEditor}.focus()`)
        const undo = { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: process.platform === 'darwin' ? 4 : 2 }
        await detachedPage.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...undo })
        await detachedPage.send('Input.dispatchKeyEvent', { type: 'keyUp', ...undo })
        check('undo still works on the transferred edit', await detachedPage.until(`(${visibleEditor}?.textContent ?? '').includes('EDITED') && !${visibleEditor}.textContent.includes('UNSAVED')`))
        detachedPage.close()
        try { await fetch(`${process.env.E2E_CDP}/json/close/${detached.id}`) } catch { /* gone */ }
      }
      const problems = await pageProblems(page)
      check('the file window has no console errors or CSP refusals', problems.length === 0, problems.join(' || '))
      page.close()
      try { await fetch(`${process.env.E2E_CDP}/json/close/${target.id}`) } catch { /* gone */ }
    }

    // ---- Markdown: the plain editor or the document ----
    const openFile = async (name) => {
      const before = new Set((await (await fetch(`${process.env.E2E_CDP}/json`)).json()).map(t => t.id))
      await openTreeRow(row(name))
      const found = await findPage(t => t.url.includes('remoteFileMode') && !before.has(t.id), 15000)
      return found ? { target: found, page: await connect(t => t.id === found.id) } : null
    }
    const closeFile = async (opened) => {
      opened.page.close()
      try { await fetch(`${process.env.E2E_CDP}/json/close/${opened.target.id}`) } catch { /* gone */ }
    }
    const readme = await openFile('README.md')
    check('a Markdown file opens with the plain/Markdown switch', !!readme && await readme.page.until(`!!document.querySelector('.remote-view-switch') && (document.querySelector('.cm-content')?.textContent || '').includes('# Hello')`, 15000))
    if (readme) {
      await readme.page.js(`[...document.querySelectorAll('.remote-view-option')].find(b => b.textContent.includes('마크다운')).click()`)
      check('the Markdown view shows the document, raw HTML as text', await readme.page.until(`document.querySelector('.markdown-body h1')?.textContent === 'Hello' && !!document.querySelector('.markdown-body strong') && !document.querySelector('.markdown-body script') && document.querySelector('.markdown-body').textContent.includes('<script>')`, 5000))
      await readme.page.js(`document.querySelector('.markdown-body a').click()`)
      const webDialog = `document.querySelector('.preview-web-dialog')`
      check('selecting a Markdown link offers its destination and a browser action', await readme.page.until(`
        ${webDialog}?.querySelector('.preview-web-address')?.textContent === ${JSON.stringify(previewWebAddress)}`))
      await readme.page.js(`${webDialog}.querySelector('.preview-web-link button').click()`)
      check('opening the link keeps the Markdown file preview in place', await readme.page.until(`!${webDialog} && !!document.querySelector('.markdown-body')`))
      // Side by side: both shown, the document follows the typing, the divider sets and keeps the width
      await readme.page.js(`document.querySelector('.remote-view-option[data-mode="split"]').click()`)
      check('side by side shows the editor and the document', await readme.page.until(`!document.querySelector('.remote-edit-pane').hidden && !!document.querySelector('.markdown-preview .markdown-body h1') && !!document.querySelector('.markdown-split-divider')`, 5000))
      await readme.page.send('Page.bringToFront')
      const activeMode = `document.querySelector('.remote-view-option[aria-pressed="true"]')`
      await readme.page.move(...await readme.page.center(activeMode))
      const modeColors = await readme.page.js(`(() => {
        const root = document.documentElement
        const theme = root.getAttribute('data-theme')
        const button = ${activeMode}
        try {
          return ['ayu-mirage', 'minimal-dark'].map(id => {
            root.setAttribute('data-theme', id)
            return [getComputedStyle(button).color, getComputedStyle(button.querySelector('svg')).color]
          })
        } finally {
          if (theme === null) root.removeAttribute('data-theme')
          else root.setAttribute('data-theme', theme)
        }
      })()`)
      check('the selected Markdown label and icon use the theme foreground, including on hover',
        modeColors[0].every(color => color === 'rgb(22, 24, 28)') && modeColors[1].every(color => color === 'rgb(255, 255, 255)'), JSON.stringify(modeColors))
      await readme.page.js(`(() => { const view = document.querySelector('.cm-content'); view.focus(); const s = getSelection(); s.selectAllChildren(view); s.collapseToEnd() })()`)
      await readme.page.enter()
      await readme.page.type('## Typed')
      check('side by side, the document follows the typing', await readme.page.until(`[...document.querySelectorAll('.markdown-body h2')].some(h => h.textContent === 'Typed')`, 5000))
      const before = await readme.page.js(`document.querySelector('.remote-edit-pane').getBoundingClientRect().width / document.querySelector('.remote-file-body').getBoundingClientRect().width`)
      const at = await readme.page.js(`(() => { const d = document.querySelector('.markdown-split-divider').getBoundingClientRect(); const b = document.querySelector('.remote-file-body').getBoundingClientRect(); return { x: d.left + d.width / 2, y: d.top + d.height / 2, to: b.left + b.width * 0.3 } })()`)
      await readme.page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', buttons: 1, clickCount: 1 })
      for (const step of [0.25, 0.5, 0.75, 1]) await readme.page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + (at.to - at.x) * step, y: at.y, buttons: 1 })
      await readme.page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.to, y: at.y, button: 'left', clickCount: 1 })
      const splitRatio = `document.querySelector('.remote-edit-pane').getBoundingClientRect().width / document.querySelector('.remote-file-body').getBoundingClientRect().width`
      await readme.page.until(`Math.abs((${splitRatio}) - 0.3) < 0.05`, 3000)
      const after = await readme.page.js(splitRatio)
      const stored = await readme.page.js(`localStorage.getItem('remoteMarkdownSplit')`)
      check('dragging the divider narrows the editor and is remembered', Math.abs(before - 0.5) < 0.05 && Math.abs(after - 0.3) < 0.05 && Math.abs(Number(stored) - 0.3) < 0.05, JSON.stringify({ before, after, stored }))

      await readme.page.js(`[...document.querySelectorAll('.remote-view-option')].find(b => b.textContent.includes('일반')).click()`)
      check('back to the plain view shows the editor', await readme.page.until(`!document.querySelector('.markdown-preview') && !document.querySelector('.remote-edit-pane').hidden`, 5000))
      const problems = await pageProblems(readme.page)
      check('the Markdown view has no console errors or CSP refusals', problems.length === 0, problems.join(' || '))
      await closeFile(readme)
    }

    // ---- CSV: source and an Excel-style table in the same editor ----
    const cellButton = name => `document.querySelector('[aria-label="${name} 셀 편집"]')`
    const cellDialog = `document.querySelector('.csv-edit-dialog')`
    const fillCell = async (page, name, value) => {
      await page.js(`${cellButton(name)}?.click()`)
      await page.until(`${cellDialog}?.querySelector('textarea') === document.activeElement`)
      await page.js(`(() => {
        const field = ${cellDialog}.querySelector('textarea')
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(value)})
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })()`)
    }
    const csv = await openFile(csvName)
    check('a CSV file has text, side-by-side and table modes', !!csv && await csv.page.until(`
      [...document.querySelectorAll('.remote-view-option')].map(button => button.textContent).join('|') ===
        '텍스트로 보기|나란히 보기|엑셀 형식으로 보기' && !document.querySelector('.remote-edit-pane').hidden`))
    if (csv) {
      const mode = value => `document.querySelector('.remote-view-option[data-mode="${value}"]')`
      await csv.page.js(`${mode('table')}.click()`)
      check('the table keeps long numbers, leading zeros, formulas and quoted commas verbatim', await csv.page.until(`
        document.querySelector('.remote-edit-pane').hidden && document.querySelector('.csv-grid thead').textContent === '#ABCD' &&
        [...document.querySelectorAll('.csv-grid tbody [data-list-row]')][1]?.textContent === '2서울, 서버1796184936308511600007=1+1'`))
      const column = label => `document.querySelector('[aria-label="${label} 열 너비 조절"]')`
      const row = `document.querySelector('[aria-label="2행 높이 조절"]')`
      const columnWidth = label => `${column(label)}.closest('th').getBoundingClientRect().width`
      await dragSheetEdge(csv.page, column('A'), 50, 0)
      await dragSheetEdge(csv.page, row, 0, 38)
      check('dragging the CSV headers changes just the selected column width and row height', await csv.page.until(`
        Math.abs(${columnWidth('A')} - 280) < 2 && Math.abs(${columnWidth('B')} - 230) < 2 &&
        Math.abs(${row}.closest('tr').getBoundingClientRect().height - 64) < 2 &&
        Math.abs(${row}.closest('tr').previousElementSibling.getBoundingClientRect().height - 26) < 2`))
      await doubleClick(column('C'), csv.page)
      check('double-click fits a narrow CSV column to its contents', await csv.page.until(`${columnWidth('C')} < 100`))
      const lateCell = cellButton('D242')
      check('the longest CSV value is outside the rendered rows before auto-fit', await csv.page.js(`!${lateCell}`))
      await csv.page.js(`${column('D')}.scrollIntoView({ block: 'nearest', inline: 'nearest' })`)
      await doubleClick(column('D'), csv.page)
      check('double-click fits a CSV column to a value outside the visible rows', await csv.page.until(`${columnWidth('D')} > 230`))
      await csv.page.js(`const grid = document.querySelector('.csv-grid-scroll'); grid.scrollTop = grid.scrollHeight`)
      check('the table scrolls to the end without rendering every row', await csv.page.until(`
        document.querySelector('.csv-grid tbody').textContent.includes('서버 240') &&
        document.querySelectorAll('.csv-grid tbody [data-list-row]').length < 100`))
      check('the fitted CSV cell shows its complete text after scrolling to it', await csv.page.until(`
        ${lateCell}?.textContent === ${JSON.stringify(lateCsvValue)} && ${lateCell}.scrollWidth <= ${lateCell}.clientWidth`))
      await csv.page.js(`${mode('split')}.click(); document.querySelector('.csv-grid-scroll').scrollTop = 0`)
      check('CSV split mode shows the editor and an adjustable table', await csv.page.until(`
        !document.querySelector('.remote-edit-pane').hidden && !!document.querySelector('.csv-grid') &&
        !!document.querySelector('.markdown-split-divider') && document.querySelector('.csv-grid tbody').textContent.includes('이름')`))
      await csv.page.send('Page.bringToFront')
      await csv.page.js(`const content = document.querySelector('.cm-content'); content.focus(); getSelection().collapse(content.querySelector('.cm-line'), 0)`)
      await csv.page.type('변경 ')
      check('the table follows text edits in the split view', await csv.page.until(`document.querySelector('.csv-grid tbody td')?.textContent === '변경 이름'`))
      await csv.page.shot('local-workspace-files-csv-split')
      await csv.page.js(`${mode('table')}.click(); ${mode('code')}.click(); document.querySelector('.cm-content').focus()`)
      check('switching modes keeps the unsaved CSV text', await csv.page.until(`document.querySelector('.cm-content').textContent.includes('변경 이름')`))
      const csvUndo = { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: process.platform === 'darwin' ? 4 : 2 }
      await csv.page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...csvUndo })
      await csv.page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...csvUndo })
      check('switching modes also keeps the editor undo history', await csv.page.until(`!document.querySelector('.cm-content').textContent.includes('변경 이름')`))

      const tableScroll = `(() => { const grid = document.querySelector('.csv-grid-scroll'); return [grid.scrollLeft, grid.scrollTop].join(',') })()`
      await csv.page.js(`${mode('table')}.click()`)
      await csv.page.until(`!!document.querySelector('.csv-grid-scroll')`)
      await csv.page.js(`(() => {
        const grid = document.querySelector('.csv-grid-scroll')
        grid.scrollTop = grid.scrollHeight
        grid.scrollLeft = 60
      })()`)
      await csv.page.until(`!!${cellButton('B242')}`)
      const tablePosition = await csv.page.js(tableScroll)
      await fillCell(csv.page, 'B242', '취소할 값')
      await csv.page.js(`${cellDialog}.querySelector('.btn-secondary').click()`)
      check('cancel closes the cell dialog and leaves its value and table scroll intact', await csv.page.until(`!${cellDialog} &&
        ${cellButton('B242')}.textContent === '239' && ${tableScroll} === ${JSON.stringify(tablePosition)} &&
        document.activeElement === ${cellButton('B242')}`))
      await fillCell(csv.page, 'B242', '"신규", 값')
      await csv.page.shot('local-workspace-files-csv-cell-edit')
      await csv.page.js(`${cellDialog}.querySelector('.btn-primary').click()`)
      check('applying a cell in table mode keeps the table in place', await csv.page.until(`!${cellDialog} &&
        ${cellButton('B242')}.textContent === '"신규", 값' && ${tableScroll} === ${JSON.stringify(tablePosition)} &&
        document.activeElement === ${cellButton('B242')}`))
      for (const type of ['rawKeyDown', 'keyUp']) await csv.page.send('Input.dispatchKeyEvent', { type, ...csvUndo })
      check('undo from the table restores the cell value', await csv.page.until(`${cellButton('B242')}?.textContent === '239'`))
      for (const type of ['rawKeyDown', 'keyUp']) await csv.page.send('Input.dispatchKeyEvent', { type, ...csvUndo, modifiers: csvUndo.modifiers | 8 })
      check('redo from the table reapplies the cell value', await csv.page.until(`${cellButton('B242')}?.textContent === '"신규", 값'`))
      for (const type of ['rawKeyDown', 'keyUp']) await csv.page.send('Input.dispatchKeyEvent', { type, ...csvUndo })
      await csv.page.until(`document.querySelector('.remote-file-status-details').textContent.includes('저장됨')`)
      await closeFile(csv)
    }

    const report = await openFile('report.tsv')
    if (report) {
      await report.page.until(`!!document.querySelector('.remote-view-option[data-mode="split"]')`)
      await report.page.js(`document.querySelector('.remote-view-option[data-mode="split"]').click()`)
      check('a local TSV stays editable and separates columns on tabs', await report.page.until(`
        !document.querySelector('.remote-edit-pane')?.hidden &&
        [...document.querySelectorAll('.csv-grid tbody tr:nth-child(2) td')].map(cell => cell.textContent).join('|') === '서울, 본사|007'`))
      const sourcePosition = `(() => { const scroll = document.querySelector('.cm-scroller');
        return [document.querySelector('.remote-file-status-details span:nth-child(3)').textContent, scroll.scrollLeft, scroll.scrollTop].join(',') })()`
      const beforeCell = await report.page.js(sourcePosition)
      const tsvFile = path.join(repo, 'report.tsv')
      const original = fs.readFileSync(tsvFile, 'utf8')
      await report.page.js(`${cellButton('B3')}.click()`)
      check('an editable TSV link offers browser navigation without editing the cell', await report.page.until(`
        ${cellDialog}?.querySelector('.preview-web-address')?.textContent === ${JSON.stringify(previewWebAddress)} &&
        ${cellDialog}?.querySelector('.preview-web-link button')?.textContent === '링크 열기'`))
      await report.page.js(`${cellDialog}.querySelector('.modal-actions button').click()`)
      await fillCell(report.page, 'B2', '새 "코드"\t008')
      await report.page.js(`${cellDialog}.querySelector('.btn-primary').click()`)
      check('editing a TSV cell in split mode updates its quoted raw text and keeps the editor cursor and scroll', await report.page.until(`
        ${cellButton('B2')}.textContent === '새 "코드"\t008' && ${sourcePosition} === ${JSON.stringify(beforeCell)} &&
        document.querySelector('.cm-line:nth-child(2)').textContent === '서울, 본사\t"새 ""코드""\t008"'`))
      check('applying a TSV cell still requires saving to disk', fs.readFileSync(tsvFile, 'utf8') === original)
      await report.page.js(`document.querySelector('[aria-label="저장"]').click()`)
      const confirmTsv = `document.querySelector('.remote-file-save-dialog .btn-primary')`
      check('the TSV uses the usual file save review', await report.page.until(`!!${confirmTsv} && !${confirmTsv}.disabled`))
      await report.page.js(`${confirmTsv}?.click()`)
      await report.page.until(`!${confirmTsv} && document.querySelector('.remote-file-status-details').textContent.includes('저장됨')`)
      check('saving the TSV preserves its original CRLF and fields outside the edited cell',
        fs.readFileSync(tsvFile, 'utf8') === original.replace('007', '"새 ""코드""\t008"'))
      await closeFile(report)
      fs.writeFileSync(tsvFile, original)
    } else check('the local TSV opens', false)

    const proposal = await openFile('proposal.docx')
    check('a local DOCX opens in the shared document preview with a button for its default app',
      !!proposal && await proposal.page.until(`
        document.querySelector('.office-document .office-run-bold')?.textContent === '로컬 문서 미리보기' &&
        document.querySelector('.office-document td')?.textContent === '검증용 표' &&
        document.querySelector('.office-document td img[alt="문서 표의 이미지"]')?.naturalWidth > 0 &&
        !!document.querySelector('[aria-label="기본 앱에서 열기"]') && !document.querySelector('.cm-content')`))
    if (proposal) {
      await proposal.page.shot('local-workspace-files-docx-preview')
      await closeFile(proposal)
    }

    const spreadsheet = await openFile('pictures.xlsx')
    check('a local workbook opens in the shared spreadsheet preview', !!spreadsheet)
    if (spreadsheet) {
      const sheet = spreadsheet.page
      const original = fs.readFileSync(path.join(repo, 'pictures.xlsx'))
      const sq = selector => `document.querySelector(${JSON.stringify(selector)})`
      const floating = sq('[aria-label="B2 이미지 보기"]')
      const inside = sq('[aria-label="C3 이미지 보기"]')
      const columnHandle = sq('[aria-label="B 열 너비 조절"]')
      const rowHandle = sq('[aria-label="2행 높이 조절"]')
      const panel = sq('.office-sheet-panel[data-state="active"]')
      check('floating and in-cell pictures decode at their worksheet cells', await sheet.until(`
        ${floating}?.querySelector('img')?.naturalWidth > 0 && ${inside}?.querySelector('img')?.naturalWidth > 0 &&
        !${inside}.closest('td').textContent.includes('#VALUE!')`))
      const longCell = sq('[aria-label="D2 셀 내용 보기"]')
      const valueBody = sq('.office-sheet-value-body')
      const valueDialog = sq('.office-sheet-value-dialog')
      await sheet.click(...await sheet.center(longCell))
      check('a clipped worksheet cell opens its entire multiline value as readable text', await sheet.until(`
        ${valueDialog}?.querySelector('.modal-title')?.textContent === 'D2 셀 내용' &&
        ${valueBody}?.textContent === ${JSON.stringify(workbookCellText)} && !${valueBody}.children.length &&
        getComputedStyle(${valueBody}).whiteSpace === 'pre-wrap' &&
        ${valueBody}.scrollWidth <= ${valueBody}.clientWidth && ${valueBody}.scrollHeight > ${valueBody}.clientHeight`))
      await sheet.shot('office-sheet-full-cell')
      await sheet.js(`navigator.clipboard.writeText = async text => { window.copiedSheetValue = text }`)
      await sheet.click(...await sheet.center(`${valueDialog}.querySelector('.office-sheet-value-actions button')`))
      check('the copy action sends the complete unchanged cell value to the clipboard', await sheet.until(`
        window.copiedSheetValue === ${JSON.stringify(workbookCellText)} &&
        ${valueDialog}.querySelector('[role="status"]').textContent === '복사했습니다.'`))
      await sheet.js('delete navigator.clipboard.writeText')
      const escape = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }
      await sheet.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...escape })
      await sheet.send('Input.dispatchKeyEvent', { type: 'keyUp', ...escape })
      check('Escape returns focus to the same cell without closing the workbook', await sheet.until(`
        !${valueDialog} && document.activeElement === ${longCell} && !!${panel}`))
      for (const address of ['A2', 'C2']) {
        const linkedCell = sq(`[aria-label="${address} 셀 내용 보기"]`)
        await sheet.click(...await sheet.center(linkedCell))
        check(`${address} shows the actual workbook web destination`, await sheet.until(`
          ${valueDialog}?.querySelector('.preview-web-address')?.textContent === ${JSON.stringify(previewWebAddress)}`))
        if (address === 'C2') await sheet.shot('office-sheet-web-link')
        await sheet.click(...await sheet.center(sq('.office-sheet-value-dialog .preview-web-link button')))
        check(`${address} opens the browser action and restores focus to the same workbook cell`, await sheet.until(`
          !${valueDialog} && document.activeElement === ${linkedCell}`))
      }
      await sheet.js(`${sq('[aria-label="A3 셀 내용 보기"]')}.click()`)
      check('a filesystem path has no browser action', await sheet.until(`!!${valueDialog} && !${valueDialog}.querySelector('.preview-web-link')`))
      await sheet.js(`${valueDialog}.querySelector('.modal-close-btn').click()`)
      await dragSheetEdge(sheet, columnHandle, 64, 0)
      await dragSheetEdge(sheet, rowHandle, 0, 36)
      const resized = `Math.abs(${columnHandle}.closest('th').getBoundingClientRect().width - 212) < 2 &&
        Math.abs(${rowHandle}.closest('tr').getBoundingClientRect().height - 92) < 2`
      check('dragging header edges resizes the sheet column and only the selected row', await sheet.until(`${resized} &&
        Math.abs(${rowHandle}.closest('tr').previousElementSibling.getBoundingClientRect().height - 26) < 2`))
      await sheet.click(...await sheet.center(inside))
      check('the embedded sheet picture opens large and closes back to the same cell', await sheet.until(
        `${sq('.office-sheet-image-dialog img[alt="셀 안에 삽입한 이미지"]')}?.naturalWidth > 0`))
      await sheet.click(...await sheet.center(sq('.office-sheet-image-dialog [aria-label="이미지 닫기"]')))
      await sheet.until(`!${sq('.office-sheet-image-dialog')} && document.activeElement === ${inside}`)
      const sheetTab = label => `[...document.querySelectorAll('.office-sheet-tab')].find(tab => tab.textContent === ${JSON.stringify(label)})`
      await sheet.click(...await sheet.center(sheetTab('사진 시트')))
      check('an image-only sheet is visible and has its own sizing', await sheet.until(`${floating}?.querySelector('img')?.naturalWidth > 0 &&
        ${columnHandle}?.getAttribute('aria-valuenow') === '148'`))
      await sheet.click(...await sheet.center(sheetTab('검증 시트')))
      check('returning to the resized sheet preserves its preview sizes', await sheet.until(resized))
      await sheet.shot('office-sheet-images-and-resize')
      const longColumn = sq('[aria-label="D 열 너비 조절"]')
      await doubleClick(longColumn, sheet)
      check('double-click fits a workbook column with multiline text up to the width limit', await sheet.until(`
        ${longColumn}.getAttribute('aria-valuenow') === '900' &&
        Math.abs(${longColumn}.closest('th').getBoundingClientRect().width - 900) < 2 && ${resized}`))
      await sheet.js(`(() => { const grid = ${panel}.querySelector('.csv-grid-scroll'); grid.scrollTop = grid.scrollHeight })()`)
      check('the resized sheet still virtualizes and can scroll to its last row', await sheet.until(`
        [...${panel}.querySelectorAll('[data-list-row] .csv-row-number')].at(-1)?.textContent === '183' &&
        ${panel}.querySelectorAll('[data-list-row]').length < 100`))
      await sheet.js(`${panel}.querySelector('.csv-grid-scroll').scrollTop = 0`)
      await sheet.until(`!!${rowHandle}`)
      await sheet.js(`${rowHandle}.focus(); ${rowHandle}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))`)
      check('a size can be reset with the keyboard and the original workbook stays byte-for-byte identical',
        await sheet.until(`Math.abs(${rowHandle}.closest('tr').getBoundingClientRect().height - 56) < 2`) &&
        original.equals(fs.readFileSync(path.join(repo, 'pictures.xlsx'))))
      await closeFile(spreadsheet)
    }

    const slides = await openFile('pictures.pptx')
    check('the presentation preview decodes the embedded raster image on its slide', !!slides && await slides.page.until(
      `document.querySelector('.office-slide-image[alt="슬라이드 이미지"]')?.naturalWidth > 0`))
    if (slides) await closeFile(slides)

    // ---- A .properties file: comment, key and value in different colours ----
    const props = await openFile('application.properties')
    if (props) {
      await props.page.until(`(document.querySelector('.cm-content')?.textContent || '').includes('server.port')`, 15000)
      const colours = await props.page.js(`(() => {
        const colour = text => { const span = [...document.querySelectorAll('.cm-content span')].find(s => s.textContent.trim() === text); return span ? getComputedStyle(span).color : null }
        return [colour('# comment'), colour('server.port'), colour('8080')]
      })()`)
      check('a .properties file colours its comment, key and value differently', colours.every(Boolean) && new Set(colours).size === 3, JSON.stringify(colours))
      await closeFile(props)
    } else {
      check('a .properties file opens', false)
    }

    // ---- 변경 tab: the uncommitted change (the history is its own tab) ----
    // The panel read the history and the changes ahead (lib/workspaceGitReads.ts): the first open shows a list at once
    const firstOpen = await js(`new Promise(resolve => {
      const started = performance.now()
      document.querySelector('#workspace-tab-changes').click()
      const look = () => document.querySelector('.workspace-uncommitted') ? resolve(Math.round(performance.now() - started)) : requestAnimationFrame(look)
      look()
    })`)
    const coldReads = await js(`(async () => {
      const started = performance.now()
      const log = await window.electronAPI.workspaceGitLog(${JSON.stringify(repo)})
      await window.electronAPI.workspaceGitStatus(log.repo.root)
      return Math.round(performance.now() - started)
    })()`)
    check('the changes tab opens the first time without waiting for Git', firstOpen < 150, `${firstOpen}ms (the two Git reads it used to wait for: ${coldReads}ms)`)
    check('the changes tab has no commit history in it', await until(`!!document.querySelector('.workspace-uncommitted') && !document.querySelector('.workspace-git-list')`, 15000))
    const gitFile = `[...document.querySelectorAll('.workspace-uncommitted .workspace-git-file-toggle')].find(b => b.textContent.includes('app.txt'))`
    check('the uncommitted changes list the edited file', await until(`!!${gitFile} && !!document.querySelector('.workspace-uncommitted .workspace-git-file[data-path="src/app.txt"] .workspace-git-mark[data-kind="modified"]')`, 15000))
    check('as a folder tree with line counts', await until(`(() => {
      const folder = document.querySelector('.workspace-uncommitted .workspace-git-folder[data-path="src"]')
      const lines = document.querySelector('.workspace-uncommitted .workspace-git-file[data-path="src/app.txt"] .workspace-git-lines')
      return !!folder && folder.querySelector('.workspace-git-folder-count')?.textContent === '1' && /^\\+\\d/.test(lines?.textContent || '')
    })()`, 8000), await js(`document.querySelector('.workspace-uncommitted')?.textContent ?? null`))
    await driver.shot('local-workspace-files-uncommitted')
    await js(`${gitFile}.click()`)
    check('its diff against HEAD shows the added text', await until(`[...document.querySelectorAll('.workspace-uncommitted .workspace-diff-line.is-add')].some(l => l.textContent.includes('EDITED'))`, 8000))

    // Opening a changed file from the list starts the comparison with the last commit at once
    const idsBefore = new Set((await (await fetch(`${process.env.E2E_CDP}/json`)).json()).map(t => t.id))
    check('an uncommitted file offers the same actions', await rightClickFile(gitFile))
    await driver.pick('ezShell로 열기')
    const compareTarget = await findPage(t => t.url.includes('remoteFileMode') && !idsBefore.has(t.id), 15000)
    check('ezShell opens a changed file from its menu', !!compareTarget)
    if (compareTarget) {
      const comparePage = await connect(t => t.id === compareTarget.id)
      check('which starts out comparing with the last commit', await comparePage.until(`!!document.querySelector('.remote-compare') &&
        document.querySelector('.remote-compare-pick select')?.value === 'server:HEAD' &&
        (document.querySelector('.remote-compare')?.textContent || '').includes('EDITED')`, 15000))
      comparePage.close()
      try { await fetch(`${process.env.E2E_CDP}/json/close/${compareTarget.id}`) } catch { /* gone */ }
    }

    // ---- Committing the ticked files from the changes tab ----
    fs.writeFileSync(path.join(repo, 'src', 'new.txt'), 'new\n')
    fs.writeFileSync(path.join(repo, 'README.md'), '# Hello again\n')
    const refreshPanel = () => js(`document.querySelector('.workspace-browser-header [aria-label="새로 고침"]').click()`)
    await refreshPanel()
    const box = file => `document.querySelector('.workspace-uncommitted .workspace-git-file[data-path="${file}"] .workspace-git-check')`
    const commitButton = `document.querySelector('.workspace-commit-button')`
    const headBox = `document.querySelector('.workspace-uncommitted-head .workspace-git-check')`
    const setMessage = text => js(`(() => {
      const area = document.querySelector('textarea[aria-label="커밋 메시지"]')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, ${JSON.stringify(text)})
      area.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    check('the list shows the new and the other changed file, nothing ticked, the commit button off', await until(`
      !!${box('src/new.txt')} && !!${box('README.md')} && !!${box('src/app.txt')} &&
      [...document.querySelectorAll('.workspace-uncommitted .workspace-git-check')].every(b => !b.checked) && ${commitButton}?.disabled === true
    `, 10000), await js(`document.querySelector('.workspace-changes')?.textContent ?? null`))
    check('a new file uses the untracked mark', await js(`
      document.querySelector('.workspace-git-file[data-path="src/new.txt"] .workspace-git-mark')?.textContent === '?'
    `))
    await js(`${box('src/app.txt')}.click(); ${box('src/new.txt')}.click()`)
    check('ticking every file of a folder ticks the folder, and the whole list is partly ticked', await until(`
      document.querySelector('.workspace-git-folder[data-path="src"] .workspace-git-check')?.checked === true && ${headBox}?.indeterminate === true
    `, 5000))
    check('without a message the button stays off and the field tells the user what to do', await until(`(() => {
      const message = document.querySelector('.workspace-commit-message')
      const hint = document.getElementById(message?.getAttribute('aria-describedby'))
      return ${commitButton}?.disabled === true && ${commitButton}.textContent.includes('선택한 2개 파일 커밋') &&
        hint?.textContent === '커밋 메시지를 입력하세요' && hint.getBoundingClientRect().height > 0
    })()`, 5000))

    // A pre-commit hook that refuses: no commit, Git's words under the button, the files still listed
    const hookFile = path.join(repo, '.git', 'hooks', 'pre-commit')
    fs.writeFileSync(hookFile, '#!/bin/sh\necho "lint failed: panel hook" >&2\nexit 1\n')
    fs.chmodSync(hookFile, 0o755)
    await setMessage('Commit from the panel\n\nPicked in the changes tab')
    check('typing a message enables commit and removes the hint', await until(`
      ${commitButton}?.disabled === false && !document.querySelector('.workspace-commit-hint')
    `, 5000))
    await js(`${commitButton}.click()`)
    check('a refusing hook shows its output and commits nothing', await until(`
      (document.querySelector('.workspace-commit-error')?.textContent || '').includes('lint failed: panel hook')
    `, 20000), await js(`document.querySelector('.workspace-commit-box')?.textContent ?? null`))
    check('the new file is untracked again after the refused commit', git('status', '--porcelain', '--untracked-files=all').includes('?? src/new.txt'))
    fs.rmSync(hookFile)

    await js(`${commitButton}.click()`)
    check('committing leaves only the file not ticked in the list', await until(`
      !${box('src/app.txt')} && !${box('src/new.txt')} && !!${box('README.md')} &&
      document.querySelector('textarea[aria-label="커밋 메시지"]')?.value === '' && !document.querySelector('.workspace-commit-error')
    `, 20000), await js(`document.querySelector('.workspace-changes')?.textContent ?? null`))
    check('Git has the commit with the ticked files only', git('log', '-1', '--format=%B').trim() === 'Commit from the panel\n\nPicked in the changes tab' &&
      git('show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort().join(',') === 'src/app.txt,src/new.txt' &&
      git('status', '--porcelain').trim() === 'M README.md', git('status', '--porcelain'))
    check('a toast says it was committed', await until(`[...document.querySelectorAll('.toast')].some(t => t.textContent.includes('커밋했습니다'))`, 5000))
    await driver.shot('local-workspace-files-committed')
    check('the window cannot commit a file outside the change list', await js(`window.electronAPI.workspaceGitCommit(
      ${JSON.stringify(repo)}, ['README.md', 'mockups/assets/page.css'], 'sneak').then(r => !r.success && r.error.includes('목록'))`))

    // ---- Git 기록 tab: search and a commit's files ----
    await js(`document.querySelector('#workspace-tab-git').click()`)
    check('the history tab has no change list and starts with the new commit', await until(`
      !document.querySelector('.workspace-uncommitted') && document.querySelector('.workspace-commit-subject')?.textContent === 'Commit from the panel'
    `, 15000))
    const commit = `[...document.querySelectorAll('.workspace-git-detail')].find(b => b.textContent.includes('Add a second line'))`
    check('an older commit is outside the initial log', await until(`document.querySelectorAll('.workspace-git-list .workspace-git-detail').length === 100 && !${commit}`))
    await setSearch('Git 이력 검색', '[second]')
    check('Git search finds older commits by literal text in the message body', await until(`!!${commit} && document.querySelectorAll('.workspace-git-list .workspace-git-detail').length === 1`))
    await setSearch('Git 이력 검색', 'FILES TEST')
    check('Git search finds commits by author', await until(`!!${commit} && document.querySelectorAll('.workspace-git-list .workspace-git-detail').length === 2`))
    await setSearch('Git 이력 검색', oldCommit.slice(0, 9).toUpperCase())
    check('Git search finds a commit by abbreviated hash', await until(`!!${commit} && document.querySelectorAll('.workspace-git-list .workspace-git-detail').length === 1`))
    await js(`${commit}.click()`)
    const commitFile = `[...document.querySelectorAll('.workspace-git-files.is-commit .workspace-git-file-toggle')].find(b => b.textContent.includes('app.txt'))`
    check('opening a commit lists the files it changed', await until(`!!${commitFile}`, 8000))
    await js(`${commitFile}.click()`)
    check('a commit file shows its diff', await until(`[...document.querySelectorAll('.workspace-git-files.is-commit .workspace-diff-line.is-add')].some(l => l.textContent.trim() === '+two')`, 8000))
    await clearSearch()
    check('clearing Git search restores the commit graph', await until(`!!document.querySelector('.workspace-git-graph') && !${commit}`))

    const remoteStatus = `document.querySelector('.workspace-upstream')`
    const refreshRemote = () => js(`document.querySelector('.workspace-upstream-refresh').click()`)
    const currentRow = `document.querySelector('.workspace-git-commit[data-current="true"]')`
    const remoteRow = `document.querySelector('.workspace-git-commit[data-remote-tip="true"]')`
    check('the history identifies HEAD and explains when there is no tracking branch', await until(`
      ${remoteStatus}?.textContent.includes('원격 추적 브랜치 없음') &&
      ${currentRow}?.querySelector('.workspace-commit-position')?.textContent === '내 위치'
    `))
    const localHead = git('rev-parse', 'HEAD').trim()
    const localStatus = git('status', '--porcelain')
    const remote = path.join(process.env.E2E_PROFILE, 'files remote.git')
    git('init', '--bare', '-b', 'main', remote)
    git('remote', 'add', 'origin', remote)
    git('config', 'branch.main.remote', 'origin')
    git('config', 'branch.main.merge', 'refs/heads/main')
    await refreshPanel()
    check('an unfetched upstream is distinct from matching histories', await until(`
      ${remoteStatus}?.textContent.includes('원격 추적 정보 없음') && ${remoteStatus}.textContent.includes('origin/main')
    `))
    const remoteHead = git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD^', '-m', 'Remote-only commit').trim()
    const remoteTip = git('commit-tree', 'HEAD^{tree}', '-p', remoteHead, '-m', 'Remote tip').trim()
    git('push', remote, `${remoteTip}:refs/heads/main`, `${remoteHead}:refs/heads/other`)
    await refreshRemote()
    const incoming = `[...document.querySelectorAll('.workspace-git-commit[data-direction="incoming"]')]
      .find(row => row.querySelector('.workspace-commit-subject')?.textContent === 'Remote-only commit')`
    check('refresh fetches and shows both sides of a diverged branch in the default graph', await until(`
      ${remoteStatus}?.querySelector('[data-direction="incoming"]')?.textContent === '받을 커밋 2개' &&
      ${remoteStatus}?.querySelector('[data-direction="outgoing"]')?.textContent === '보낼 커밋 1개' &&
      !!${remoteStatus}?.querySelector('time') &&
      ${currentRow}?.querySelector('.workspace-commit-subject')?.textContent === 'Commit from the panel' &&
      ${remoteRow}?.querySelector('.workspace-commit-subject')?.textContent === 'Remote tip' &&
      (${incoming})?.querySelector('.workspace-commit-position')?.textContent === '받을 커밋' &&
      ${currentRow}.querySelector('.workspace-git-graph').getAttribute('viewBox') !== '0 0 20 44'
    `, 15000), await js(`${remoteStatus}?.textContent`))
    check('remote refresh leaves HEAD, the worktree and unrelated tracking refs alone',
      git('rev-parse', 'HEAD').trim() === localHead && git('status', '--porcelain') === localStatus &&
      git('for-each-ref', '--format=%(refname)', 'refs/remotes').trim() === 'refs/remotes/origin/main')
    await js(`(${incoming}).querySelector('.workspace-git-detail').click()`)
    check('an incoming commit opens its changed files', await until(`
      (${incoming})?.querySelector('.workspace-git-commit-files')?.textContent.includes('new.txt')
    `))
    await driver.shot('local-workspace-git-upstream')
    git('update-ref', 'refs/remotes/origin/main', localHead)
    await refreshPanel()
    check('matching tips share a row and still show the history graph', await until(`
      ${remoteStatus}?.querySelector('[data-direction="incoming"]')?.textContent === '받을 커밋 0개' &&
      ${remoteStatus}?.querySelector('[data-direction="outgoing"]')?.textContent === '보낼 커밋 0개' &&
      ${currentRow} === ${remoteRow} && ${currentRow}?.textContent.includes('내 위치') && ${currentRow}.textContent.includes('원격 최신') &&
      !!${currentRow}?.querySelector('.workspace-git-graph')
    `))
    git('update-ref', 'refs/remotes/origin/main', oldCommit)
    await refreshPanel()
    check('a branch tip outside the recent log still has a labelled row', await until(`
      ${remoteRow}?.querySelector('.workspace-commit-subject')?.textContent === 'Add a second line' &&
      ${remoteRow}.dataset.historyGap === 'true' && !${remoteStatus}.querySelector('time')
    `))

    // ---- Folders main does not know are refused ----
    const outside = JSON.stringify(os.tmpdir())
    const refused = await js(`Promise.all([
      window.electronAPI.workspaceDirectoryList(${outside}),
      window.electronAPI.workspaceDirectorySearch(${outside}, 'app'),
      window.electronAPI.workspaceGitSearch(${outside}, 'app'),
      window.electronAPI.workspaceGitFetchUpstream(${outside}),
      window.electronAPI.localFileOpen(${JSON.stringify(repo)}, '../outside.txt', 'edit'),
      window.electronAPI.browserReviewOpenWorkspace(${outside}, 'outside.html'),
      window.electronAPI.browserReviewOpenWorkspace(${JSON.stringify(repo)}, '../outside.html'),
      window.electronAPI.browserReviewOpenWorkspace(${JSON.stringify(repo)}, 'README.md'),
      window.electronAPI.workspaceGitDiff(${JSON.stringify(repo)}, 'src/app.txt', 'HEAD; whoami'),
      window.electronAPI.workspaceGitCommit(${outside}, ['app.txt'], 'outside'),
      window.electronAPI.workspaceGitCommit(${JSON.stringify(repo)}, ['../outside.txt'], 'outside')
    ]).then(results => results.map(r => r.success))`)
    check('unapproved workspace paths, non-web files, a bad commit hash and commits outside are refused', refused.length === 11 && refused.every(result => result === false), JSON.stringify(refused))
    await driver.shot('local-workspace-files')
  } finally {
    driver.close()
  }
  finish()
})().catch(error => { console.error(error); process.exit(1) })
