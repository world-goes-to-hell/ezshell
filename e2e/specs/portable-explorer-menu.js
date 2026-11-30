// The Explorer item for a portable copy (src/portableExplorerMenu.js, 2026-11-30 user request): 설정 > 터미널
// shows it only in a portable run, 등록 writes the verb with the portable file, 해제 takes it away.
// Needs the portable environment from the runner's own environment (e2e/run.js passes it to the app):
//   PORTABLE_EXECUTABLE_FILE=<an existing .exe>  EZSHELL_TEST_EXPLORER_KEY=HKCU\Software\ezShell-e2e\verb
// so the real HKCU\Software\Classes is never touched. Without them it says why and skips.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const { connect, createChecks, unlock } = require('../support/driver')

const { check, finish } = createChecks()
const exe = process.env.PORTABLE_EXECUTABLE_FILE
const key = process.env.EZSHELL_TEST_EXPLORER_KEY

const regQuery = target => {
  try { return execFileSync('reg.exe', ['query', target, '/ve'], { encoding: 'utf8', windowsHide: true }) } catch { return null }
}

;(async () => {
  if (process.platform !== 'win32' || !exe || !fs.existsSync(exe) || !/^HKCU\\Software\\ezShell-e2e\\/.test(key ?? '')) {
    console.log('SKIP  portable-explorer-menu: set PORTABLE_EXECUTABLE_FILE and EZSHELL_TEST_EXPLORER_KEY=HKCU\\Software\\ezShell-e2e\\<name>')
    finish()
    return
  }
  const driver = await connect()
  const { js, until, shot } = driver
  try {
    await unlock(driver)
    await js(`window.dispatchEvent(new CustomEvent('ezshell:open-settings', { detail: { tab: 'terminal' } }))`)
    const section = `document.querySelector('.portable-explorer-settings')`
    const button = label => `[...(${section}?.querySelectorAll('button') ?? [])].find(item => item.textContent.trim() === ${JSON.stringify(label)})`
    const state = `${section}?.querySelector('.portable-explorer-state')?.textContent`
    check('a portable run shows the Explorer item in 설정 > 터미널, not registered yet', await until(`${state} === '등록 안 됨' && !!${button('등록')}`))
    await js(`${button('등록')}.click()`)
    check('등록 says it is registered', await until(`${state} === '등록됨' && !!${button('해제')}`))
    const command = regQuery(`${key}\\command`) ?? ''
    check('the verb runs the portable file with the file to open', command.includes(`"${exe}" --open-explorer-file="%1"`), command.trim())
    // The label itself is in the unit test: reg.exe prints it in the console's code page
    const label = (() => { try { return execFileSync('reg.exe', ['query', key, '/v', 'MUIVerb'], { encoding: 'utf8', windowsHide: true }) } catch { return '' } })()
    check('the item has its menu label and icon', /MUIVerb\s+REG_SZ\s+\S/.test(label) && !!regQuery(key))
    await shot('portable-explorer-menu')
    await js(`${button('해제')}.click()`)
    check('해제 takes the verb away', await until(`${state} === '등록 안 됨'`) && regQuery(`${key}\\command`) === null)
  } finally {
    try { execFileSync('reg.exe', ['delete', 'HKCU\\Software\\ezShell-e2e', '/f'], { windowsHide: true, stdio: 'ignore' }) } catch { /* already gone */ }
    driver.close()
  }
  finish()
})().catch(error => { console.error(error); process.exit(1) })
