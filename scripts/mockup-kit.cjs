#!/usr/bin/env node
// The mockup starter kit (docs/plan/2026-11-28-mockup-kit.md): a snapshot of the real app's screen and all
// of its CSS, so a mockup starts from ezShell's own design instead of a palette an agent makes up.
//
//   npm run build && npm run mockup:kit
//
// Starts the built app like the screen tests (hidden windows, a fresh profile, the fake agents of
// e2e/support/localAgentApp.js), fills it with made-up data (saved sessions, two local projects, Claude and Codex
// tabs, run presets running and crashed) and opens screen after screen (docs/plan/2026-11-28-mockup-reference-screens.md):
//   mockups/_kit/ezshell.css       every style rule the page has, fonts and images copied beside it
//   mockups/_kit/screens/<id>.html the reference screens as static HTML; buttons that open another one carry
//                                  data-mk-goto, followed by screens/screens.js; <id>-real.png is the real capture
//   mockups/_kit/screens.json      the screens, their titles and where their buttons go
//   mockups/_kit/app.html          the main screen beside the CSS (the starter kit's first form)
//   mockups/_kit/themes.json       the theme ids the CSS knows (data-theme on <html>)
'use strict'
const { spawn, execFileSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const KIT = path.join(ROOT, 'mockups', '_kit')
// `-- --theme minimal-light`: the snapshot in another theme (themes.json lists the ids). The default theme's
// snapshot is app.html; another theme's is app.<id>.html beside it, sharing ezshell.css.
const themeArg = process.argv.indexOf('--theme')
const THEME = themeArg > 0 ? process.argv[themeArg + 1] : null
if (THEME !== null && !/^[a-z0-9-]{1,60}$/.test(THEME ?? '')) throw new Error('--theme needs a theme id from mockups/_kit/themes.json')
const PORT = Number(process.env.MOCKUP_KIT_PORT) || 19420
process.env.E2E_CDP = `http://127.0.0.1:${PORT}`
const { connect, sleep, unlock, openLocalAgent } = require(path.join(ROOT, 'e2e', 'support', 'driver.js'))

async function portAnswers() {
  try { await fetch(`${process.env.E2E_CDP}/json/version`); return true } catch { return false }
}

/** A small repository with an uncommitted change, so the workspace panel has something to show */
function sampleProject(profile) {
  const folder = path.join(profile, 'sample-service')
  fs.mkdirSync(path.join(folder, 'src'), { recursive: true })
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Mockup', '-c', 'user.email=mockup@example.invalid', ...args], { cwd: folder, stdio: 'pipe', windowsHide: true })
  git('init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(folder, 'README.md'), '# sample-service\n')
  fs.writeFileSync(path.join(folder, 'src', 'app.js'), 'export const start = () => {}\n')
  git('add', '.')
  git('commit', '-q', '-m', 'Start')
  fs.appendFileSync(path.join(folder, 'src', 'app.js'), 'export const stop = () => {}\n')
  fs.writeFileSync(path.join(folder, 'src', 'routes.js'), 'export const routes = []\n')
  return folder
}

// Runs in the page: every rule of every stylesheet, and the url(...) files they use
const COLLECT_CSS = `(() => {
  const parts = []
  for (const sheet of document.styleSheets) {
    let rules
    try { rules = sheet.cssRules } catch { continue }
    parts.push('/* ' + (sheet.href ? sheet.href.split('/').pop() : 'inline') + ' */')
    // url(...) is relative to its own stylesheet: made absolute here, copied beside the kit by the script
    const base = sheet.href || location.href
    for (const rule of rules) parts.push(rule.cssText.replace(/url\\((['"]?)([^'")]+)\\1\\)/g, (whole, quote, ref) => {
      if (/^(data:|#)/.test(ref)) return whole
      try { return 'url("' + new URL(ref, base).href + '")' } catch { return whole }
    }))
  }
  return parts.join('\\n')
})()`

// Runs in the page: the document as static HTML. Scripts go; form values stay as attributes.
const COLLECT_HTML = `(() => {
  for (const input of document.querySelectorAll('input, textarea')) {
    if (input.type === 'password') continue
    if (input.tagName === 'TEXTAREA') input.textContent = input.value
    else input.setAttribute('value', input.value)
  }
  const copy = document.documentElement.cloneNode(true)
  for (const node of copy.querySelectorAll('script, link[rel="modulepreload"], link[rel="stylesheet"], style, iframe, webview')) node.remove()
  return copy.outerHTML
})()`

// The reference screens (docs/plan/2026-11-28-mockup-reference-screens.md): made-up data, shown on example names
const FAKE_SESSIONS = {
  folders: [{ id: 'f-prod', name: '운영' }, { id: 'f-dev', name: '개발' }],
  sessions: [
    { id: 's-web1', name: 'web-01', host: 'web-01.prod.example.com', folderId: 'f-prod' },
    { id: 's-web2', name: 'web-02', host: 'web-02.prod.example.com', folderId: 'f-prod' },
    { id: 's-db', name: 'db-main', host: 'db.prod.example.com', folderId: 'f-prod' },
    { id: 's-dev', name: 'dev-api', host: 'dev-api.example.com', folderId: 'f-dev' },
    { id: 's-stg', name: 'staging', host: 'stg.example.com', folderId: 'f-dev' },
    { id: 's-bastion', name: 'bastion', host: 'bastion.example.com' },
  ].map(session => ({ port: 22, username: 'deploy', authType: 'password', password: 'mockup', ...session })),
}

/** A small server for the run presets: prints its address and stays up, or fails at start */
const SERVICE = `const [mode, port] = process.argv.slice(2)
if (mode === 'fail') { console.error('ERROR DB 연결 실패: Connection refused (localhost:5432)'); process.exit(1) }
const server = require('http').createServer((_, res) => res.end('ok'))
server.on('error', () => server.listen(0))
server.on('listening', () => console.log('Started on http://localhost:' + server.address().port))
server.listen(Number(port))
`
// The fixture app keeps a narrow PATH (no node): service.cmd runs service.cjs with the app's own executable
const SERVICE_CMD = '@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"%EZSHELL_TEST_AGENT_EXE%" "%~dp0service.cjs" %*\r\n'
const RUN_PRESETS = [
  { name: 'gateway', command: '.\\service.cmd serve 18080', start: true },
  { name: 'order-api', command: '.\\service.cmd fail', start: true },
  { name: 'member-api', command: '.\\service.cmd serve 18082', start: true },
  { name: 'shop-web', command: '.\\service.cmd serve 18083', start: false },
]

/** A second project for the sidebar: a repository with a branch of its own */
function secondProject(profile) {
  const folder = path.join(profile, 'admin-console')
  fs.mkdirSync(folder, { recursive: true })
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Mockup', '-c', 'user.email=mockup@example.invalid', ...args], { cwd: folder, stdio: 'pipe', windowsHide: true })
  git('init', '-q', '-b', 'develop')
  fs.writeFileSync(path.join(folder, 'README.md'), '# admin-console\n')
  git('add', '.')
  git('commit', '-q', '-m', 'Start')
  return folder
}

// The buttons that open another reference screen: data-mk-goto, which the kit's screens.js (and the mockup
// tool's preview) follows. Selector → screen id; a screen that was not made drops the link.
const GOTO = [
  ['.title-bar-btn[title="설정"]', 'settings'],
  ['.btn-new-connection', 'new-session'],
  ['#workspace-tab-history, #workspace-rail-history', 'panel-history'],
  ['#workspace-tab-files, #workspace-rail-files', 'panel-files'],
  ['#workspace-tab-changes, #workspace-rail-changes', 'panel-changes'],
  ['#workspace-tab-git, #workspace-rail-git', 'panel-git'],
  ['#workspace-tab-run, #workspace-rail-run', 'panel-run'],
  ['.workspace-close', 'main'],
  ['.workspace-indicator', 'panel-changes'],
  ['.settings-modal [aria-label="설정 닫기"]', 'main'],
  ['.modal-content .modal-close-btn', 'main'],
]
const MARK_GOTO = `((map) => {
  for (const [selector, id] of map) for (const el of document.querySelectorAll(selector)) el.setAttribute('data-mk-goto', id)
})(${JSON.stringify(GOTO)})`

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out', 'renderer', 'index.html'))) throw new Error('out/ is missing: run `npm run build` first')
  if (await portAnswers()) throw new Error(`port ${PORT} is in use: set MOCKUP_KIT_PORT`)
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-mockup-kit-'))
  // EZSHELL_TEST_GIT: the fixture app keeps git on PATH (it strips PATH to its fake agents otherwise)
  const env = { ...process.env, EZSHELL_TEST_HIDDEN_WINDOWS: '1', EZSHELL_TEST_GIT: '1' }
  for (const name of Object.keys(env)) if (/^EZSHELL_(?!TEST_)/.test(name)) delete env[name]
  const app = spawn(require(path.join(ROOT, 'node_modules', 'electron')), [
    path.join(ROOT, 'e2e', 'support', 'localAgentApp.js'), `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'
  ], { cwd: ROOT, stdio: 'ignore', env })
  try {
    for (let tries = 0; tries < 240 && !(await portAnswers()); tries++) await sleep(250)
    const driver = await connect()
    const { js, send, until } = driver
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await unlock(driver)
    if (THEME) {
      // The theme store's own saved form (stores/themeStore.ts, persist name 'theme-store'), then a reload
      await js(`localStorage.setItem('theme-store', ${JSON.stringify(JSON.stringify({ state: { currentThemeId: THEME }, version: 0 }))})`)
      await send('Page.reload')
      if (!(await until(`document.documentElement?.dataset.theme === ${JSON.stringify(THEME)}`, 15000))) {
        throw new Error(`the app did not take the theme ${THEME}`)
      }
      await unlock(driver)
    }

    // Saved sessions: through main like the app saves them, then a reload so the list reads them
    await js(`Promise.all([window.electronAPI.saveSessions(${JSON.stringify(FAKE_SESSIONS.sessions)}),
      window.electronAPI.saveFolders(${JSON.stringify({ folders: FAKE_SESSIONS.folders, expandedFolders: ['f-prod'] })})])`)
    await send('Page.reload')
    await sleep(2500)
    // The page counts as focused again after the reload (the run question arms only in a focused window)
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await unlock(driver)

    const folder = sampleProject(profile)
    const second = secondProject(profile)
    fs.writeFileSync(path.join(folder, 'service.cjs'), SERVICE)
    fs.writeFileSync(path.join(folder, 'service.cmd'), SERVICE_CMD)
    const presetIds = []
    for (const preset of RUN_PRESETS) {
      const saved = await js(`window.electronAPI.runPresetsSave(${JSON.stringify(folder)}, ${JSON.stringify({ name: preset.name, kind: 'custom', command: preset.command, relative: '.', notify: false })})`)
      if (saved?.preset) presetIds.push([saved.preset.id, preset.start])
    }
    const serverKey = process.platform === 'win32' ? folder.replace(/\\/g, '/').toLowerCase() : folder
    const linkedServers = { [serverKey]: ['s-dev', 's-web1', 's-web2', 's-db'] }
    await js(`localStorage.setItem('ezshell.localProjectServers', ${JSON.stringify(JSON.stringify(linkedServers))});
      window.dispatchEvent(new Event('ezshell:local-project-servers-changed'));
      localStorage.setItem('ezshell.localProjects', ${JSON.stringify(JSON.stringify([folder, second]))});
      window.dispatchEvent(new Event('ezshell:local-projects-changed'))`)
    await openLocalAgent(driver, 'claude', folder)
    await until(`document.body.textContent.includes('fixture ready')`, 30000)
    await openLocalAgent(driver, 'codex', folder)
    await sleep(2500)
    for (const [id, start] of presetIds) {
      if (!start) continue
      // As the user starts one: the row's button, then the question a command asks the first time it runs
      const row = `document.querySelector('.run-presets .run-preset[data-run-preset="${id}"]')`
      if (!(await until(`!!${row}?.querySelector('[data-action="start"]')`, 6000))) continue
      await js(`${row}.querySelector('[data-action="start"]').click()`)
      // The questions a start can ask: the start order ("이 구성만 실행") and a command's first run (armed after a moment)
      const dialog = `document.querySelector('.run-command-dialog')`
      for (let step = 0; step < 4 && await until(`!!${dialog}`, step === 0 ? 3000 : 1500); step++) {
        const only = `[...${dialog}.querySelectorAll('button')].find(b => b.textContent.trim() === '이 구성만 실행')`
        if (await js(`!!${only}`)) { await js(`${only}.click()`); await sleep(400); continue }
        const confirm = `${dialog}.querySelector('.btn-primary')`
        if (await until(`!!${dialog} && !!${confirm} && !${confirm}.disabled`, 10000)) await js(`${confirm}.click()`)
        await sleep(400)
      }
      if (await js(`!!${dialog}`)) await js(`[...${dialog}.querySelectorAll('button')].find(b => b.textContent.trim() === '취소')?.click()`)
    }
    await sleep(3000)

    if (!THEME) fs.rmSync(KIT, { recursive: true, force: true })
    fs.mkdirSync(path.join(KIT, 'assets'), { recursive: true })
    fs.mkdirSync(path.join(KIT, 'screens'), { recursive: true })
    const suffix = THEME ? `.${THEME}` : ''
    const page = THEME ? `app.${THEME}` : 'app'
    const version = require(path.join(ROOT, 'package.json')).version
    const clean = html => html
      .split(folder).join('C:\\work\\sample-service')
      .split(second).join('C:\\work\\admin-console')
      .split(profile).join('C:\\work')
      .split(os.homedir()).join('C:\\Users\\me')
      // Started from out/main the app reports Electron's version; the mockup shows ezShell's
      .replace(/>v\d+\.\d+\.\d+</, `>v${version}<`)
    const made = []
    const press = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode, modifiers })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode, modifiers })
    }
    /** The screen as it is now: static HTML in screens/, its real capture beside it */
    async function capture(id, title) {
      await sleep(1200)
      await js(MARK_GOTO)
      const shot = await send('Page.captureScreenshot', { format: 'png' })
      const png = shot?.result?.data ?? shot?.data
      if (png) fs.writeFileSync(path.join(KIT, 'screens', `${id}${suffix}-real.png`), Buffer.from(png, 'base64'))
      const html = clean(await js(COLLECT_HTML))
      fs.writeFileSync(path.join(KIT, 'screens', `${id}${suffix}.html`), '<!doctype html>\n' + html.replace(/<head>/,
        `<head>\n<meta charset="utf-8">\n<title>ezShell · ${title}</title>\n<link rel="stylesheet" href="../ezshell.css">\n<script src="screens.js" defer></script>`))
      made.push({ id, title })
      return html
    }
    /** One screen; a step that fails leaves that screen out and says why */
    async function screen(id, title, open, close) {
      try {
        if (open && !(await open())) throw new Error('did not open')
        await capture(id, title)
      } catch (error) {
        console.warn(`screen ${id}: ${error.message}`)
      }
      try { if (close) await close() } catch { /* The next screen starts from wherever this left */ }
    }
    const clickAndWait = (selector, ready, timeout = 8000) => async () => {
      await js(`document.querySelector(${JSON.stringify(selector)})?.click()`)
      return until(ready, timeout)
    }
    const panelOpen = `!!document.querySelector('#workspace-tab-changes')`

    // main: the workspace panel closed
    if (await js(panelOpen)) await js(`document.querySelector('.workspace-close')?.click()`)
    await until(`!document.querySelector('#workspace-tab-changes')`, 4000)
    const mainHtml = await capture('main', '기본 화면')
    // The workspace panel's tabs
    await clickAndWait('.workspace-indicator', panelOpen)()
    const panels = [
      ['history', '작업 공간 · 대화 기록', `!!document.querySelector('#workspace-content') && !document.querySelector('#workspace-content .workspace-loading')`],
      ['files', '작업 공간 · 파일', `!!document.querySelector('#workspace-content [class*="workspace-tree"], #workspace-content [class*="workspace-file"]')`],
      ['changes', '작업 공간 · 변경', `!!document.querySelector('.workspace-git-file')`],
      ['git', '작업 공간 · Git 기록', `!!document.querySelector('#workspace-content') && !document.querySelector('#workspace-content .workspace-loading')`],
      ['run', '작업 공간 · 실행', `!!document.querySelector('#workspace-content')`],
    ]
    for (const [tab, title, ready] of panels) {
      await screen(`panel-${tab}`, title, async () => {
        await js(`document.querySelector('#workspace-tab-${tab}')?.click()`)
        return until(`document.querySelector('#workspace-tab-${tab}')?.getAttribute('aria-selected') === 'true' && ${ready}`, 8000) || true
      })
    }
    await js(`document.querySelector('.workspace-close')?.click()`)
    await screen('settings', '설정', clickAndWait('.title-bar-btn[title="설정"]', `!!document.querySelector('.settings-modal')`),
      async () => { await js(`document.querySelector('.settings-modal [aria-label="설정 닫기"]')?.click()`); await until(`!document.querySelector('.settings-modal')`, 3000) })
    await screen('new-session', '새 연결', clickAndWait('.btn-new-connection', `!!document.querySelector('.modal-content')`),
      async () => { await js(`document.querySelector('.modal-content .modal-close-btn')?.click()`); await until(`!document.querySelector('.modal-content')`, 3000) })
    await screen('palette', '명령 팔레트', async () => {
      await js(`document.activeElement?.blur()`)
      await press('p', 'KeyP', 80, process.platform === 'darwin' ? 4 : 2)
      return until(`!!document.querySelector('.command-item')`, 4000)
    }, () => press('Escape', 'Escape', 27))

    // Following data-mk-goto when the kit is opened in a browser (the mockup tool has its own)
    fs.writeFileSync(path.join(KIT, 'screens', 'screens.js'), `// Generated by scripts/mockup-kit.cjs: buttons with data-mk-goto open that reference screen
document.addEventListener('click', event => {
  const target = event.target instanceof Element && event.target.closest('[data-mk-goto]')
  if (!target) return
  event.preventDefault()
  const theme = location.pathname.match(/\\.([a-z0-9-]+)\\.html$/)
  location.href = target.getAttribute('data-mk-goto') + (theme ? '.' + theme[1] : '') + '.html'
}, true)
`)
    const ids = new Set(made.map(item => item.id))
    const screens = made.map(item => ({ ...item, file: `screens/${item.id}${suffix}.html`,
      goto: [...new Set(GOTO.map(([, id]) => id).filter(id => ids.has(id) && id !== item.id))] }))
    // ai-mockup-mcp's screen list (mockup_design import `screens`): an array, the first screen the default base
    fs.writeFileSync(path.join(KIT, `screens${suffix}.json`), JSON.stringify(screens, null, 1) + '\n')

    // The main screen also as app.html beside the CSS (the starter kit's first form), with its real capture
    const mainShot = path.join(KIT, 'screens', `main${suffix}-real.png`)
    if (fs.existsSync(mainShot)) fs.copyFileSync(mainShot, path.join(KIT, `${page}-real.png`))
    // url(...) of the app's own files (fonts, images): copied beside the CSS, the rest left as it is
    let css = await js(COLLECT_CSS)
    const pageUrl = await js('location.href')
    css = css.replace(/url\((['"]?)([^'")]+)\1\)/g, (whole, _quote, ref) => {
      if (/^(data:|#)/.test(ref)) return whole
      let source
      try { source = new URL(ref, pageUrl) } catch { return whole }
      if (source.protocol !== 'file:') return whole
      const file = decodeURIComponent(source.pathname.replace(/^\/([A-Za-z]:)/, '$1'))
      if (!fs.existsSync(file)) return whole
      const name = path.basename(file)
      fs.copyFileSync(file, path.join(KIT, 'assets', name))
      return `url("assets/${name}")`
    })
    fs.writeFileSync(path.join(KIT, 'ezshell.css'), css)
    const themes = [...new Set([...css.matchAll(/\[data-theme="([^"]+)"\]/g)].map(match => match[1]))].sort()
    fs.writeFileSync(path.join(KIT, 'themes.json'), JSON.stringify(themes, null, 1) + '\n')
    const html = mainHtml.replace(/<head>/, '<head>\n<meta charset="utf-8">\n<link rel="stylesheet" href="ezshell.css">')
    fs.writeFileSync(path.join(KIT, `${page}.html`), '<!doctype html>\n' + html)
    // The sample servers end with the app (left running they would hold their ports and the profile folder)
    await js(`window.electronAPI.runPresetStopAll(${JSON.stringify(folder)})`).catch(() => {})
    await sleep(1500)
    driver.close?.()
    console.log(`mockups/_kit: ezshell.css ${(css.length / 1024).toFixed(0)}KB, ${page}.html ${(html.length / 1024).toFixed(0)}KB, ${themes.length} themes, screens: ${made.map(item => item.id).join(' ')}`)
  } finally {
    app.kill()
    await sleep(500)
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }) } catch { /* A file was still held */ }
  }
}

main().then(() => process.exit(0), error => {
  console.error(error.message)
  process.exit(1)
})
