// Local work card colours (docs/plan/2026-11-27-local-project-colors.md): automatic colours from the palette
// in sidebar order, a colour picked for one project from its menu, and the shared schemes.
const fs = require('fs')
const path = require('path')
const { connect, createChecks, pageProblems, SET, unlock } = require('../support/driver')

const { check, finish } = createChecks()
const PALETTE = [250, 165, 35]

async function run() {
  const folders = ['alpha', 'beta', 'gamma'].map(name => path.join(process.env.E2E_PROFILE, `colour ${name}`))
  for (const folder of folders) fs.mkdirSync(folder)
  const driver = await connect()
  try {
    const { js, send, until } = driver
    await unlock(driver)
    await js(`localStorage.setItem('ezshell.localProjects', ${JSON.stringify(JSON.stringify(folders))});
      window.dispatchEvent(new Event('ezshell:local-projects-changed'))`)
    const cards = `[...document.querySelectorAll('.local-projects:not([inert]) > .local-project')]`
    const hues = `${cards}.map(card => Number(card.style.getPropertyValue('--local-project-hue')))`
    const huesAre = expected => until(`JSON.stringify(${hues}) === ${JSON.stringify(JSON.stringify(expected))}`, 10000)
    check('three cards take the first three palette colours in order', await huesAre(PALETTE), JSON.stringify(await js(hues)))

    const dialog = `document.querySelector('.project-color-dialog')`
    const menuItem = `[...document.querySelectorAll('button, [role="menuitem"]')].find(item => item.textContent.trim() === '색상…')`
    async function openColor() {
      await js(`${cards}[1].querySelector('.local-project-head').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 60, clientY: 120 }))`)
      if (!await until(`!!${menuItem}`, 5000)) throw new Error('the project menu does not offer a colour')
      await js(`${menuItem}.click()`)
    }
    await openColor()
    check('the colour dialog opens for that project', await until(`${dialog}?.querySelector('.project-color-project-name')?.textContent === 'colour beta'
      && ${dialog}.querySelector('.project-color-state').textContent === '자동'`, 5000))
    const preview = `document.querySelector('.project-color-panel')`
    const colorCards = `${cards}.map(card => card.style.getPropertyValue('--local-project-color').trim())`
    const previewColors = `[...${preview}.querySelectorAll('.local-project')].map(card => card.style.getPropertyValue('--local-project-color').trim())`
    check('on a wide screen the preview is beside the controls and shows the actual worktree rows', await until(`
      ${preview}?.querySelector('.local-projects').inert &&
      ${preview}.getBoundingClientRect().left >= document.querySelector('.project-color-controls').getBoundingClientRect().right &&
      ${preview}.querySelector('.local-worktree-open').textContent === ${cards}[0].querySelector('.local-worktree-open').textContent`))

    await js(`${dialog}.querySelector('.project-color-swatch[aria-label="장미"]').click()`)
    check('a picked colour shows on its card at once and is kept', await huesAre([250, 350, 165]) &&
      JSON.parse(await js(`localStorage.getItem('ezshell.localProjectColors')`)).manual &&
      await until(`${dialog}.querySelector('.project-color-state').textContent === '직접 고른 색'`))

    const scheme = value => js(`${dialog}.querySelector('[data-scheme="${value}"] input').click()`)
    await scheme('uniform')
    check('all the same colour keeps only the picked one apart', await huesAre([250, 350, 250]))
    await js(`[...${dialog}.querySelectorAll('.project-color-base .project-color-swatch')].find(item => item.getAttribute('aria-label') === '초록').click()`)
    check('the base colour applies to every automatic card', await huesAre([140, 350, 140]))
    await scheme('analogous')
    check('a similar range stays near the base colour', await huesAre([95, 350, 185]))

    const field = label => `${dialog}.querySelector(${JSON.stringify(`input[aria-label="${label}"]`)})`
    const fill = (label, text) => js(`(() => { const input = ${field(label)}; input.focus(); (${SET})(input, ${JSON.stringify(text)}) })()`)
    await fill('이 작업 HEX', '#1324a5')
    check('HEX updates the actual card, side preview and RGB fields immediately', await until(`
      ${colorCards}[1] === '#1324A5' && ${previewColors}[1] === '#1324A5' && ${field('이 작업 R')}.value === '19' &&
      getComputedStyle(${preview}.querySelectorAll('.local-project')[1]).borderInlineStartColor === 'rgb(19, 36, 165)'`))
    await fill('이 작업 R', '256')
    check('an invalid RGB input is marked and keeps the last colour', await until(`
      ${field('이 작업 R')}.getAttribute('aria-invalid') === 'true' && ${colorCards}[1] === '#1324A5'`))
    await fill('이 작업 R', '200')
    await fill('이 작업 G', '4')
    await fill('이 작업 B', '255')
    check('RGB retains all exact channels and updates HEX', await until(`
      ${colorCards}[1] === '#C804FF' && ${previewColors}[1] === '#C804FF' && ${field('이 작업 HEX')}.value === '#C804FF'`))

    await scheme('uniform')
    await fill('기준 HEX', '#256')
    await js(`${field('기준 HEX')}.blur()`)
    check('short HEX for the base updates all automatic cards and the preview', await until(`
      ${field('기준 HEX')}.value === '#225566' && JSON.stringify(${colorCards}) === '["#225566","#C804FF","#225566"]' &&
      JSON.stringify(${previewColors}) === JSON.stringify(${colorCards})`))
    await driver.shot('local-project-colors-dialog')

    await send('Emulation.setDeviceMetricsOverride', { width: 430, height: 680, deviceScaleFactor: 1, mobile: false })
    check('a narrow window shows the panel above the fields without horizontal scrolling', await until(`(() => {
      const content = ${dialog}.querySelector('.project-color-layout')
      const rect = ${preview}.getBoundingClientRect()
      return rect.bottom <= content.querySelector('.project-color-controls').getBoundingClientRect().top &&
        content.scrollWidth <= content.clientWidth && !!${field('이 작업 HEX')}
    })()`))
    await send('Emulation.clearDeviceMetricsOverride')
    await js(`${dialog}.querySelector('.modal-actions button').click()`)
    await send('Page.reload')
    check('custom project and base colours survive reload', await until(`
      JSON.stringify(${colorCards}) === '["#225566","#C804FF","#225566"]'`))
    await openColor()

    await js(`[...${dialog}.querySelectorAll('button')].find(item => item.textContent.startsWith('직접 고른 색 모두 지우기')).click()`)
    await scheme('harmony')
    check('clearing picks and going back to the palette restores the first colours', await huesAre(PALETTE))
    await js(`${dialog}.querySelector('.modal-actions button').click()`)
    check('the dialog closes', await until(`!${dialog}`, 5000))
    const problems = await pageProblems(driver)
    check('no page errors', problems.length === 0, JSON.stringify(problems))
  } finally {
    driver.close()
  }
}

run().then(finish).catch(error => {
  console.error(error)
  process.exitCode = 1
})
