const fs = require('node:fs')
const path = require('node:path')
const { connect, createChecks, findPage, pageProblems, unlock } = require('../support/driver')

const { check, finish } = createChecks()
const profile = process.env.E2E_PROFILE
const service = path.join(profile, 'sample-service')
const idle = path.join(profile, 'team-docs')
const added = path.join(profile, 'admin-console')
const hudPage = target => target.url.endsWith('/project-hud.html')
const toggle = 'document.querySelector(".project-hud-indicator")'
const list = '[...document.querySelectorAll(".project-hud-name")].map(row => row.textContent).join(",")'
const menu = 'document.querySelector(".project-hud-menu")'
const pin = 'document.querySelector(".project-hud-pin")'
const transparency = 'document.querySelector(".project-hud-transparency")'
const panel = 'document.querySelector(".project-hud-panel")'
const panelBackground = `getComputedStyle(${panel}).backgroundColor`
const translucent = `(() => {
  const pixel = document.createElement('canvas').getContext('2d')
  pixel.fillStyle = ${panelBackground}
  pixel.fillRect(0, 0, 1, 1)
  const alpha = pixel.getImageData(0, 0, 1, 1).data[3]
  return ${transparency}.getAttribute('aria-pressed') === 'true' && alpha > 0 && alpha < 255
})()`
const dragRegion = 'getComputedStyle(document.querySelector(".project-hud-panel header")).getPropertyValue("-webkit-app-region")'
const visibility = name => `[...document.querySelectorAll('.project-hud-choice')].find(label => label.textContent === ${JSON.stringify(name)})?.querySelector('input')`
const pill = kind => `document.querySelector('.project-hud-runs [data-kind="${kind}"]')`

