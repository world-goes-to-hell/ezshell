const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { connect, createChecks, openLocalAgent, pageProblems, sleep, unlock } = require('../support/driver')
const { callAgentTool } = require('../support/callAgentTool')

const { check, finish } = createChecks()
const fixtureUser = 'test-user'
const fixturePassword = 'fixture-password-141'
const fixtureCode = '246810'
const fixturePrivateText = 'protected code for test'
const readyText = '테스트 로그인 완료'
const quote = JSON.stringify
const tool = callAgentTool.bind(null, 'codex-1')

async function serve(host) {
  const redirects = new Map()
  const documents = new Map()
  const statuses = new Map()
  const delays = new Map()
  const visits = new Set()
  const server = http.createServer((request, response) => {
    visits.add(request.url)
    const target = redirects.get(request.url)
    if (target) {
      response.writeHead(302, { Location: target })
      response.end()
      return
    }
    const sendDocument = () => {
      response.writeHead(statuses.get(request.url) ?? 200, { 'Content-Type': 'text/html; charset=utf-8' })
      response.end(documents.get(request.url) ?? `<!doctype html><html lang="ko"><meta charset="utf-8"><title>브라우저 에이전트 시험</title>
      <h1>시험 로그인</h1>
      <form id="login">
        <label>사용자 이름 <input name="username" autocomplete="username"></label>
        <label>비밀번호 <input name="password" type="password" autocomplete="current-password"></label>
        <button>로그인</button>
      </form><p id="result" role="status"></p>
      <label>메모 <textarea>기존 메모</textarea></label>
      <label>상태 <select><option>진행 중</option><option>완료</option></select></label>
      <label id="native-code-label">인증 코드 <input autocomplete="one-time-code" value="${fixtureCode}"></label>
      <button type="button" aria-labelledby="native-code-label"></button>
      <div role="textbox" aria-labelledby="private-code" autocomplete="one-time-code" contenteditable><span id="private-code">${fixturePrivateText}</span></div>
      <button type="button" aria-labelledby="private-code"></button>
      <script>
        document.querySelector('form').addEventListener('submit', event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const accepted = data.get('username') === ${quote(fixtureUser)} && data.get('password') === ${quote(fixturePassword)};
          setTimeout(() => { document.querySelector('#result').textContent = accepted ? ${quote(readyText)} : '입력 오류'; }, 1200);
        });
      </script></html>`)
    }
    if (delays.has(request.url)) setTimeout(sendDocument, delays.get(request.url))
    else sendDocument()
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, host, resolve)
  })
  return { server, origin: `http://${host}:${server.address().port}`, redirects, documents, statuses, delays, visits }
}

function elementRef(tree, role, label) {
  const line = tree.split('\n').find(row => row.trimStart().startsWith(`${role} ${quote(label)}`))
  const ref = line?.match(/\[(e\d+)\]/)?.[1]
  if (!ref) throw new Error(`Missing ${role} ${label} in the compact browser snapshot`)
  return ref
}

