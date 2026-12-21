const fs = require('node:fs')
const path = require('node:path')
const { connect, createChecks, unlock } = require('../support/driver')

const { check, finish } = createChecks()

async function run() {
  if (process.env.E2E_APP) {
    console.log('SKIP JDK provider fixture requires the development build')
    return
  }
  const driver = await connect()
  const { send, js, until } = driver
  const button = label => `[...document.querySelectorAll('.jdk-settings button')].find(el => el.textContent.trim() === ${JSON.stringify(label)})`
  const click = label => js(`${button(label)}.click()`)
  const row = `document.querySelector('.jdk-list [aria-label="17.0.21.1+2 지우기"]')`
  const index = path.join(process.env.E2E_PROFILE, 'runtimes.json')
  const project = path.join(process.env.E2E_PROFILE, 'runtime-project')
  const dialog = `document.querySelector('.run-preset-dialog')`
  const settings = `document.querySelector('.settings-modal')`
  const press = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
    const event = { key, code, windowsVirtualKeyCode, modifiers }
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...event })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
  }

  try {
    await unlock(driver)
    fs.mkdirSync(project, { recursive: true })
    fs.writeFileSync(path.join(project, 'pom.xml'), '<project><artifactId>runtime-project</artifactId><version>1.0</version><packaging>war</packaging><properties><java.version>17</java.version></properties></project>')
    await js(`localStorage.setItem('ezshell.localProjects', ${JSON.stringify(JSON.stringify([project]))});
      window.dispatchEvent(new Event('ezshell:local-projects-changed'))`)
    const add = `document.querySelector('.run-presets-row-add')`
    if (!await until(`!!${add}`)) throw new Error('실행 구성 추가 button missing')
    await js(`${add}.click()`)
    const tomcat = `${dialog}?.querySelector('input[name="run-preset-kind"][value="tomcat"]')`
    if (!await until(`!!${tomcat}`)) throw new Error('Tomcat preset choice missing')
    await js(`${tomcat}.click()`)
    const jdkNotice = `${dialog}?.querySelector('.jdk-requirement button')`
    if (!await until(`!!${jdkNotice}`)) throw new Error('JDK download notice missing')
    await js(`(() => {
      for (const [id, value] of [['run-preset-name', '테스트 서버'], ['run-preset-port', '8181']]) {
        const input = document.getElementById(id)
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })()`)
    await js(`${jdkNotice}.click()`)
    const version = `document.querySelector('.jdk-choice-row label:nth-child(2) select')`
    check('the JDK notice opens development settings with the required version', await until(`!${dialog} && ${version}?.value === '17'`))
    check('shows the provider license before the download', await until(`
      !!(${button('라이선스 보기')})?.title && (${button('받아 두기')})?.disabled === false
    `))
    const ready = await until(`(${button('받아 두기')})?.disabled === false`)
    if (!ready) throw new Error('fixture provider failed')
    await click('받아 두기')
    check('shows the downloaded JDK and installed size in the managed list', await until(`
      ${row}?.closest('li').textContent.includes('Eclipse Temurin 17.0.21.1+2') &&
      ${row}.closest('li').textContent.includes('바이트')
    `))
    const installed = fs.existsSync(index) && JSON.parse(fs.readFileSync(index, 'utf8')).jdks[0]
    check('registers the JDK under the app profile', installed?.managed &&
      fs.existsSync(path.join(process.env.E2E_PROFILE, 'runtimes', 'jdk', installed.id, 'bin', 'java.exe')))
    const draftRestored = `!${settings} && ${tomcat}?.checked && document.querySelector('#run-preset-name')?.value === '테스트 서버' &&
      document.querySelector('#run-preset-port')?.value === '8181'`
    const close = `${settings}?.querySelector('.modal-close-btn')`
    await js(`${close}.click()`)
    check('closing settings returns to the same draft and lists the installed JDK', await until(`
      ${draftRestored} && !!document.querySelector('#run-preset-jdk option[value="${installed.id}"]')`))
    const tomcatNotice = `${dialog}?.querySelector('.run-preset-tomcat-download')`
    if (!await until(`!!${tomcatNotice}`)) throw new Error('Tomcat download notice missing')
    check('Tomcat shows a prominent download action above project settings and explains the unavailable save', await js(`(() => {
      const action = ${tomcatNotice};
      const bounds = action.getBoundingClientRect();
      const form = ${dialog}.querySelector('form').getBoundingClientRect();
      const imports = document.querySelector('#run-preset-import-heading').getBoundingClientRect();
      return form.top <= bounds.top && bounds.bottom <= Math.min(form.bottom, imports.top) && bounds.height >= 36 &&
        action.textContent.includes('Tomcat 다운로드') && action.parentElement.textContent.includes('Tomcat을 설치해야 합니다') &&
        ${dialog}.querySelector('button[type="submit"]').disabled && document.querySelector('.run-preset-tomcat-footer-hint').textContent.includes('설치하면');
    })()`))
    await driver.shot('local-run-tomcat-download-required')
    const ide = `${dialog}?.querySelector('.run-preset-eclipse-btn[data-primary]')`
    await js(`${ide}.click()`)
    const imported = `document.querySelector('#run-preset-webapp')?.value === 'target/runtime-project-1.0' &&
      document.querySelector('[aria-label="Maven 목표"]')?.value === 'package' &&
      document.querySelector('.run-preset-import-result [role="status"]')?.textContent.includes('설정을 가져왔습니다')`
    if (!await until(imported)) throw new Error('Maven WAR fixture was not imported')
    await driver.click(...await driver.center(tomcatNotice))
    const tomcatSeries = `document.querySelector('.apache-tools .jdk-choice-row select')`
    const pickerOpen = `!${dialog} && ${settings}?.querySelector('.apache-tools h3')?.textContent === 'Tomcat 다운로드' &&
      ${tomcatSeries}?.value === '' && (${button('Tomcat 다운로드')})?.disabled`
    check('the download action goes straight to an open version picker with no version preselected', await until(pickerOpen))
    await until(`Number(getComputedStyle(${settings}).opacity) >= 0.99`)
    await driver.shot('local-run-tomcat-version-picker')
    await press('Escape', 'Escape', 27)
    check('Escape returns to the same draft and import result without installing Tomcat', await until(`${draftRestored} && ${imported} && !!${tomcatNotice}`))
    await js(`${tomcatNotice}.click()`)
    if (!await until(pickerOpen)) throw new Error('Tomcat version picker did not reopen')
    await js(`((select) => { select.value = '11'; select.dispatchEvent(new Event('change', { bubbles: true })) })(${tomcatSeries})`)
    if (!await until(`(${button('Tomcat 다운로드')})?.disabled === false`)) throw new Error('Tomcat download fixture is unavailable')
    await click('Tomcat 다운로드')
    check('the focused download flow shows the installed release', await until(`!!document.querySelector('.apache-tools [aria-label="Tomcat 11.0.29 지우기"]')`))
    const backToPreset = `[...${settings}.querySelectorAll('.settings-modal-header button')].find(button => button.textContent.trim() === '실행 구성으로 돌아가기')`
    await js(`${backToPreset}.click()`)
    check('returns to the imported draft and selects the newly installed Tomcat', await until(`${draftRestored} && ${imported} && !${tomcatNotice} &&
      document.querySelector('#run-preset-tomcat')?.value === 'tomcat-11.0.29' && !${dialog}.querySelector('button[type="submit"]').disabled`))
    await js(`${dialog}.querySelector('button[type="submit"]').click()`)
    check('saves the completed Tomcat preset', await until(`!${dialog} && document.querySelector('.run-presets')?.textContent.includes('테스트 서버')`))
    await press(',', 'Comma', 188, 2)
    if (!await until(`!!${row}`)) throw new Error('Installed JDK row missing after reopening settings')
    await js(`${row}.click()`)
    if (!await until(`!!(${button('삭제 확인')})`)) throw new Error('JDK removal confirmation missing')
    await click('삭제 확인')
    check('removes the managed JDK and updates the list', await until(`!${row} && document.body.textContent.includes('받은 JDK가 없습니다.')`) &&
      JSON.parse(fs.readFileSync(index, 'utf8')).jdks.length === 0)
    await click('JDK 받기')
    await js(`((select) => { select.value = '7'; select.dispatchEvent(new Event('change', { bubbles: true })) })(${version})`)
    check('shows a JDK 8 fallback when a legacy public build is unavailable', await until(`!!(${button('JDK 8로 받기')})`))
    await click('JDK 8로 받기')
    check('selects JDK 8 for review before downloading', await until(`${version}?.value === '8'`))

    const provider = `document.querySelector('.jdk-choice-row select')`
    await click('JDK 받기')
    await js(`${settings}.style.setProperty('height', '320px', 'important'); (${button('JBR 받기')}).scrollIntoView({ block: 'center' })`)
    await driver.click(...await driver.center(button('JBR 받기')))
    check('JBR download opens and scrolls to the JDK picker, focusing its version', await until(`(() => {
      const picker = ${version};
      if (!picker) return false;
      const bounds = picker.getBoundingClientRect();
      const scroller = picker.closest('.settings-content').getBoundingClientRect();
      return ${provider}.value === 'jbr' && picker.value === '21' && document.activeElement === picker &&
        bounds.top >= scroller.top - 1 && bounds.bottom <= scroller.bottom + 1;
    })()`))
    await js(`${settings}.style.removeProperty('height')`)
    check('offers JetBrains Runtime 25, 21 and 17', await until(`
      [...${version}.options].map(option => option.value).join(',') === '25,21,17' &&
      (${button('받아 두기')})?.disabled === false
    `))
    await js(`((select) => { select.value = '25'; select.dispatchEvent(new Event('change', { bubbles: true })) })(${version})`)
    if (!await until(`${version}.value === '25' && (${button('받아 두기')})?.disabled === false`)) throw new Error('JBR 25 unavailable')
    await click('받아 두기')
    const jbrRow = `document.querySelector('.jdk-list [aria-label="25.0.5.1+1163.125 지우기"]')`
    check('shows the installed SDK in the managed list', await until(`
      ${jbrRow}?.closest('li').textContent.includes('JetBrains Runtime 25.0.5.1+1163.125')
    `))
    check('shows the HotswapAgent license before installation', await js(`!!(${button('HotswapAgent 라이선스')})`))
    await click('HotswapAgent 받기')
    const agentRow = `document.querySelector('.jdk-settings [aria-label="HotswapAgent 지우기"]')`
    check('shows installed HotswapAgent version and makes it available to run presets', await until(`
      (async () => ${agentRow}?.closest('li').textContent.includes('HotswapAgent 2.0.5') &&
        (await window.electronAPI.runtimesList()).hotswapAgent.version === '2.0.5')()
    `))
    // The tab with a downloaded JBR, HotswapAgent and the PC's JDKs, top and bottom (design review)
    const scrollTab = to => js(`(() => { const box = document.querySelector('.jdk-settings').closest('.settings-content') ?? document.querySelector('.jdk-settings').parentElement; box.scrollTop = ${to}; })()`)
    await scrollTab(0)
    await driver.shot(`devtools-${process.env.DEVTOOLS_SHOT ?? 'now'}-1`)
    await scrollTab(100000)
    await driver.shot(`devtools-${process.env.DEVTOOLS_SHOT ?? 'now'}-2`)
    await js(`${agentRow}.click()`)
    if (!await until(`!!(${button('삭제 확인')})`)) throw new Error('HotswapAgent removal confirmation missing')
    await click('삭제 확인')
    check('removes HotswapAgent independently of the JBR SDK', await until(`
      (async () => !!(${button('HotswapAgent 받기')}) && !!${jbrRow} &&
        !(await window.electronAPI.runtimesList()).hotswapAgent.installed)()
    `))

    await click('개발 도구 받기')
    const apacheVersion = `document.querySelector('.apache-tools .jdk-choice-row label:nth-child(2) select')`
    await js(`((select) => { select.value = '6'; select.dispatchEvent(new Event('change', { bubbles: true })) })(${apacheVersion})`)
    check('explains the blocked Tomcat 6 download and offers registration and Tomcat 7', await until(`
      document.querySelector('.apache-tools').textContent.includes('SHA-512') &&
      !!(${button('Tomcat 6 폴더 등록')}) && !!(${button('Tomcat 7 받기')}) && !(${button('도구 받아 두기')})
    `))
    await click('Tomcat 6 폴더 등록')
    const registered = await until(`
      (async () => [...document.querySelectorAll('.apache-tools .jdk-list li')].some(row =>
        row.textContent.includes('Tomcat 6.0.53') && row.textContent.includes('이 PC')) &&
        (await window.electronAPI.runtimesList()).tools.some(tool => tool.tool === 'tomcat' && tool.series === '6' && !tool.managed && !tool.home))()
    `)
    if (!registered) {
      const details = await js(`(async () => ({
        alerts: [...document.querySelectorAll('.jdk-settings [role="alert"]')].map(el => el.textContent.trim()),
        tools: (await window.electronAPI.runtimesList()).tools?.map(({tool, version, series, managed}) => ({tool, version, series, managed}))
      }))()`)
      throw new Error(`Tomcat registration failed: ${JSON.stringify(details)}`)
    }
    check('registers an existing Tomcat as a discovered tool without exposing its home', registered)
    await click('Tomcat 7 받기')
    check('shows the Tomcat 7 release and license before installing', await until(`
      ${apacheVersion}?.value === '7' && (${button('Apache 라이선스 보기')})?.title.includes('LICENSE-2.0') &&
      (${button('도구 받아 두기')})?.disabled === false
    `))
    await click('도구 받아 두기')
    const tomcatRow = `document.querySelector('.apache-tools [aria-label="Tomcat 7.0.109 지우기"]')`
    check('adds the verified Tomcat to the managed list', await until(`
      !!${tomcatRow} && (async () => (await window.electronAPI.runtimesList()).tools.some(tool =>
        tool.id === 'tomcat-7.0.109' && tool.managed && !tool.home))()
    `))
    await js(`${tomcatRow}.click()`)
    if (!await until(`!!(${button('삭제 확인')})`)) throw new Error('Apache removal confirmation missing')
    await click('삭제 확인')
    check('removes only the managed Tomcat', await until(`
      (async () => !${tomcatRow} && (await window.electronAPI.runtimesList()).tools.some(tool =>
        tool.tool === 'tomcat' && tool.series === '6' && !tool.managed))()
    `))

    check('lists an existing Node.js without its absolute home', await until(`
      (async () => document.querySelector('.apache-tools .jdk-list').textContent.includes('Node.js 24.14.0') &&
        (await window.electronAPI.runtimesList()).tools.some(tool => tool.tool === 'node' && tool.version === '24.14.0' && !tool.managed && !tool.home))()
    `))
    await js(`document.querySelector('.apache-tools').scrollIntoView({ block: 'start' })`)
    await driver.shot(`devtools-${process.env.DEVTOOLS_SHOT ?? 'now'}-3`)
    const toolSelect = `document.querySelector('.apache-tools .jdk-choice-row label:first-child select')`
    for (const [tool, series, name, version] of [['gradle', 'current', 'Gradle', '9.9.2'], ['node', 'lts', 'Node.js', '26.13.1']]) {
      await js(`((select) => { select.value = '${tool}'; select.dispatchEvent(new Event('change', { bubbles: true })) })(${toolSelect})`)
      check(`shows ${name} ${version} and its license`, await until(`
        ${apacheVersion}?.value === '${series}' && !!(${button(`${name} 라이선스 보기`)})?.title &&
        document.querySelector('.apache-tools .jdk-download').textContent.includes('${name} ${version}') &&
        (${button('도구 받아 두기')})?.disabled === false
      `))
      await click('도구 받아 두기')
      const row = `document.querySelector('.apache-tools [aria-label="${name} ${version} 지우기"]')`
      check(`installs and lists verified ${name}`, await until(`
        !!${row} && (async () => (await window.electronAPI.runtimesList()).tools.some(tool => tool.id === '${tool}-${version}' && tool.managed && !tool.home))()
      `))
      await js(`${row}.click()`)
      await click('삭제 확인')
      check(`removes managed ${name}`, await until(`!${row}`))
    }
  } finally { driver.close() }
}

run().then(finish).catch(error => { console.error(error); process.exitCode = 1 })