;(async () => {
  for (const folder of [service, idle, added]) fs.mkdirSync(folder)
  fs.writeFileSync(path.join(service, 'server.cjs'), `
    const fs = require('node:fs')
    const http = require('node:http')
    const ready = setInterval(() => {
      if (!fs.existsSync('ready')) return
      clearInterval(ready)
      const server = http.createServer((request, response) => response.end('ok'))
      server.listen(0, '127.0.0.1', () => console.log('Local: http://127.0.0.1:' + server.address().port + '/'))
    }, 50)
    setInterval(() => { if (fs.existsSync('crash')) process.exit(1) }, 50)
  `)
  const main = await connect()
  const register = folders => main.js(`localStorage.setItem('ezshell.localProjects', ${JSON.stringify(JSON.stringify(folders))})
    window.dispatchEvent(new Event('ezshell:local-projects-changed'))`)
  const open = async () => {
    await main.js(`${toggle}.click()`)
    return connect(hudPage)
  }
  let hud
  try {
    await unlock(main)
    await register([service, idle])
    hud = await open()
    check('registered projects appear in a separate HUD, including a project without open work', await hud.until(`
      ${list} === 'sample-service,team-docs' &&
      [...document.querySelectorAll('.project-hud-idle')].some(node => node.textContent === '열린 작업 없음')
    `))
    check('the HUD has only its own preload and receives no project folder paths', await hud.js(`(async () => {
      const state = await window.projectHud.state()
      return typeof window.electronAPI === 'undefined' && state.projects.every(row =>
        /^[a-f0-9]{64}$/.test(row.id) && !('roots' in row) && !('folder' in row))
    })()`))
    check('the HUD rejects a visibility change and navigation for an unlisted project', await hud.js(`(async () =>
      !await window.projectHud.setVisible('arbitrary', false) &&
      !await window.projectHud.navigate({kind: 'agent', projectId: 'arbitrary', agentId: 'codex-1'}))()`))
    check('the HUD starts pinned in place', await hud.js(`${pin}.getAttribute('aria-pressed') === 'true' && ${dragRegion} !== 'drag'`))
    await hud.js(`${pin}.click()`)
    check('unpinning makes the title draggable and keeps the pin clickable', await hud.until(`
      ${pin}.getAttribute('aria-pressed') === 'false' && ${dragRegion} === 'drag' &&
      getComputedStyle(${pin}).getPropertyValue('-webkit-app-region') === 'no-drag'
    `))

    const defaultBackground = await hud.js(panelBackground)
    check('the HUD starts with its themed background', await hud.js(`${transparency}.getAttribute('aria-pressed') === 'false'`) && defaultBackground !== 'rgba(0, 0, 0, 0)')
    await hud.click(...await hud.center(transparency))
    await hud.move(2, 2)
    check('the HUD background is translucent while the content stays opaque', await hud.until(`
      ${translucent} && getComputedStyle(${panel}).opacity === '1' && ${list} === 'sample-service,team-docs'
    `))
    check('the title, controls and project labels share a single background', await hud.js(`
      [...${panel}.querySelectorAll('h1, .project-hud-menu, .work-overview-icon, .project-hud-name, .project-hud-idle')]
        .every(element => getComputedStyle(element).backgroundColor === 'rgba(0, 0, 0, 0)')
    `))

    const panelRight = `${panel}.getBoundingClientRect().right`
    const closedWidth = await hud.js('innerWidth')
    await hud.js(`${menu}.click()`)
    check('the visibility list opens beside the HUD and all projects are checked', await hud.until(`
      ${menu}.getAttribute('aria-expanded') === 'true' && innerWidth > ${closedWidth} &&
      Math.abs(innerWidth - ${panelRight} - 8) <= 1 &&
      getComputedStyle(document.querySelector('.project-hud-visibility')).backgroundColor !== 'rgba(0, 0, 0, 0)' &&
      ${visibility('sample-service')}.checked && ${visibility('team-docs')}.checked
    `))
    await hud.js(`${visibility('team-docs')}.click()`)
    check('unchecking a project immediately removes only its row', await hud.until(`
      ${list} === 'sample-service' && !${visibility('team-docs')}.checked
    `))
    const { hidden } = JSON.parse(fs.readFileSync(path.join(profile, 'project-hud.json'), 'utf8'))
    check('the hidden project preference is written to the app profile', hidden.length === 1 && /^[a-f0-9]{64}$/.test(hidden[0]))
    await hud.shot('local-project-hud-visibility')
    // Let CDP acknowledge scheduling the click before its page is destroyed.
    await hud.js('setTimeout(() => document.querySelector(".project-hud-close").click(), 100)')
    check('closing the HUD resets the status-bar toggle', await main.until(`${toggle}.getAttribute('aria-pressed') === 'false'`))
    hud.close()
    hud = await open()
    check('the hidden project stays hidden when reopening the HUD', await hud.until(`${list} === 'sample-service'`))
    check('the HUD remembers the translucent background when reopened', await hud.until(translucent))
    check('the HUD remembers it was unpinned when reopened', await hud.until(`${pin}.getAttribute('aria-pressed') === 'false' && ${dragRegion} === 'drag'`))
    await hud.js(`${pin}.click()`)
    check('pinning the HUD disables dragging again', await hud.until(`${pin}.getAttribute('aria-pressed') === 'true' && ${dragRegion} !== 'drag'`))
    await hud.js(`${menu}.click()`)
    await hud.js(`${visibility('sample-service')}.click()`)
    check('the visibility menu remains available after hiding all projects', await hud.until(`
      ${list} === '' && !!document.querySelector('.project-hud-empty') && !${visibility('team-docs')}.checked
    `))
    await hud.js(`${visibility('sample-service')}.click(); ${visibility('team-docs')}.click()`)
    check('checking the projects restores them in registration order', await hud.until(`${list} === 'sample-service,team-docs'`))
    await hud.js(`${menu}.click()`)
    await register([service, idle, added])
    check('newly registered projects appear live and start visible', await hud.until(`${list} === 'sample-service,team-docs,admin-console'`))

    const root = JSON.stringify(service)
    const { preset } = await main.js(`window.electronAPI.runPresetsSave(${root},
      { name: 'HUD 시험 서버', relative: '.', kind: 'custom', command: 'node server.cjs', notify: false })`)
    if (!preset) throw new Error('the fixture run preset could not be saved')
    const id = JSON.stringify(preset.id)
    const start = `window.electronAPI.runPresetStart(${root}, ${id}`
    const request = await main.js(start + ')')
    const started = request.needsConfirm ? await main.js(start + ', { confirmCustom: true })') : request
    if (!started.ok) throw new Error(started.error || 'the fixture did not start')
    check('a run waiting to become ready shows a starting count', await hud.until(`${pill('wait')}?.textContent === '시작 1'`))
    fs.writeFileSync(path.join(service, 'ready'), '')
    check('starting a real run shows the live count on its project row', await hud.until(`
      ${pill('port')}?.textContent === '실행 1' && ${pill('port')}.closest('li').querySelector('.project-hud-name').textContent === 'sample-service'
    `))
    check('the run badge uses the primary text color while its icon retains the status color', await hud.js(`
      getComputedStyle(${pill('port')}.querySelector('span')).color === getComputedStyle(${panel}).color &&
      getComputedStyle(${pill('port')}.querySelector('svg')).color !== getComputedStyle(${panel}).color
    `))
    await hud.shot('local-project-hud-transparent')
    await hud.js("document.documentElement.style.backgroundColor = '#f8f8f8'")
    await hud.shot('local-project-hud-transparent-light-backdrop')
    await hud.js("document.documentElement.style.removeProperty('background-color')")
    await main.js('window.electronAPI.minimizeWindow()')
    fs.writeFileSync(path.join(service, 'crash'), '')
    check('an unexpected exit updates the HUD even when the main window is minimized', await hud.until(`
      !${pill('port')} && ${pill('err')}?.textContent === '실패 1'
    `))
    await hud.js(`${pill('err')}.click()`)
    check('clicking a run badge opens the corresponding configuration in the main window', await main.until(`
      document.querySelector('#workspace-tab-run')?.getAttribute('aria-selected') === 'true' &&
      document.querySelector('select[aria-label="실행 프로젝트"]')?.value === ${root} &&
      !!document.querySelector('[data-workspace-run="${preset.id}"]')
    `))
    const deleted = await main.js(`window.electronAPI.runPresetsDelete(${root}, ${id})`)
    check('deleting a failed preset also drops the count from the open HUD', deleted.ok && await hud.until(`!${pill('err')}`))

    await hud.click(...await hud.center(transparency))
    check('the transparency button restores the themed background', await hud.until(`
      ${transparency}.getAttribute('aria-pressed') === 'false' && ${panelBackground} === ${JSON.stringify(defaultBackground)}
    `))
    await hud.shot('local-project-hud')
    await main.js("document.documentElement.style.setProperty('--bg-secondary', '#eceff4')")
    check('the open HUD follows the app palette', await hud.until(`
      getComputedStyle(document.querySelector('.project-hud-panel')).backgroundColor === 'rgb(236, 239, 244)'
    `))
    const problems = await pageProblems(hud)
    check('the HUD has no console errors or CSP refusals', !problems.length, JSON.stringify(problems))
    await main.js('window.electronAPI.lockApp()')
    check('locking the main app closes the HUD', !(await findPage(hudPage, 2000)))
  } finally {
    hud?.close()
    main.close()
  }
  finish()
})().catch(error => { console.error(error); process.exit(1) })