async function exerciseBrowserBatch(local, outside, main) {
  const login = '/batch-sign-in'
  const menu = '/batch-menu'
  const form = '/batch-form'
  const complete = '/batch-complete'
  const tours = Array.from({ length: 8 }, (_, index) => '/batch-tour-' + (index + 1))
  local.documents.set(login, `<!doctype html><meta charset="utf-8"><title>Batch login</title>
    <form onsubmit="event.preventDefault();location.href='${menu}'"><label>User name <input required></label>
      <label>Secret phrase <input required type="password"></label><button>Sign in</button></form>`)
  local.documents.set(menu, `<!doctype html><meta charset="utf-8"><title>Batch menu</title>
    <nav><a href="${form}">Open request form</a></nav>`)
  local.documents.set(form, `<!doctype html><meta charset="utf-8"><title>Batch form</title>
    <form onsubmit="event.preventDefault();location.href='${complete}'"><label>Note <textarea required></textarea></label>
      <label>Priority <select><option value="">Pick</option><option value="soon">This week</option></select></label>
      <button>Submit request</button></form>`)
  local.documents.set(complete, `<!doctype html><meta charset="utf-8"><title>Batch complete</title>
    <h1>Request received</h1><button id="stable-ref">Stay put</button>
    <a download="batch-result.csv" href="data:text/csv,Item%2CQuantity">Download spreadsheet</a>
    <button>Repeated choice</button><button onclick="this.textContent='Second chosen'">Repeated choice</button>
    <div id="protected-batch" autocomplete="one-time-code"><button>Private batch action</button></div>
    <a href="${outside.origin}/public?secret=never-print#hidden">External resources</a>
    <nav>${tours.map((route, index) => `<a href="${route}?query=fixture#anchor">Tour ${index + 1}</a>`).join('')}
      <a href="#details">Page anchor</a><a href="${complete}?private=anchor#details">Explicit page anchor</a>
      <a hidden href="/do-not-visit">Hidden link</a><div autocomplete="one-time-code"><a href="/sensitive-tour">Private link</a></div>
    </nav>`)
  for (const [index, route] of tours.entries()) {
    local.documents.set(route + '?query=fixture', `<!doctype html><meta charset="utf-8"><title>Tour ${index + 1}</title>
      <h1>Shared navigation</h1><h2>Tour heading ${index + 1}</h2>
      <button onclick="this.textContent='Page updated'">Stay put</button><ul><li>One item</li></ul>
      <script>fetch('/batch-shared-404')</script>
      ${index === 2 ? `<ul id="async-results"></ul><script>
        fetch('/batch-delayed-data').then(r => r.text()).then(items => {
          document.querySelector('#async-results').innerHTML = items
        })
      </script>` : ''}
      ${index === 1 ? '<img src="/batch-missing-image"><ul></ul><table><tr><td>Row</td></tr></table><p>Loading...</p><script>console.error("private console text")</script>' : ''}`)
  }
  local.statuses.set('/batch-missing-image', 404)
  local.statuses.set('/batch-shared-404', 404)
  local.documents.set('/batch-delayed-data', '<li>Results</li><li>Loaded</li>')
  local.delays.set('/batch-delayed-data', 800)
  local.statuses.set('/batch-not-found', 404)
  local.documents.set('/batch-not-found', '<!doctype html><title>Missing tour</title><h1>Missing</h1>')
  local.redirects.set(tours[5] + '?query=fixture', '/batch-tour-redirected?private=secret')
  local.documents.set('/batch-tour-redirected?private=secret', '<!doctype html><title>Redirected tour</title><h2>Destination</h2>')

  const { tabId } = await tool('browser_open', { url: local.origin + login })
  const run = steps => tool('browser_do', { tabId, steps })
  try {
    const began = performance.now()
    const batch = await run([
      { type: 'fill', locator: { label: 'User name' }, text: fixtureUser },
      { type: 'fill', locator: { label: 'Secret phrase' }, text: fixturePassword },
      { type: 'click', locator: { text: 'Sign in' } },
      { type: 'expect', url: menu },
      { type: 'click', locator: { role: 'link', name: 'Open request', exact: false } },
      { type: 'wait', locator: { role: 'button', name: 'Submit request' } },
      { type: 'type', locator: { label: 'Note' }, text: 'Batch test' },
      { type: 'select', locator: { label: 'Priority' }, value: 'This week' },
      { type: 'click', locator: { role: 'button', name: 'Submit request' } },
      { type: 'expect', role: 'heading', name: 'Request received' },
      { type: 'expect', text: 'Sign in', not: true }
    ])
    check('locator steps sign in, open the menu and submit a form without a preliminary read',
      batch.done === 11 && !batch.tree && !JSON.stringify(batch).includes(fixturePassword),
      `1 call, ${Math.round(performance.now() - began)} ms${batch.error ? ', ' + batch.error : ''}`)
    const failed = await run([{ type: 'expect', text: 'Expected contents are absent', timeoutMs: 200 },
      { type: 'click', locator: { role: 'button', name: 'Stay put' } }])
    check('a failed expect stops subsequent steps and includes a redacted interactive snapshot',
      failed.failedAt === 0 && failed.done === 0 && failed.tree?.includes('button "Stay put"') && !failed.tree.includes('Private batch action'))
    const ambiguous = await run([{ type: 'click', locator: { role: 'button', name: 'Repeated choice' } }])
    check('a non-unique locator reports public candidates without choosing one', ambiguous.failedAt === 0 &&
      ambiguous.error?.includes('2개') && ambiguous.error.includes('button "Repeated choice"'))
    const nth = await run([{ type: 'click', locator: { role: 'button', name: 'Repeated choice', nth: 2 } },
      { type: 'expect', text: 'Second chosen' }])
    check('a one-based nth locator can select the intended repeated control', nth.done === 2)
    const download = await run([{ type: 'click', locator: { role: 'link', name: 'Download spreadsheet' } }])
    check('a blocked download includes the filename in the tool and shows an app notification',
      download.done === 1 && download.downloads?.[0]?.status === 'blocked' && download.downloads[0].filename === 'batch-result.csv' &&
      await main.until(`[...document.querySelectorAll('.toast[data-browser-overlay] .toast-title')].some(item =>
        item.textContent.includes('다운로드가 차단되었습니다') && item.parentElement.textContent.includes('batch-result.csv'))`))

    const initial = await tool('browser_snapshot', { tabId })
    const stay = elementRef(initial.tree, 'button', 'Stay put')
    check('link rows expose the path and optionally origin, without query or fragment',
      initial.tree.includes('href="/batch-tour-1"') && initial.tree.includes(`href="${outside.origin}/public"`) &&
      !/never-print|query=fixture|#anchor/.test(initial.tree))
    await tool('browser_snapshot', { tabId, selector: 'nav', interactive: true })
    const clicked = await run([{ type: 'click', ref: stay }])
    const latest = await tool('browser_snapshot', { tabId })
    check('a surviving node keeps its ref through scoped and full reads',
      clicked.done === 1 && elementRef(latest.tree, 'button', 'Stay put') === stay)
    const removed = await connect(target => target.url === local.origin + complete, { focus: false })
    try {
      await removed.js("document.querySelector('#protected-batch').append(document.querySelector('#stable-ref'))")
      check('a live ref cannot act after the element moves under protection',
        (await run([{ type: 'click', ref: stay }])).failedAt === 0)
      await removed.js("document.querySelector('#stable-ref').remove()")
    } finally { removed.close() }
    await tool('browser_snapshot', { tabId })
    check('a removed node invalidates its ref', (await run([{ type: 'click', ref: stay }])).failedAt === 0)

    const tourStart = performance.now()
    const toured = await tool('browser_survey', { tabId, links: { within: 'nav', max: 5 } })
    const elapsed = Math.round(performance.now() - tourStart)
    check('survey reports health anomalies and returns common headings and HTTP errors once', toured.pages?.length === 5 &&
      toured.common?.headings?.includes('Shared navigation') && toured.common.httpErrors === 1 &&
      !toured.pages.some(page => page.headings?.includes('Shared navigation')) && toured.pages[0].httpErrors === undefined &&
      toured.pages[1].headings?.includes('Tour heading 2') && toured.pages[1].brokenImages === 1 && toured.pages[1].emptyLists === 1 &&
      toured.pages[1].rows === 1 && toured.pages[1].httpErrors === 2 && toured.pages[1].consoleErrors >= 1 &&
      !/query=fixture|private=secret|private console text/.test(JSON.stringify(toured)) &&
      !local.visits.has('/do-not-visit') && !local.visits.has('/sensitive-tour') && !local.visits.has(complete + '?private=anchor'),
      `1 call, ${elapsed} ms, ${Buffer.byteLength(JSON.stringify(toured))} UTF-8 bytes`)
    check('survey waits for a pending fetch and reports when a loading indicator times out',
      toured.pages[2]?.items === 3 && toured.pages[2].emptyLists === 0 && !toured.pages[2].loading &&
      toured.pages[1]?.loading && toured.pages[1].waitedMs >= 4800)
    const rest = await tool('browser_survey', { tabId, links: { within: 'nav', max: 5, offset: toured.nextOffset } })
    check('links pagination resumes the source collection after the displayed tab has moved',
      toured.skipped === 3 && toured.nextOffset === 5 && rest.skipped === 0 && rest.pages?.length === 3 &&
      rest.pages[0].redirectedFrom === local.origin + tours[5] && rest.pages[0].url === local.origin + '/batch-tour-redirected')
    const listed = await tool('browser_survey', { tabId, urls: [local.origin + '/batch-not-found', local.origin + tours[0] + '?query=fixture'] })
    check('survey accepts an address list and records HTTP status for error pages',
      listed.pages?.length === 2 && listed.pages[0].status === 404 && listed.pages[1].status === 200)
    await tool('browser_snapshot', { tabId })
    const navigated = await run([{ type: 'navigate', url: local.origin + tours[2] + '?query=fixture' },
      { type: 'click', locator: { role: 'button', name: 'Stay put' } }, { type: 'snapshot', interactive: true }])
    check('navigation returns a page summary and only the changes that follow arrival, plus the requested tree',
      navigated.page?.title === 'Tour 3' && navigated.page.url === local.origin + tours[2] &&
      navigated.diff.includes('Page updated') && !/^\+.*Shared navigation/m.test(navigated.diff) &&
      navigated.tree?.includes('button "Page updated"'))
  } finally {
    await main.js(`window.electronAPI.browserReviewClose(${quote(tabId)})`)
    if (!await main.until(`window.electronAPI.browserReviewState(${quote(tabId)}).then(state => !state?.group)`)) {
      throw new Error('Browser batch fixture did not close')
    }
  }
}

async function captureLivePage(main, page, viewport, name = 'browser-agent-live-page') {
  const { result: appImage } = await main.send('Page.captureScreenshot', { format: 'png' })
  const { result: pageImage } = await page.send('Page.captureScreenshot', { format: 'png' })
  // The two WebContents have separate screenshots even though Electron layers them in the same window.
  const capture = await main.js(`(async () => {
    const decode = data => createImageBitmap(new Blob([Uint8Array.from(atob(data), ch => ch.charCodeAt(0))], { type: 'image/png' }))
    const [app, page] = await Promise.all([decode(${quote(appImage.data)}), decode(${quote(pageImage.data)})])
    const canvas = new OffscreenCanvas(app.width, app.height)
    const ctx = canvas.getContext('2d')
    const bounds = ${viewport}.getBoundingClientRect()
    const scale = app.width / innerWidth
    ctx.drawImage(app, 0, 0)
    ctx.drawImage(page, bounds.x * scale, bounds.y * scale, bounds.width * scale, bounds.height * scale)
    const pixel = [...ctx.getImageData((bounds.x + 28) * scale, (bounds.y + 28) * scale, 1, 1).data]
    const png = await canvas.convertToBlob()
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result.split(',')[1])
      reader.onerror = reject
      reader.readAsDataURL(png)
    })
    return { pixel, data }
  })()`)
  if (process.env.E2E_OUT) fs.writeFileSync(path.join(process.env.E2E_OUT, `${name}.png`), Buffer.from(capture.data, 'base64'))
  return capture.pixel
}

async function run() {
  if (process.env.E2E_APP || process.platform !== 'win32') {
    console.log('SKIP browser agent needs the Windows agent fixture')
    return
  }
  const local = await serve('127.0.0.1')
  let outside
  let redirectEnd
  let main
  let page
  let livePage
  let helpView
  try {
    outside = await serve('127.0.0.2') // A private fixture origin outside the three automatic exceptions.
    redirectEnd = await serve('127.0.0.2') // A different port is a different origin.
    main = await connect()
    const { js, send, until } = main
    const modal = `document.querySelector('.browser-agent-permission[role="alertdialog"]')`
    const tab = tabId => `document.querySelector('[data-tab-id="${tabId}"]')`
    const root = tabId => `document.querySelector('[data-browser-tab-id="${tabId}"]')`
    const workIndicator = tabId => `${tab(tabId)}?.querySelector('.browser-tab-work-indicator')`
    const menuItem = label => `[...document.querySelectorAll('.tab-context-menu [role="menuitem"]')].find(item => item.textContent.trim() === ${quote(label)})`
    const requireState = async expression => { if (!await until(expression)) throw new Error(`Timed out: ${expression}`) }
    const choosePermission = async (label, origin) => {
      await requireState(`${modal}?.querySelector('code')?.textContent === ${quote(origin)}`)
      const button = `[...${modal}.querySelectorAll('button')].find(button => button.textContent === ${quote(label)})`
      await main.click(...await main.center(button))
      await requireState(`${modal}?.querySelector('code')?.textContent !== ${quote(origin)}`)
    }
    const openContext = async tabId => {
      await js(`${tab(tabId)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 360, clientY: 55 }))`)
      await requireState(`!!${menuItem('탭 닫기')}`)
    }

    await unlock(main)
    await openLocalAgent(main, 'codex', process.env.E2E_PROFILE)
    await requireState(`window.electronAPI.agentMessagesSnapshot().then(state => state.agents.some(agent => agent.id === 'codex-1' && agent.mcpConnected))`)
    await requireState(`!!document.querySelector('.terminal-tab.active')?.dataset.tabId`)
    const firstAgentTabId = await js(`document.querySelector('.terminal-tab.active').dataset.tabId`)
    await tool('set_role', { role: '개발D' })

    local.documents.set('/group-primary', `<!doctype html><title>Group start</title>
      <a href="/group-popup" target="_blank">Local popup</a>
      <button onclick="window.open('/group-window-open')">Script popup</button>
      <a href="${outside.origin}/group-consent" target="_blank">External popup</a>`)
    local.documents.set('/group-popup', '<!doctype html><title>Hidden popup</title><button onclick="this.textContent=\'Updated\'">Update</button>')
    const primary = await tool('browser_open', { url: local.origin + '/group-primary' })
    await requireState(`${tab(primary.tabId)}?.classList.contains('active')`)
    const group = `window.electronAPI.browserReviewState(${quote(primary.tabId)}).then(state => state?.group)`
    const groupClick = async (role, label) => {
      const { tree } = await tool('browser_snapshot', { tabId: primary.tabId, interactive: true })
      const result = await tool('browser_do', { tabId: primary.tabId, steps: [{ type: 'click', ref: elementRef(tree, role, label) }] })
      if (result.done !== 1) throw new Error(`${label}: ${result.error}`)
    }
    await groupClick('link', 'Local popup')
    await requireState(`${group}.then(group => group?.pages.some(page => page.title === 'Hidden popup'))`)
    const popup = (await tool('browser_tabs')).tabs.find(page => page.url?.endsWith('/group-popup'))
    check('a popup joins its opener group without opening an app tab', popup?.groupId === primary.groupId &&
      popup.primary === false && popup.openedBy === 'popup' && await js(`!${tab(popup.tabId)}`))
    const popupMember = { tabId: primary.tabId, pageId: popup.tabId }
    const firstThumbnail = await js(`window.electronAPI.browserAgentGroupThumbnail(${quote(popupMember)})`)
    check('a popup can provide its thumbnail before selection or further work', firstThumbnail?.mimeType === 'image/jpeg' &&
      firstThumbnail.data.length > 0)
    const hidden = await tool('browser_snapshot', { tabId: popup.tabId, interactive: true })
    const changed = await tool('browser_do', { tabId: popup.tabId, steps: [{ type: 'click', ref: elementRef(hidden.tree, 'button', 'Update') }] })
    const hiddenImage = await tool('browser_screenshot', { tabId: popup.tabId, annotated: true })
    check('a hidden extra page can be read, clicked and captured before selection', changed.done === 1 && changed.diff.includes('Updated') &&
      hiddenImage.some(item => item.type === 'image') && await js(`${group}.then(group => group.activePageId === ${quote(primary.tabId)})`))
    const extra = `${root(primary.tabId)}?.querySelector('.browser-extra-tabs')`
    const card = pageId => `${extra}?.querySelector('[data-page-id="${pageId}"]')`
    check('the added page gets a right-side card with its title and origin', await until(`
      ${card(popup.tabId)}?.textContent.includes('Hidden popup') && ${card(popup.tabId)}.textContent.includes(${quote(local.origin)}) &&
      ${extra}.getBoundingClientRect().left >= ${root(primary.tabId)}.querySelector('.browser-review-viewport').getBoundingClientRect().right`))
    check('the card paints the background page thumbnail without first selecting that page', await until(`
      ${card(popup.tabId)}.querySelector('img')?.naturalWidth > 0`))
    const divider = `${root(primary.tabId)}.querySelector('.browser-extra-tabs-divider')`
    const [dividerX, dividerY] = await main.center(divider)
    const oldWidth = await js(`${extra}.clientWidth`)
    await main.move(dividerX, dividerY)
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dividerX, y: dividerY, button: 'left', buttons: 1, clickCount: 1 })
    const dragging = await until(`${divider}.dataset.state === 'resizing'`, 2000)
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dividerX - 10, y: dividerY, buttons: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dividerX - 100, y: dividerY, buttons: 1 })
    const wider = dragging && await until(`${extra}.clientWidth > ${oldWidth}`, 2000)
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dividerX - 100, y: dividerY, button: 'left', buttons: 0, clickCount: 1 })
    check('dragging the column divider gives the cards more room', wider, await js(`
      JSON.stringify({ before: ${oldWidth}, after: ${extra}.clientWidth, size: ${divider}.getAttribute('aria-valuenow'),
        dragging: ${dragging}, hit: document.elementFromPoint(${dividerX}, ${dividerY})?.className })`))
    await js(`${root(primary.tabId)}.style.width = '300px'`)
    const narrowWidth = await js(`${extra}.clientWidth`)
    await js(`${divider}.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`)
    check('the column can also shrink in a narrow pane', await until(`${extra}.clientWidth < ${narrowWidth}`))
    await js(`${root(primary.tabId)}.style.removeProperty('width')`)
    await js(`${extra}.querySelector('[aria-label="추가 탭 접기"]').click()`)
    check('collapsing the column gives the workspace back to the page', await until(`
      ${extra}.classList.contains('is-collapsed') && !${card(popup.tabId)} && ${extra}.clientWidth < ${oldWidth}`))
    await js(`${extra}.querySelector('[aria-label="추가 탭 펼치기"]').click()`)
    await requireState(`!!${card(popup.tabId)}`)
    await main.shot('browser-agent-extra-tabs')
    await js(`${card(popup.tabId)}.querySelector('.browser-extra-tab-select').click()`)
    check('selecting a card moves it to the main viewport and shows the original page in the column', await until(`
      (async () => (await ${group}).activePageId === ${quote(popup.tabId)} && !!${card(primary.tabId)})()`))
    await js(`${card(primary.tabId)}.querySelector('.browser-extra-tab-select').click()`)
    await requireState(`${group}.then(group => group.activePageId === ${quote(primary.tabId)})`)
    await groupClick('button', 'Script popup')
    await requireState(`${group}.then(group => group?.pages.filter(page => page.openedBy === 'popup').length === 2)`)
    check('window.open also creates a grouped page', local.visits.has('/group-window-open'))
    await groupClick('link', 'External popup')
    await requireState(`${modal}?.querySelector('code')?.textContent === ${quote(outside.origin)}`)
    check('an external popup sends no request while permission is pending', !outside.visits.has('/group-consent'))
    await choosePermission('거부', outside.origin)
    check('denying an external popup leaves no extra page and sends no request', !outside.visits.has('/group-consent') &&
      await js(`${group}.then(group => group.pages.length === 3)`))

    await openLocalAgent(main, 'codex', process.env.E2E_PROFILE)
    await requireState(`window.electronAPI.agentMessagesSnapshot().then(state => state.agents.some(agent => agent.id === 'codex-2' && agent.mcpConnected))`)
    const otherTool = callAgentTool.bind(null, 'codex-2')
    const working = tool('browser_do', { tabId: primary.tabId, steps: [{ type: 'wait', text: 'never-shown', timeoutMs: 3500 }] })
    try {
      await requireState(`${group}.then(group => group?.pages.some(page => page.primary && page.agentControl?.busy))`)
      const other = await otherTool('browser_open', { url: local.origin + '/group-other' })
      const theirs = (await otherTool('browser_tabs')).tabs
      await working
      const ours = (await tool('browser_tabs')).tabs
      const foreign = await otherTool('browser_snapshot', { tabId: primary.tabId }, true)
      await requireState(`!!${tab(other.tabId)}`)
      check('another agent opens a separate app tab during active work', other.groupId !== primary.groupId &&
        other.primary === true && theirs.length === 1 && theirs[0].tabId === other.tabId && !ours.some(page => page.tabId === other.tabId) &&
        !!foreign.error)
      const member = popupMember
      const wrongGroup = { tabId: other.tabId, pageId: popup.tabId }
      check('group IPC rejects a page belonging to a different group', await js(`(async () => {
        const api = window.electronAPI
        return !(await api.browserAgentGroupSelect(${quote(wrongGroup)})).success &&
          !(await api.browserAgentGroupClose(${quote(wrongGroup)})).success &&
          await api.browserAgentGroupThumbnail(${quote(wrongGroup)}) === null
      })()`))
      const thumbnail = await js(`window.electronAPI.browserAgentGroupThumbnail(${quote(member)})`)
      check('the main window can request a small thumbnail for a grouped page', thumbnail?.mimeType === 'image/jpeg' && thumbnail.data.length > 0)
      check('the main window can display and close an additional page', await js(`(async () => {
        const api = window.electronAPI
        if (!(await api.browserAgentGroupSelect(${quote(member)})).success) return false
        if ((await api.browserReviewState(${quote(primary.tabId)})).group.activePageId !== ${quote(popup.tabId)}) return false
        if (!(await api.browserAgentGroupClose(${quote(member)})).success) return false
        return (await api.browserReviewState(${quote(primary.tabId)})).group.activePageId === ${quote(primary.tabId)}
      })()`))
      await js(`window.electronAPI.browserReviewClose(${quote(other.tabId)})`)
    } finally {
      await working
    }
    await js(`${tab(primary.tabId)}.click()`)
    const lastCard = `${extra}?.querySelector('.browser-extra-tab-close')`
    await requireState(`!!${lastCard}`)
    await js(`${lastCard}.click()`)
    check('closing the last additional card hides the column and restores full page width', await until(`
      !${extra} && Math.abs(${root(primary.tabId)}.querySelector('.browser-review-page').getBoundingClientRect().width - ${root(primary.tabId)}.clientWidth) <= 1`))
    await js(`window.electronAPI.browserReviewClose(${quote(primary.tabId)})`)
    await requireState(`${group}.then(group => !group)`)
    check('closing the app tab releases its hidden pages', (await tool('browser_tabs')).tabs.length === 0 &&
      (await otherTool('browser_tabs')).tabs.length === 0)

    const payload = JSON.stringify({ entries: 'sample 🙂 '.repeat(800), end: 'last entry' })
    const toolPageUrl = local.origin + '/browser-tool-readability'
    local.documents.set('/browser-tool-readability', `<!doctype html><meta charset="utf-8"><title>Browser tools</title>
      <pre id="payload">${payload}</pre>
      <label>Sort <select id="sort"><option value="recent">Newest</option><option value="old-key">Oldest first</option></select></label>
      <output>Selection pending</output>
      <label>Security field <select autocomplete="one-time-code"><option value="secret-key">Private option name</option></select></label>
      <div id="select-host"></div>
      ${'<button>Background item</button>'.repeat(130)}
      <div role="dialog" style="position:fixed;inset:60px;z-index:1;background:white"><button>Rear action</button></div>
      <div aria-modal="true" style="position:fixed;inset:80px;z-index:2;background:white"><button>Front action</button></div>
      <div role="alertdialog" hidden><button>Hidden action</button></div>
      <dialog><button>Native action</button></dialog>
      <script>
        const sort = document.querySelector('#sort')
        let inputs = 0, changes = 0
        const report = () => { document.querySelector('output').textContent = 'Selection ' + sort.value + ' ' + inputs + '/' + changes }
        sort.addEventListener('input', () => { inputs++; report() })
        sort.addEventListener('change', () => { changes++; report() })
        document.querySelector('#select-host').attachShadow({ mode: 'open' }).innerHTML =
          '<label>Shadow sort <select><option value="shadow-key">Shadow option name</option></select></label>'
      </script>`)
    const { tabId: toolPageId } = await tool('browser_open', { url: toolPageUrl })
    const scoped = options => tool('browser_snapshot', { tabId: toolPageId, ...options })
    const act = steps => tool('browser_do', { tabId: toolPageId, steps })
    const full = await scoped({})
    const textPreview = full.tree.split('\n').find(line => line.includes('StaticText') && line.includes('offset='))
    const cursor = textPreview?.match(/\(offset=(\d+)\) \[(e\d+)\]/)
    const chunkText = line => JSON.parse(line.match(/StaticText ("(?:\\.|[^"\\])*")/)[1])
    check('a long JSON row advertises continuation before the global tree limit', !!cursor && full.tree.includes('잘림'))
    if (!cursor) throw new Error('Missing text continuation ref in the compact browser snapshot')
    const readOnly = await act([{ type: 'click', ref: cursor[2] }])
    check('a continuation ref cannot click page elements', readOnly.done === 0 && Boolean(readOnly.error))
    let combined = chunkText(textPreview)
    let next = { nextRef: cursor[2], nextOffset: Number(cursor[1]) }
    for (let i = 0; next.nextRef && i < 4; i++) {
      next = await scoped({ ref: next.nextRef, offset: next.nextOffset })
      combined += chunkText(next.tree)
    }
    check('bounded continuation reconstructs the entire JSON, preserving Unicode', combined === payload && !next.nextRef)

    const readSort = () => scoped({ selector: '#sort', interactive: true })
    const select = elementRef((await readSort()).tree, 'combobox', 'Sort')
    const choices = await act([{ type: 'select', ref: select, value: 'missing' }])
    check('an unknown option suggests visible names without exposing raw keys', choices.done === 0 &&
      choices.error?.includes('Oldest first') && !choices.error.includes('old-key'))
    const byName = await act([{ type: 'select', ref: select, value: ' Oldest   first ' }])
    check('select accepts a normalized visible label and fires input and change', byName.done === 1 && byName.diff.includes('Selection old-key 1/1'))
    const newest = elementRef((await readSort()).tree, 'option', 'Newest')
    const byClick = await act([{ type: 'click', ref: newest }])
    check('clicking a native option ref chooses it and dispatches both events', byClick.done === 1 && byClick.diff.includes('Selection recent 2/2'))
    const privateSelect = await scoped({ interactive: true })
    const protectedRef = privateSelect.tree.split('\n').find(line => line.includes('combobox ••••'))?.match(/\[(e\d+)\]/)?.[1]
    const privateChoice = await act([{ type: 'select', ref: protectedRef, value: 'Private option name' }])
    check('protected select names are absent and cannot be guessed via select', !privateSelect.tree.includes('Private option name') &&
      privateChoice.done === 0 && !privateChoice.error?.includes('Private option name'))
    const dialog = await scoped({ scope: 'dialog' })
    check('dialog scope reads the front dialog behind a truncated main tree', dialog.tree.includes('Front action') &&
      !/Rear action|Hidden action|Native action|Background item/.test(dialog.tree))
    page = await connect(target => target.url === toolPageUrl, { focus: false })
    await page.js("document.querySelector('dialog').showModal()")
    const nativeDialog = await scoped({ scope: 'dialog' })
    check('dialog scope prefers a native modal in the browser top layer', nativeDialog.tree.includes('Native action') &&
      !/Rear action|Front action|Background item/.test(nativeDialog.tree))
    await page.js("document.querySelector('dialog').close()")

    const shadowRef = elementRef((await scoped({ interactive: true })).tree, 'combobox', 'Shadow sort')
    await page.js("document.querySelector('#select-host').setAttribute('autocomplete', 'one-time-code')")
    const newlyProtected = await act([{ type: 'select', ref: shadowRef, value: 'Shadow option name' }])
    await page.js("document.querySelector('#select-host').removeAttribute('autocomplete')")
    const stillProtected = await act([{ type: 'select', ref: shadowRef, value: 'missing' }])
    check('select preserves protection across a shadow host even after its metadata changes',
      newlyProtected.done === 0 && stillProtected.done === 0 && !stillProtected.error?.includes('Shadow option name'))

    const staleText = (await scoped({ selector: '#payload' })).tree.match(/\(offset=(\d+)\) \[(e\d+)\]/)
    await page.js("document.querySelector('#payload').setAttribute('autocomplete', 'one-time-code')")
    const deniedText = await tool('browser_snapshot', { tabId: toolPageId, ref: staleText[2], offset: Number(staleText[1]) }, true)
    check('a text cursor stops reading after its source moves under protection', Boolean(deniedText.error) &&
      !deniedText.error.includes('sample'))
    page.close()
    page = undefined
    await js(`window.electronAPI.browserReviewClose(${quote(toolPageId)})`)
    await requireState(`window.electronAPI.browserReviewState(${quote(toolPageId)}).then(state => !state?.group)`)

    await exerciseBrowserBatch(local, outside, main)

    const loginUrl = local.origin + '/login'
    const opened = await tool('browser_open', { url: loginUrl })
    const tabId = opened.tabId
    check('opening loopback returns a compact snapshot and bypasses the permission dialog', !!tabId && !!opened.snapshot && await js(`!${modal}`))
    await requireState(`!!${tab(tabId)} && ${root(tabId)}?.querySelector('.browser-review-page').dataset.agentControl === 'assigned'`)
    check('an idle assigned tab shows only the page title and the agent name stays in the page strip', await until(`
      !${workIndicator(tabId)} && !${tab(tabId)}.textContent.includes('개발D') &&
      ${root(tabId)}.querySelector('.browser-agent-strip').textContent.includes('개발D')`))
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
    const idleTabWidth = await js(`${tab(tabId)}.offsetWidth`)
    const { tree } = await tool('browser_snapshot', { tabId, interactive: true })
    const username = elementRef(tree, 'textbox', '사용자 이름')
    const password = elementRef(tree, 'textbox', '비밀번호')
    const submit = elementRef(tree, 'button', '로그인')
    const start = performance.now()
    const login = tool('browser_do', { tabId, steps: [
      { type: 'fill', ref: username, text: fixtureUser },
      { type: 'fill', ref: password, text: fixturePassword },
      { type: 'click', ref: submit },
      { type: 'wait', text: readyText }
    ] }).then(result => ({ result, elapsed: Math.round(performance.now() - start) }))
    check('the browser tab animates an inset gradient without taking space from the title', await until(`
      (() => {
        const light = ${workIndicator(tabId)}
        if (!light) return false
        const leading = getComputedStyle(light, '::before')
        const trailing = getComputedStyle(light, '::after')
        return light.ariaLabel === 'AI 작업 중' && ${tab(tabId)}.offsetWidth === ${idleTabWidth} &&
          leading.backgroundImage.includes('linear-gradient') && trailing.backgroundImage.includes('linear-gradient') &&
          leading.animationName === 'agent-work-breathe' && trailing.animationName === 'agent-work-breathe' &&
          leading.animationDirection === 'alternate-reverse' && trailing.animationDirection === 'alternate'
      })()`))
    const { result, elapsed } = await login
    const responseText = JSON.stringify(result)
    check('one browser_do call submits the two fields and waits for the result', result.done === 4 && responseText.includes(readyText),
      `one call, ${elapsed} ms, ${responseText.length} characters, ${Buffer.byteLength(responseText)} UTF-8 bytes, ${result.done} steps${result.error ? `, ${result.error}` : ''}`)
    check('the tab animation disappears when work finishes', await until(`!${workIndicator(tabId)}`))
    const postLogin = await tool('browser_snapshot', { tabId })
    check('the password is absent from the snapshot and the batch response', !JSON.stringify(postLogin).includes(fixturePassword)
      && JSON.stringify(postLogin).includes('••••') && !responseText.includes(fixturePassword))
    check('ordinary input, textarea, and select values appear while verification codes stay masked',
      postLogin.tree.includes(`textbox "사용자 이름" value=${quote(fixtureUser)}`) &&
      postLogin.tree.includes('textbox "메모" value="기존 메모"') &&
      postLogin.tree.includes('combobox "상태" value="진행 중"') &&
      postLogin.tree.includes('textbox "인증 코드" ••••') && !postLogin.tree.includes(fixtureCode))
    const privateWait = await tool('browser_do', { tabId, steps: [{ type: 'wait', text: fixturePrivateText, timeoutMs: 180 }] })
    const valueSelector = await tool('browser_snapshot', { tabId, selector: 'input[value="test-value"]' }, true)
    const privateScope = await tool('browser_snapshot', { tabId, selector: '#private-code' })
    check('wait and scoped reads conceal protected contenteditable text and reject attribute selectors', privateWait.done === 0 &&
      !!valueSelector.error && !postLogin.tree.includes(fixturePrivateText) && !privateScope.tree.includes(fixturePrivateText))
    const screenshot = await tool('browser_screenshot', { tabId, annotated: true })
    check('annotated capture comes back as MCP image content', screenshot.some(item => item.type === 'image' && item.mimeType.startsWith('image/') && item.data.length > 500))

    page = await connect(target => target.url === loginUrl, { focus: false })
    await page.js("(() => { const field = document.querySelector('input[name=password]'); field.type = 'text'; field.removeAttribute('autocomplete') })()")
    const revealedPassword = await tool('browser_snapshot', { tabId })
    check('a previously protected password stays masked when the page changes its type', !revealedPassword.tree.includes(fixturePassword) &&
      revealedPassword.tree.includes('textbox "비밀번호" ••••'))
    await page.js("(() => { const field = document.querySelector('input[name=password]'); field.type = 'password'; field.autocomplete = 'current-password' })()")
    await page.click(...await page.center(`document.querySelector('input[name="username"]')`))
    check('a user click pauses the agent and shows the resume button', await until(`
      ${root(tabId)}?.querySelector('.browser-review-page').dataset.agentControl === 'paused' &&
      ${root(tabId)}?.querySelector('.browser-agent-strip button')?.textContent === '다시 맡기기'`))
    const paused = await tool('browser_snapshot', { tabId }, true)
    check('the paused tab rejects agent reads until the user resumes control', paused.error?.includes('사용자가 조작 중'))
    await js(`${root(tabId)}.querySelector('.browser-agent-strip button')?.click()`)
    await requireState(`${root(tabId)}.querySelector('.browser-review-page').dataset.agentControl === 'assigned'`)
    check('the agent can read the tab again after resuming', Boolean((await tool('browser_snapshot', { tabId })).tree))

    const denied = tool('browser_do', { tabId, steps: [{ type: 'navigate', url: outside.origin + '/denied' }] }, true)
    await requireState(`${modal}?.querySelector('code')?.textContent === ${quote(outside.origin)}`)
    check('an external origin prompts on the app with the requesting agent and safe default focus', await js(`
      ${modal}.textContent.includes('개발D') && document.activeElement.textContent === '거부'`))
    await main.shot('browser-agent-permission')
    await choosePermission('거부', outside.origin)
    check('the app buttons accept pointer input over the existing page and deny the network request', !!(await denied).error &&
      !outside.visits.has('/denied'))

    local.redirects.set('/redirect-start', outside.origin + '/redirect-middle')
    outside.redirects.set('/redirect-middle', redirectEnd.origin + '/redirect-end')
    const redirected = tool('browser_open', { url: local.origin + '/redirect-start' }, true)
    await choosePermission('이번만', outside.origin)
    await choosePermission('거부', redirectEnd.origin)
    check('each redirect asks for its own origin before sending the request', !!(await redirected).error &&
      outside.visits.has('/redirect-middle') && !redirectEnd.visits.has('/redirect-end'))

    local.documents.set('/frame-navigation', `<!doctype html><title>Frame navigation</title>
      <iframe name="preview" title="Preview" src="/frame-initial"></iframe>
      <a target="preview" href="/frame-local">Local preview</a>
      <a target="preview" href="${outside.origin}/frame-external">External preview</a>
      <a target="preview" href="/frame-redirect">Redirected preview</a>`)
    local.redirects.set('/frame-redirect', outside.origin + '/frame-redirect-end')
    const frameTab = await tool('browser_open', { url: local.origin + '/frame-navigation' })
    await requireState(`${tab(frameTab.tabId)}?.classList.contains('active')`)
    const clickFrameLink = async label => {
      const { tree } = await tool('browser_snapshot', { tabId: frameTab.tabId, interactive: true })
      return tool('browser_do', { tabId: frameTab.tabId, steps: [{ type: 'click', ref: elementRef(tree, 'link', label) }] })
    }
    const localFrame = await clickFrameLink('Local preview')
    const externalFrame = await clickFrameLink('External preview')
    const redirectedFrame = await clickFrameLink('Redirected preview')
    check('controlled subframes can navigate to a permitted origin', localFrame.done === 1 &&
      local.visits.has('/frame-initial') && local.visits.has('/frame-local'))
    check('unapproved subframe links and redirects send no request to the target origin', externalFrame.done === 1 &&
      redirectedFrame.done === 1 && local.visits.has('/frame-redirect') && !outside.visits.has('/frame-external') &&
      !outside.visits.has('/frame-redirect-end') && await js(`!${modal}`))

    const allowed = tool('browser_open', { url: outside.origin + '/allowed' })
    await choosePermission('늘 허락', outside.origin)
    const outsideTab = (await allowed).tabId
    await requireState(`!!${tab(outsideTab)}`)
    check('always allow keeps the exact origin in the settings list', await js(`window.electronAPI.browserAgentOrigins().then(items => items.includes(${quote(outside.origin)}))`))
    await js(`document.querySelector('.title-bar-btn[title="설정"]').click()`)
    const settings = `document.querySelector('.settings-modal')`
    await requireState(`!!${settings}`)
    await js(`[...${settings}.querySelectorAll('[role="tab"]')].find(item => item.textContent.trim() === '브라우저')
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`)
    const originRow = `${settings}.querySelector('.browser-agent-origins li')`
    await requireState(`${originRow}?.querySelector('code')?.textContent === ${quote(outside.origin)}`)
    await js(`${originRow}.querySelector('button').click()`)
    await requireState(`!${originRow}`)
    await js(`${settings}.querySelector('.modal-close-btn').click()`)
    await requireState(`!${settings}`)
    const once = tool('browser_open', { url: outside.origin + '/once' })
    await choosePermission('이번만', outside.origin)
    check('revoking reopens the prompt and once does not repopulate the persistent list', !!(await once).tabId &&
      await js(`window.electronAPI.browserAgentOrigins().then(items => !items.includes(${quote(outside.origin)}))`))

    await js(`window.electronAPI.browserReviewOpenLink(${quote(local.origin + '/manual')}, 'internal')`)
    const active = `document.querySelector('.terminal-tab.active[data-browser-tab]')`
    await requireState(`${active}?.dataset.tabId && !${active}.querySelector('.browser-tab-work-indicator')`)
    const manualId = await js(`${active}.dataset.tabId`)
    check('the agent list excludes the user-owned tab', !JSON.stringify(await tool('browser_tabs')).includes(manualId))
    await openContext(manualId)
    await requireState(`!!${menuItem('에이전트에게 넘기기')}`)
    await js(`${menuItem('에이전트에게 넘기기')}.focus()`)
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
    await requireState(`!!${menuItem('개발D (codex-1)')}`)
    await js(`${menuItem('개발D (codex-1)')}.click()`)
    const manualPage = `${root(manualId)}.querySelector('.browser-review-page')`
    await requireState(`${manualPage}.dataset.agentControl === 'assigned'`)
    check('handoff adds the tab to the agent list', JSON.stringify(await tool('browser_tabs')).includes(manualId))
    await openContext(manualId)
    await js(`${menuItem('에이전트 조작 끝내기')}.click()`)
    await requireState(`!${manualPage}.dataset.agentControl`)
    check('ending agent control removes the tab from the agent list', !JSON.stringify(await tool('browser_tabs')).includes(manualId))

    local.documents.set('/stoppable', '<!doctype html><title>Stop fixture</title><a href="/stoppable-child" target="_blank">Open stop fixture</a>')
    local.documents.set('/stoppable-child', `<!doctype html><html lang="ko"><meta charset="utf-8"><title>Stop fixture child</title>
      <style>body{margin:0;font:16px system-ui;min-height:180vh;background:#f3f7ff;color:#17254a}
      header{background:#1654d2;color:white;padding:48px 32px}main{padding:20px 32px}label{display:block;margin:12px 0}</style>
      <header><h1>실시간 브라우저 조작</h1><p>에이전트와 직접 조작을 확인하는 시험 페이지</p></header>
      <main><button id="agent" onclick="document.querySelector('#result').textContent='에이전트가 페이지를 갱신했습니다'">페이지 갱신</button>
      <p id="result">갱신 대기 중</p>
      <button id="user" onclick="this.dataset.clicked=(Number(this.dataset.clicked) || 0) + 1">사용자 클릭 시험</button>
      <label>사용자 입력 시험 <input></label></main></html>`)
    const stopTabId = (await tool('browser_open', { url: local.origin + '/stoppable' })).tabId
    const stopTree = await tool('browser_snapshot', { tabId: stopTabId, interactive: true })
    await tool('browser_do', { tabId: stopTabId, steps: [{ type: 'click', ref: elementRef(stopTree.tree, 'link', 'Open stop fixture') }] })
    const stopCard = `${root(stopTabId)}?.querySelector('.browser-extra-tab')`
    await requireState(`${stopCard}?.textContent.includes('Stop fixture child')`)
    const stopChildId = await js(`${stopCard}.dataset.pageId`)
    const strip = `${root(stopTabId)}?.querySelector('.browser-agent-strip')`
    const viewport = `${root(stopTabId)}?.querySelector('.browser-review-viewport')`
    const warning = `${root(stopTabId)}?.querySelector('.browser-agent-view-warning')`
    const action = (container, label) => `[...${container}.querySelectorAll('button')].find(button => button.textContent === ${quote(label)})`
    const waitStep = { type: 'wait', text: '이 문구는 나타나지 않음', timeoutMs: 25000 }
    const childTree = await tool('browser_snapshot', { tabId: stopChildId, interactive: true })
    const interactiveWork = tool('browser_do', { tabId: stopChildId, steps: [
      { type: 'click', ref: elementRef(childTree.tree, 'button', '페이지 갱신') }, waitStep
    ] }, true)
    check('the work step stays visible on the background page card', await until(`
      ${stopCard}?.querySelector('.browser-extra-tab-step')?.textContent === '페이지 응답 대기'`))
    const selectedPage = `${root(stopTabId)}.querySelector('.browser-review-page')`
    check('the tab indicates background work while the current page stays still', await until(`
      !!${workIndicator(stopTabId)} && !${selectedPage}.dataset.agentWork`))
    await js(`${stopCard}.querySelector('.browser-extra-tab-select').click()`)
    const waiting = `${strip}?.querySelector('.browser-agent-step')?.textContent === '페이지 응답 대기'`
    await requireState(waiting)
    const direct = `${strip}.querySelector('.browser-agent-direct-toggle')`
    await requireState(`${direct}?.textContent.trim() === '직접 조작하기' && ${viewport}.checkVisibility({ visibilityProperty: true })`)
    check('the selected working page glows around the live native view', await until(`
      ${selectedPage}.dataset.agentWork === 'working' && getComputedStyle(${selectedPage}, '::after').animationName === 'agent-work-breathe' &&
      ${viewport}.getBoundingClientRect().left - ${selectedPage}.getBoundingClientRect().left >= 5`))
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    check('reduced motion shows a still outline on both the tab and page', await until(`
      [${workIndicator(stopTabId)}, ${selectedPage}].every(element => element &&
        getComputedStyle(element, '::before').animationName === 'none' &&
        getComputedStyle(element, '::after').animationName === 'none' && getComputedStyle(element, '::after').borderLeftStyle === 'solid')`))
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
    livePage = await connect(target => target.url === local.origin + '/stoppable-child', { focus: false })
    check('the agent updates the native page while direct input is blocked', await livePage.until(`
      document.querySelector('#result').textContent === '에이전트가 페이지를 갱신했습니다'`, 3000) && await js(waiting))
    const pixel = await captureLivePage(main, livePage, viewport)
    check('the live browser screenshot contains the page under the work strip', pixel.join(',') === '22,84,210,255', pixel)

    const userButton = `document.querySelector('#user')`
    const [userX, userY] = await livePage.center(userButton)
    await livePage.click(userX, userY)
    const pageInput = `document.querySelector('input')`
    await livePage.js(`${pageInput}.focus()`)
    await livePage.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', text: 'a', windowsVirtualKeyCode: 65 })
    await livePage.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 })
    const blockedInput = await livePage.js(`({ clicks: Number(${userButton}.dataset.clicked || 0), typed: ${pageInput}.value })`)
    const stillWorking = await js(waiting)
    check('page clicks and typing are blocked without pausing the agent', !blockedInput.clicks && !blockedInput.typed && stillWorking,
      JSON.stringify({ ...blockedInput, stillWorking }))
    await livePage.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: userX, y: userY, deltaX: 0, deltaY: 100 })
    const scroll = await livePage.js(`new Promise(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(scrollY)))
    })`)
    check('page scrolling is blocked while the agent is working', scroll === 0, `scrollY: ${scroll}`)
    const pressTab = async driver => {
      const params = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }
      await driver.send('Input.dispatchKeyEvent', { ...params, type: 'rawKeyDown' })
      await driver.send('Input.dispatchKeyEvent', { ...params, type: 'keyUp' })
    }
    const focusRequest = path.join(process.env.E2E_PROFILE, 'test-browser-native-focus')
    fs.writeFileSync(`${focusRequest}.tmp`, local.origin + '/stoppable-child')
    fs.renameSync(`${focusRequest}.tmp`, focusRequest)
    const escapedToControls = await until(`document.activeElement === ${direct}`, 2000)
    await pressTab(main)
    check('the blocked page returns focus to the work strip and Tab reaches the stop button', escapedToControls &&
      await until(`document.activeElement === ${action(strip, '작업 중지')}`, 2000),
      await js(`JSON.stringify({ escapedToControls: ${escapedToControls}, focus: document.activeElement?.textContent.slice(0, 50) })`))

    await main.click(...await main.center(direct))
    await requireState(`!!${warning} && ${direct}.textContent.trim() === '다시 막기'`)
    check('direct operation warns beside the live page and skips a confirmation dialog', await js(`
      ${warning}.textContent.includes('조작 중인 화면을 직접 조작하면 오동작이 발생할 수 있습니다.') &&
      ${viewport}.checkVisibility() && !document.querySelector('[role="alertdialog"]')`))
    await main.click(...await main.center(direct))
    await requireState(`${direct}?.textContent.trim() === '직접 조작하기' && !${warning}`)
    await livePage.click(...await livePage.center(userButton))
    check('blocking input again keeps the page visible and ignores the next click', await livePage.js(`!${userButton}.dataset.clicked`) && await js(waiting))
    await main.click(...await main.center(direct))
    await requireState(`!!${warning}`)
    await livePage.click(...await livePage.center(userButton))
    check('after enabling direct operation, the click reaches the page and pauses the group', await livePage.until(`${userButton}.dataset.clicked === '1'`) &&
      await until(`window.electronAPI.browserReviewState(${quote(stopTabId)}).then(state =>
        state.group.pages.every(page => page.agentControl?.paused))`))
    check('pausing turns off the motion on the tab and the page', await until(`!${workIndicator(stopTabId)} && !${selectedPage}.dataset.agentWork`))
    await interactiveWork
    await js(`${action(strip, '다시 맡기기')}.click()`)
    await requireState(`${root(stopTabId)}.querySelector('.browser-review-page').dataset.agentControl === 'assigned'`)
    const work = tool('browser_do', { tabId: stopChildId, steps: [waitStep, { type: 'navigate', url: local.origin + '/must-not-run-after-stop' }] }, true)
    await requireState(waiting)
    await js(`${action(strip, '작업 중지')}.click()`)
    const stopped = await work
    check('stopping cancels the wait, reports the reason, and never sends a remaining request',
      stopped.error?.includes('사용자가 작업을 중지했습니다') && !local.visits.has('/must-not-run-after-stop'))
    check('stopping releases the agent’s tabs and keeps the page visible', await until(`
      !${strip} && ${viewport}.checkVisibility() && !${workIndicator(stopTabId)} && !${selectedPage}.dataset.agentWork`) &&
      (await tool('browser_tabs')).tabs.length === 0)
    await livePage.click(...await livePage.center(userButton))
    check('stopping also returns native page input to the user', await livePage.until(`${userButton}.dataset.clicked === '2'`, 3000))

    const tools = `${root(stopTabId)}.querySelector('.browser-review-tools-toggle')`
    const picker = `${root(stopTabId)}.querySelector('.browser-review-tool-toggle')`
    const compose = `${root(stopTabId)}.querySelector('.browser-review-compose')`
    const draft = `${compose}.querySelector('textarea')`
    const attachments = `${compose}.querySelectorAll('.browser-review-attachments li')`
    await js(`${tools}.click()`)
    await requireState(`!!${picker}`)
    await js(`${picker}.click()`)
    await requireState(`!!${draft}`)
    await js(`(() => {
      const editor = ${draft}
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, '하위 페이지의 초안')
      editor.dispatchEvent(new Event('input', { bubbles: true }))
      ${compose}.querySelector('.browser-review-add-image').click()
    })()`)
    await requireState(`${attachments}.length === 2`)
    const stopGroup = `window.electronAPI.browserReviewState(${quote(stopTabId)}).then(state => state?.group)`
    await js(`${stopCard}.querySelector('.browser-extra-tab-select').click()`)
    await requireState(`${stopGroup}.then(group => group.activePageId === ${quote(stopTabId)})`)
    check('a draft and its attachments stay with their own page when switching', await until(`
      ${draft}.value === '' && ${attachments}.length === 0`))
    await js(`${stopCard}.querySelector('.browser-extra-tab-select').click()`)
    await requireState(`${stopGroup}.then(group => group.activePageId === ${quote(stopChildId)})`)
    check('returning to the page restores the draft and permits deleting its attachment', await until(`
      ${draft}.value === '하위 페이지의 초안' && ${attachments}.length === 2`) &&
      await js(`(${attachments}[0].querySelector('button').click(), true)`) && await until(`${attachments}.length === 1`))

    local.documents.set('/needs-help-opener', `<!doctype html><title>진행 중 일감</title><a href="${outside.origin}/needs-help" target="_blank">로그인 창 열기</a>`)
    outside.documents.set('/needs-help', `<!doctype html><html lang="ko"><meta charset="utf-8"><title>도움 요청 로그인</title>
      <style>body{margin:0;background:#f3f7ff;color:#17254a;font:16px system-ui}header{background:#415da5;color:white;padding:32px}main{padding:24px 32px}label{display:block;margin-bottom:12px}</style>
      <header><h1>작업 공간 로그인</h1><p>화면 시험용 계정</p></header>
      <main><label>이메일 <input type="email"></label>
      <button id="finish-login" onclick="document.querySelector('output').textContent='로그인 완료'">로그인</button> <output></output></main></html>`)
    const helpHost = (await tool('browser_open', { url: local.origin + '/needs-help-opener' })).tabId
    const openerTree = await tool('browser_snapshot', { tabId: helpHost, interactive: true })
    await tool('browser_do', { tabId: helpHost, steps: [{ type: 'click', ref: elementRef(openerTree.tree, 'link', '로그인 창 열기') }] })
    await choosePermission('이번만', outside.origin)
    const helpCard = `${root(helpHost)}?.querySelector('.browser-extra-tab')`
    await requireState(`${helpCard}?.textContent.includes('도움 요청 로그인')`)
    const helpPageId = await js(`${helpCard}.dataset.pageId`)
    const helpRequest = { tabId: helpPageId, task: 'MBRIS 진행 중 일감 정리', blockedAt: '로그인 화면',
      request: '로그인해 주세요. 화면에 <로그인 완료>가 나타나면 다시 맡겨 주세요.' }
    const requested = await tool('browser_ask_user', helpRequest)
    check('asking for help returns immediately and pauses every agent page in the group', requested.waiting &&
      requested.message.includes('지금 턴을 끝내세요') &&
      (await tool('browser_snapshot', { tabId: helpPageId }, true)).error?.includes('사용자 도움') &&
      (await tool('browser_snapshot', { tabId: helpHost }, true)).error?.includes('사용자 도움'))
    const wakeCount = () => ['wakes', 'busy-wakes'].reduce((total, kind) => {
      try { return total + (Number(fs.readFileSync(path.join(process.env.E2E_PROFILE, `codex-1-${kind}`), 'utf8')) || 0) }
      catch { return total }
    }, 0)
    const wokeAfter = async before => {
      const deadline = Date.now() + 7000
      while (Date.now() < deadline && wakeCount() <= before) await sleep(75)
      return wakeCount() > before
    }
    const pageHelp = `${root(helpHost)}?.querySelector('.browser-agent-help-bar')`
    const pane = `document.querySelector('.local-terminal-pane[data-local-tab-id="${firstAgentTabId}"]')`
    const paneHelp = `${pane}?.querySelector('.browser-agent-help-bar')`
    const helpBadge = `${tab(helpHost)}?.querySelector('.browser-tab-help-indicator')`
    const helpHostGroup = `window.electronAPI.browserReviewState(${quote(helpHost)}).then(state => state?.group)`
    const matchesHelp = bar => `${bar}?.textContent.includes(${quote(helpRequest.task)}) &&
      ${bar}.querySelector('strong')?.textContent === ${quote(helpRequest.blockedAt)} &&
      ${bar}.querySelector('.browser-agent-help-origin bdi').textContent === ${quote(outside.origin)} &&
      ${bar}.querySelector('.browser-agent-help-request').textContent === ${quote(helpRequest.request)} &&
      ${bar}.querySelector('.browser-agent-help-request').title === ${quote(helpRequest.request)}`
    check('a background page help request replaces work motion with a text-only warning on the browser tab and page', await until(`
      ${matchesHelp(pageHelp)} && ${pageHelp}.querySelector('.browser-agent-help-label').textContent === '다른 페이지에서 도움 요청' &&
      !!${helpBadge} && !${workIndicator(helpHost)} &&
      ${root(helpHost)}.querySelector('.browser-review-page').dataset.agentControl === 'help' &&
      !${root(helpHost)}.querySelector('.browser-review-page').dataset.agentWork && !!${action(pageHelp, '브라우저 보기')}`))

    await js(`${tab(firstAgentTabId)}.click()`)
    check('the terminal pane shows the same request with browser navigation, resume and cancel', await until(`
      ${matchesHelp(paneHelp)} && ${paneHelp}.checkVisibility({ visibilityProperty: true }) && !${pane}.dataset.chatMode &&
      !!${action(paneHelp, '브라우저 보기')} && !!${action(paneHelp, '다 됐어요, 다시 맡기기')} && !!${action(paneHelp, '작업 취소')}`))
    await js(`${pane}.querySelector('.xterm-helper-textarea').focus()`)
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'F11', code: 'F11', windowsVirtualKeyCode: 122, modifiers: 10 })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'F11', code: 'F11', windowsVirtualKeyCode: 122, modifiers: 10 })
    check('the same browser help request is visible in agent chat mode', await until(`
      ${matchesHelp(paneHelp)} && ${paneHelp}.checkVisibility({ visibilityProperty: true }) && !!${pane}.dataset.chatMode`))
    await main.click(...await main.center(action(paneHelp, '브라우저 보기')))
    check('view browser selects the exact page that asked for help', await until(`
      ${helpHostGroup}.then(group => ${tab(helpHost)}.classList.contains('active') && group.activePageId === ${quote(helpPageId)})`))
    await requireState(`${matchesHelp(pageHelp)} && ${pageHelp}.querySelector('.browser-agent-help-label').textContent === '도움 요청' &&
      !${action(pageHelp, '브라우저 보기')}`)

    helpView = await connect(target => target.url === outside.origin + '/needs-help', { focus: false })
    await helpView.click(...await helpView.center(`document.querySelector('#finish-login')`))
    check('the user can operate the native page immediately while the request is pending', await helpView.until(`
      document.querySelector('output').textContent === '로그인 완료'`) && await js(`!!${pageHelp}`))
    await until(`!document.querySelector('.toast')`, 6000)
    await captureLivePage(main, helpView, `${root(helpHost)}.querySelector('.browser-review-viewport')`, 'browser-agent-help')
    const wakeBeforeResume = wakeCount()
    await main.click(...await main.center(action(pageHelp, '다 됐어요, 다시 맡기기')))
    check('confirming the completed step clears the help badge and hands the page back to the agent', await until(`
      ${helpHostGroup}.then(group => !${helpBadge} && !${pageHelp} &&
        group.pages.every(page => page.agentControl && !page.agentControl.help && !page.agentControl.paused))`))
    const resumedWake = await wokeAfter(wakeBeforeResume)
    const resumedNotice = (await tool('read_inbox', { unread_only: true })).messages.find(message => message.from === 'ezShell' &&
      message.text.includes(helpPageId) && message.text.includes(helpRequest.blockedAt) && message.text.includes(helpRequest.task))
    check('resuming sends the completed step from ezShell and wakes the original agent', resumedWake && !!resumedNotice &&
      (await tool('browser_snapshot', { tabId: helpPageId })).tree.includes('로그인 완료'))
    if (resumedNotice) await tool('acknowledge_message', { message_id: resumedNotice.id })

    await tool('browser_ask_user', { ...helpRequest, blockedAt: '추가 확인 화면' })
    await js(`${tab(firstAgentTabId)}.click()`)
    await requireState(`${paneHelp}?.textContent.includes('추가 확인 화면')`)
    await main.click(...await main.center(action(paneHelp, '작업 취소')))
    check('cancelling from the agent pane clears both help surfaces and returns the browser to the user', await until(`
      ${helpHostGroup}.then(group => !${paneHelp} && !${pageHelp} && !${helpBadge} && group.pages.every(page => !page.agentControl))`))
    check('the agent receives an ezShell cancellation notice and loses page access',
      (await tool('read_inbox', { unread_only: true })).messages.some(message => message.from === 'ezShell' &&
        message.text.includes('사용자가 작업을 취소했습니다') && message.text.includes(helpPageId)) &&
      !!(await tool('browser_snapshot', { tabId: helpPageId }, true)).error)

    const localFile = 'browser-agent-preview.html'
    fs.writeFileSync(path.join(process.env.E2E_PROFILE, localFile), '<title>로컬 파일 미리보기</title>')
    const preview = await js(`window.electronAPI.browserReviewOpenWorkspace(${quote(process.env.E2E_PROFILE)}, ${quote(localFile)})`)
    if (!preview.success) throw new Error(preview.error)
    await requireState(`${active}?.dataset.tabId && ${active}.dataset.tabId !== ${quote(manualId)}`)
    const previewId = await js(`${active}.dataset.tabId`)
    await requireState(`!!${root(previewId)}?.querySelector('[aria-label="로컬 파일 경로"]')`)
    await openContext(previewId)
    check('the local preview cannot be handed off from the menu or through the app IPC', await js(`!${menuItem('에이전트에게 넘기기')}`) &&
      await js(`window.electronAPI.browserAgentAssign({ tabId: ${quote(previewId)}, agentId: 'codex-1' }).then(result => !result.success)`))

    const problems = await pageProblems(main)
    check('no app page errors', problems.length === 0, JSON.stringify(problems))
  } finally {
    helpView?.close()
    livePage?.close()
    page?.close()
    main?.close()
    for (const fixture of [local, outside, redirectEnd]) {
      fixture?.server.closeAllConnections()
      fixture?.server.close()
    }
  }
}

run().then(finish).catch(error => { console.error(error); process.exitCode = 1 })
