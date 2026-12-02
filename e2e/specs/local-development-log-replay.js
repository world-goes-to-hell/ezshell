const fs = require('node:fs')
const path = require('node:path')
const { connect, createChecks, pageProblems, unlock } = require('../support/driver')

const { check, finish } = createChecks()
const folder = path.join(process.env.E2E_PROFILE, 'development-log-replay')
const logs = Array.from({ length: 40 }, (_, index) =>
  'Log ' + String(index).padStart(2, '0') + ' ' + String(index % 10).repeat(86) + ' end ' + index)
const liveLogs = ['Server started', 'Waiting for connections']
const hold = path.join(folder, 'hold-server')
fs.mkdirSync(folder)
fs.writeFileSync(path.join(folder, 'replay.cjs'), `
  const fs = require('node:fs')
  const { setTimeout: wait } = require('node:timers/promises')
  const rows = fs.existsSync('hold-server') ? ${JSON.stringify(liveLogs)} : ${JSON.stringify(logs)}
  ;(async () => {
    for (const row of rows) {
      process.stdout.write(row.slice(0, 87))
      await wait(8)
      process.stdout.write(row.slice(87) + '\\n')
      await wait(10)
    }
    while (fs.existsSync('hold-server')) await wait(50)
    process.exitCode = 1
  })()
`)

async function run() {
  const driver = await connect()
  const { js, until } = driver
  const root = JSON.stringify(folder)
  try {
    await unlock(driver)
    const { preset } = await js(`window.electronAPI.runPresetsSave(${root},
      { name: '로그 너비 시험', relative: '.', kind: 'custom', command: 'node replay.cjs', notify: false })`)
    if (!preset) throw new Error('Could not save the development preset')
    const presetId = JSON.stringify(preset.id)
    const state = `(await window.electronAPI.runPresetsList(${root})).states[${presetId}]`
    const start = `window.electronAPI.runPresetStart(${root}, ${presetId}`
    const runPreset = async () => {
      const requested = await js(start + ')')
      const result = requested.needsConfirm ? await js(start + ', { confirmCustom: true })') : requested
      if (!result.ok) throw new Error(JSON.stringify(result))
    }
    const snapshot = shellId => js(`window.electronAPI.localShellAttach(${JSON.stringify(shellId)})`)
    const logTab = shellId => `document.querySelector('.terminal-tab[data-tab-id="${shellId}"]')`
    const showLog = shellId => js(`window.dispatchEvent(new CustomEvent('ezshell:reveal-run-shell',
      { detail: { shellId: ${JSON.stringify(shellId)}, label: '로그 너비 시험' } }))`)
    const closeLog = async shellId => {
      await js(`${logTab(shellId)}.querySelector('.tab-close').click()`)
      if (!await until(`!${logTab(shellId)}`)) throw new Error('The log tab did not close')
    }
    const rows = 'document.querySelector(".local-terminal-host .xterm-rows")'
    const checkLog = async (name, expected) => {
      const intact = await until(`(() => {
        const visible = [...(${rows}?.children ?? [])].map(row => row.textContent.trimEnd())
        return ${JSON.stringify(expected)}.every(log => visible.includes(log))
      })()`)
      check(name, intact, intact ? undefined : await js(`${rows}?.innerText.slice(-1000)`))
      return intact
    }
    await runPreset()
    if (!await until(`(async () => (${state})?.status === 'crashed')()`)) throw new Error('The background fixture did not finish')
    const { shellId } = await js(`(async () => ${state})()`)
    const finished = await snapshot(shellId)
    check('the server finishes before its log tab opens', finished.exited && await js('!document.querySelector(".local-terminal-host")'))
    if (process.platform === 'win32') {
      check('the background output keeps its original 80-column, 24-row console size',
        finished.backlogSize?.cols === 80 && finished.backlogSize?.rows === 24)
    }
    await js('document.querySelector(".sidebar-toggle")?.click()')
    await showLog(shellId)
    const intact = await checkLog('long background log lines arrive intact in the wider terminal', logs.slice(-7))
    if (intact) await driver.shot('local-development-log-replay')
    await closeLog(shellId)

    fs.writeFileSync(hold, '')
    await runPreset()
    const live = await js(`(async () => ${state})()`)
    const liveId = JSON.stringify(live.shellId)
    if (!await until(`(async () => (await window.electronAPI.localShellAttach(${liveId}))?.backlog.includes(${JSON.stringify(liveLogs.at(-1))}))()`)) {
      throw new Error('The live fixture did not finish writing its startup logs')
    }
    await showLog(live.shellId)
    await checkLog('a running server shows its startup lines when its log first opens', liveLogs)
    if (process.platform === 'win32') {
      const sizeChanged = String.raw`/\x1b\[8;\d+;\d+t/`
      check('the running console emits a resize before the tab closes', await until(
        `(async () => ${sizeChanged}.test((await window.electronAPI.localShellAttach(${liveId}))?.backlog))()`))
    }
    await closeLog(live.shellId)
    await showLog(live.shellId)
    await checkLog('reopening a running server log keeps the same output after the console was resized', liveLogs)
    const problems = await pageProblems(driver)
    check('no console errors or CSP refusals', problems.length === 0, problems.join(' | '))
  } finally {
    fs.rmSync(hold, { force: true })
    driver.close()
  }
}

run().then(finish).catch(error => { console.error(error); process.exitCode = 1 })
