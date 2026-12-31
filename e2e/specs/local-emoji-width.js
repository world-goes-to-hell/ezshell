// Emoji in full rows keep the rows below in place in a local terminal (docs/fix/2026-12-31-terminal-emoji-width.md)
const fs = require('node:fs')
const path = require('node:path')
const { connect, createChecks, pageProblems, sleep, unlock } = require('../support/driver')

const { check, finish } = createChecks()
const SCRIPT = `const width = process.stdout.columns
const rows = Array.from({ length: 6 }, (_, i) => { const text = 'row' + i + ' \\u2705\\u26a0\\ufe0f \\uc815\\ucc45'; return text + ' '.repeat(width - 14) })
process.stdout.write('\\x1b[2J\\x1b[H' + rows.map((row, i) => '\\x1b[' + (i + 1) + ';1H' + row).join('') + '\\x1b[8;1H> Ask')
setInterval(() => {}, 1000)`

;(async () => {
  if (process.platform !== 'win32') return console.log('SKIP the Windows console is what counts the columns')
  const driver = await connect()
  const { js, until, send, shot } = driver
  try {
    await unlock(driver)
    const file = path.join(process.env.E2E_PROFILE, 'emoji.js')
    fs.writeFileSync(file, SCRIPT)
    await js(`document.querySelector('.local-terms-btn[aria-label="새 로컬 터미널"]').click()`)
    await until(`!!document.querySelector('.xterm-helper-textarea')`, 15000)
    await sleep(2500)
    await js(`document.querySelector('.xterm-helper-textarea').focus()`)
    await send('Input.insertText', { text: `node "${file}"` })
    for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'rawKeyDown' ? { text: '\r' } : {}) })
    const rows = `[...document.querySelectorAll('.xterm-rows > div')].map(row => row.textContent.replace(/\\u00a0/g, ' ').trimEnd())`
    check('the rows are drawn', await until(`${rows}.some(row => row.includes('> Ask'))`, 10000))
    const seen = await js(rows)
    const expected = Array.from({ length: 6 }, (_, i) => `row${i} ✅⚠️ 정책`)
    check('every row starts at the first column', expected.every((row, i) => seen[i] === row), JSON.stringify(seen.slice(0, 8)))
    await shot('local-emoji-width')
    const problems = await pageProblems(driver)
    check('no console errors', !problems.length, JSON.stringify(problems))
  } finally {
    driver.close()
  }
})().then(finish).catch(error => { console.error(error); process.exit(1) })
