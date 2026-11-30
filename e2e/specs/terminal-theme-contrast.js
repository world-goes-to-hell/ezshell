// Reproduce the Kakao terminal's original PowerShell progress colors without downloading anything.
const { connect, createChecks, selectThemeTab, unlock } = require('../support/driver')

const { check, finish } = createChecks()
const samples = [
  { sgr: '93;46', words: ['Progress', 'ContrastSample'], cell: '.xterm-bg-6' },
  { sgr: '93', words: ['Plain', 'ContrastSample'], cell: '.xterm-fg-11' },
  { sgr: '38;2;116;70;0;48;2;35;92;105', words: ['Rgb', 'ContrastSample'], cell: 'span[style*="background-color"]' }
]
const originalInk = 'rgb(116, 70, 0)'
const progressFill = 'rgb(35, 92, 105)'
const shellCommand = samples.map(({ sgr, words }) => process.platform === 'win32'
  ? `[Console]::WriteLine(([string][char]27) + '[${sgr}m' + '${words[0]}' + '${words[1]}' + [char]27 + '[0m')`
  : `printf '\\033[${sgr}m%s%s\\033[0m\\n' ${words.join(' ')}`).join('; ')

function intensity(cssColor) {
  const parts = (cssColor?.match(/\d+/g) ?? []).slice(0, 3).map(value => Number(value) / 255)
  const [r, g, b] = parts.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

;(async () => {
  const driver = await connect()
  const { js, until } = driver
  await unlock(driver)

  async function setTheme(name, id) {
    await js(`document.querySelector('.title-bar-btn[title="설정"]').click()`)
    await selectThemeTab(driver, '앱 테마')
    const card = `[...document.querySelectorAll('.theme-card-main')].find(card => card.querySelector('.theme-name').textContent === ${JSON.stringify(name)})`
    if (!await until(`!!${card}`)) throw new Error(`Theme was not listed: ${name}`)
    await js(`${card}.click()`)
    if (!await until(`document.documentElement.dataset.theme === ${JSON.stringify(id)}`)) throw new Error(`Theme did not apply: ${name}`)
    await js(`document.querySelector('.settings-modal .modal-close-btn').click()`)
    await until(`!document.querySelector('.settings-modal')`)
  }

  async function openWithSamples() {
    const activeId = `document.querySelector('.terminal-tab.active')?.dataset.tabId`
    const before = await js(`${activeId} ?? null`)
    await js(`document.querySelector('.local-terms-btn[aria-label="새 로컬 터미널"]').click()`)
    if (!await until(`${activeId} && ${activeId} !== ${JSON.stringify(before)} && document.querySelector('.local-terminal-pane .xterm-rows')`)) {
      throw new Error('The local terminal did not open')
    }
    const id = await js(activeId)
    const rows = JSON.stringify(`.local-terminal-pane[data-local-shell-id="${id}"] .xterm-rows > div`)
    await js(`window.electronAPI.localShellWrite(${JSON.stringify(id)}, ${JSON.stringify(shellCommand + '\r')})`)
    if (!await until(`(() => {
      const rows = [...document.querySelectorAll(${rows})]
      return ${JSON.stringify(samples.map(sample => sample.words.join('')))}.every(text => rows.some(row => row.textContent.includes(text)))
    })()`, 20000)) throw new Error('The shell did not print the ANSI samples')
    return rows
  }

  async function colors(rows, index) {
    const sample = samples[index]
    return js(`(() => {
      const row = [...document.querySelectorAll(${rows})].find(row => row.textContent.includes(${JSON.stringify(sample.words.join(''))}))
      const cell = row?.querySelector(${JSON.stringify(sample.cell)})
      if (!cell) return null
      const style = getComputedStyle(cell)
      return { foreground: style.color, background: style.backgroundColor }
    })()`)
  }

  async function checkProgress(label, rows) {
    const ansi = await colors(rows, 0)
    const plain = await colors(rows, 1)
    const rgb = await colors(rows, 2)
    const meetsContrast = sample => {
      if (sample?.background !== progressFill) return false
      const fg = intensity(sample.foreground), bg = intensity(sample.background)
      return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) >= 4.5
    }
    check(label, meetsContrast(ansi) && meetsContrast(rgb) && plain?.foreground === originalInk, JSON.stringify({ ansi, plain, rgb }))
  }

  const existing = await openWithSamples()
  await setTheme('카톡 모드', 'kakao-mode')
  await checkProgress('switching to Kakao corrects both ANSI and RGB progress text while preserving readable ANSI text', existing)
  const created = await openWithSamples()
  await checkProgress('a terminal opened in Kakao applies the same contrast', created)
  await driver.shot('terminal-kakao-contrast')

  await setTheme('Minimal Dark', 'minimal-dark')
  const rgb = await colors(created, 2)
  check('switching away restores the original foreground and background of the RGB sample', rgb?.foreground === originalInk && rgb.background === progressFill, JSON.stringify(rgb))
  finish()
})().catch(error => { console.error(error); process.exit(1) })
