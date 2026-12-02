const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { connect, createChecks, openLocalAgent, pageProblems, unlock } = require('../support/driver')

const { check, finish } = createChecks()
const folder = path.join(process.env.E2E_PROFILE, 'many-repositories')
const repositories = Array.from({ length: 32 }, (_, index) => `service-${String(index + 1).padStart(2, '0')}`)
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe', windowsHide: true })

fs.mkdirSync(folder)
git(folder, 'init', '-b', 'main')
git(folder, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'Project')
for (const name of repositories) {
  const cwd = path.join(folder, name)
  fs.mkdirSync(cwd)
  git(cwd, 'init', '-b', 'main')
}

async function run() {
  const driver = await connect()
  const { js, until, center, send } = driver
  const section = `document.querySelector('.workspace-panel .nested-repositories')`
  const list = `${section}?.querySelector('.nested-repository-list')`
  try {
    await unlock(driver)
    await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 600, deviceScaleFactor: 1, mobile: false })
    await js(`localStorage.setItem('ezshell.localProjects', ${JSON.stringify(JSON.stringify([folder]))});
      window.dispatchEvent(new Event('ezshell:local-projects-changed'))`)
    const saved = await js(`window.electronAPI.runPresetsSave(${JSON.stringify(folder)},
      { name: '시험 구성', kind: 'custom', command: 'node --version', relative: '.' })`)
    if (!saved?.preset) throw new Error('Could not save the fixture preset')
    await openLocalAgent(driver, undefined, folder)
    if (!await until(`!!document.querySelector('.local-terminal-host') && !!document.querySelector('.workspace-indicator')`)) {
      throw new Error('Could not open the fixture terminal')
    }
    await js(`document.querySelector('.workspace-indicator').click()`)

    for (const [tab, below] of [['run', '.workspace-runs-table'], ['changes', '.workspace-changes']]) {
      await js(`document.querySelector('#workspace-tab-${tab}').click()`)
      if (!await until(`${section}?.querySelector('.nested-repositories-toggle')?.textContent.includes('32개')`)) {
        throw new Error(`Missing repositories in the ${tab} tab`)
      }
      await js(`(() => {
        const toggle = ${section}.querySelector('.nested-repositories-toggle');
        if (toggle.getAttribute('aria-expanded') === 'false') toggle.click()
      })()`)
      await js(`${section}.querySelector('.nested-repository-filter button:last-child').click()`)
      if (!await until(`${list}?.children.length === 32`)) throw new Error('Missing repository rows')

      check(`${tab}: many repositories leave room for the contents below`, await until(`(() => {
        const list = ${list};
        const below = document.querySelector(${JSON.stringify(below)})?.getBoundingClientRect();
        return list.clientHeight > 0 && list.scrollHeight > list.clientHeight && below?.height > 0 &&
          below.top >= list.getBoundingClientRect().bottom && below.top < document.querySelector('.workspace-panel').getBoundingClientRect().bottom
      })()`))
      const [x, y] = await center(`${list}.firstElementChild`)
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: 2000 })
      check(`${tab}: the mouse wheel reaches the last repository and keeps the filters in view`, await until(`(() => {
        const list = ${list};
        const last = list.lastElementChild;
        const rect = last.querySelector('.nested-repository-more').getBoundingClientRect();
        const action = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        const controls = ${section}.querySelector('.nested-repository-filter').getBoundingClientRect();
        return list.scrollTop > 0 && last.dataset.nestedRepo === ${JSON.stringify(repositories.at(-1))} &&
          last.contains(action) && controls.bottom <= list.getBoundingClientRect().top
      })()`))
      if (tab === 'run') await driver.shot('local-nested-repo-scroll')
    }
    const problems = await pageProblems(driver)
    check('no page errors', !problems.length, problems.join(' | '))
  } finally {
    driver.close()
  }
  finish()
}

run().catch(error => { console.error(error); process.exitCode = 1 })
