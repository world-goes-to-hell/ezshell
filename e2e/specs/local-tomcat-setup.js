const fs = require('node:fs')
const path = require('node:path')
const { stripVTControlCharacters } = require('node:util')
const { connect, createChecks, pageProblems, sleep, unlock } = require('../support/driver')

const { check, finish } = createChecks()
const profile = process.env.E2E_PROFILE
const project = path.join(profile, 'Agent WAR fixture')
const output = path.join(project, 'setup-result.json')
const windows = process.platform === 'win32'

function fixture() {
  fs.mkdirSync(project)
  const jdks = [
    { vendor: 'zulu', version: '1.7.0_352', feature: 7 },
    { vendor: 'temurin', version: '17.0.14', feature: 17 }
  ].map(entry => ({ ...entry, arch: process.arch, relativeHome: '.', id: `${entry.vendor}-${entry.version}-${process.arch}` }))
  const home = ({ id }) => path.join(fs.realpathSync(profile), 'runtimes', 'jdk', id)
  for (const jdk of jdks) {
    const bin = path.join(home(jdk), 'bin')
    fs.mkdirSync(bin, { recursive: true })
    for (const tool of ['java', 'javac']) fs.writeFileSync(path.join(bin, tool + (windows ? '.exe' : '')), 'fixture')
    fs.writeFileSync(path.join(home(jdk), 'release'), `JAVA_VERSION="${jdk.version}"\n`)
  }
  fs.writeFileSync(path.join(profile, 'runtimes.json'), JSON.stringify({ jdks }))
  const tomcat = path.join(profile, 'runtimes/tools/tomcat-7.0.109')
  fs.mkdirSync(path.join(tomcat, 'home/bin'), { recursive: true })
  fs.mkdirSync(path.join(tomcat, 'home/conf'))
  fs.writeFileSync(path.join(tomcat, 'release.json'), '{"sizeBytes":0}')
  fs.writeFileSync(path.join(tomcat, 'home/bin/bootstrap.jar'), '')
  fs.writeFileSync(path.join(tomcat, 'home/conf/server.xml'), '<Server><Service><Connector/><Engine><Host/></Engine></Service></Server>')
  fs.writeFileSync(path.join(tomcat, 'home/bin/catalina.bat'), '@echo off\r\nnode server.cjs\r\n')
  fs.writeFileSync(path.join(tomcat, 'home/bin/catalina.sh'), '#!/bin/sh\nexec node server.cjs\n', { mode: 0o755 })
  fs.writeFileSync(path.join(project, 'pom.xml'), `<project><artifactId>portal</artifactId><packaging>war</packaging><version>1</version>
    <properties><maven.compiler.source>1.7</maven.compiler.source></properties>
    <repositories><repository><id>egovframe</id><url>https://maven.egovframe.kr/maven/</url></repository></repositories></project>`)
  fs.writeFileSync(path.join(project, 'mvnw.cmd'), '@echo off\r\nnode build.cjs %*\r\n')
  fs.writeFileSync(path.join(project, 'mvnw'), '#!/bin/sh\nexec node build.cjs "$@"\n', { mode: 0o755 })
  fs.writeFileSync(path.join(project, 'build.cjs'), `
    const fs = require('node:fs');
    const path = require('node:path');
    const args = process.argv.slice(2);
    const settings = fs.readFileSync(args[args.indexOf('-gs') + 1], 'utf8');
    if (process.env.JAVA_HOME !== ${JSON.stringify(home(jdks[1]))} ||
      !args.some(arg => arg === '-Dmaven.compiler.executable=' + ${JSON.stringify(path.join(home(jdks[0]), 'bin', windows ? 'javac.exe' : 'javac'))}) ||
      !settings.includes('https://maven.egovframe.go.kr/maven/') || !args.includes('package')) throw new Error('wrong Maven plan');
    fs.mkdirSync('target/portal-1/WEB-INF', { recursive: true });
  `)
  fs.writeFileSync(path.join(project, 'server.cjs'), `
    if (process.env.JRE_HOME !== ${JSON.stringify(home(jdks[0]))}) throw new Error('wrong server JDK');
    console.log('INFO Server startup in 20 ms');
    setInterval(() => {}, 1000);
  `)
}

async function run() {
  fixture()
  const driver = await connect()
  const { js, until } = driver
  const folder = JSON.stringify(project)
  let shellId, presetId
  const status = () => {
    try { return JSON.parse(fs.readFileSync(output, 'utf8')) } catch { return null }
  }
  try {
    await unlock(driver)
    await js(`localStorage.setItem('ezshell.localProjects', ${JSON.stringify(JSON.stringify([project]))});
      window.dispatchEvent(new Event('ezshell:local-projects-changed'))`)
    const list = `window.electronAPI.runPresetsList(${folder})`
    const add = 'document.querySelector(".run-presets-row-add")'
    if (!await until('!!' + add)) throw new Error('The add preset button is missing')
    await js(add + '.click()')
    const form = 'document.querySelector(".run-preset-form")'
    if (!await until('!!' + form)) throw new Error('The preset editor did not open')
    await js(`${form}.querySelector('input[name="run-preset-kind"][value="tomcat"]').click()`)
    await js(`${form}.querySelector('input[name="run-preset-prepare"][value="maven"]').click()`)
    await js(`(() => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      for (const [selector, value] of [['#run-preset-webapp', 'target/portal-1'], ['input[aria-label="Maven 목표"]', 'package']]) {
        const input = document.querySelector(selector);
        setValue.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    })()`)
    const preflight = 'document.querySelector(".run-preset-pom-mirror")'
    const seen = await until(`${preflight}?.textContent.includes('https://maven.egovframe.kr/maven/') &&
      ${preflight}?.textContent.includes('https://maven.egovframe.go.kr/maven/') && ${preflight}?.querySelector('input')?.checked === false`)
    check('a manual Maven preset shows the old and official repository URLs before running', seen)
    if (!seen) throw new Error('The POM migration was not shown')
    await driver.shot('maven-repository-preflight')
    const submit = 'document.querySelector(".run-preset-dialog button[type=submit]")'
    if (!await until(`${submit}?.disabled === false`)) throw new Error('The manual Tomcat preset cannot be saved')
    await js(`${preflight}.querySelector('input').click()`)
    await js(`${submit}.click()`)
    const saved = await until(`(async () => {
      const value = await ${list};
      return !${form} && value.presets.some(preset => preset.mavenMirrors?.some(mirror =>
        mirror.repositoryId === 'egovframe' && mirror.url === 'https://maven.egovframe.go.kr/maven/'));
    })()`)
    check('checking the Maven mirror and saving applies it to the preset before a build', saved)
    if (!saved) throw new Error('The official Maven mirror was not saved: ' +
      await js(`document.querySelector('.run-preset-error')?.textContent ?? JSON.stringify((await ${list}).presets)`))
    const manual = (await js(list)).presets[0]
    await js(`window.electronAPI.runPresetsDelete(${folder}, ${JSON.stringify(manual.id)})`)

    const shell = await js(`window.electronAPI.localShellOpen({ cwd: ${folder}, cols: 80, rows: 24 })`)
    if (!shell?.success) throw new Error('Could not open the agent shell')
    shellId = shell.id
    const attach = `window.electronAPI.localShellAttach(${JSON.stringify(shellId)})`
    const backlog = async () => stripVTControlCharacters((await js(attach))?.backlog ?? '').trimEnd()
    for (let i = 0; i < 80 && !/[>$#%]$/.test(await backlog()); i++) await sleep(150)
    if (!/[>$#%]$/.test(await backlog())) throw new Error('The test shell did not show a prompt')
    const script = path.join(__dirname, '..', 'support', 'runTomcatSetupAgent.js')
    const quote = text => "'" + text.replaceAll("'", windows ? "''" : "'\\''") + "'"
    const command = 'node ' + [script, output].map(quote).join(' ') + '\r'
    await js(`window.electronAPI.localShellWrite(${JSON.stringify(shellId)}, ${JSON.stringify(command)})`)
    const deadline = Date.now() + 45_000
    while (!status() && Date.now() < deadline) await sleep(150)
    if (status()?.status !== 'pending') throw new Error(JSON.stringify(status()) + '\n' + (await backlog()).slice(-600))
    check('the agent proposes a Tomcat setup without creating a preset', status().java === 7 && await js(`(async () => {
      const value = await ${list}; return value.presets.length === 0 && value.setup?.id === ${JSON.stringify(status().id)};
    })()`))
    const card = 'document.querySelector(".run-tomcat-setup-card button")'
    if (!await until('!!' + card)) throw new Error('The setup review card is missing')
    await js(card + '.click()')
    const dialog = 'document.querySelector(".run-tomcat-setup-dialog")'
    check('the review shows the separate JVMs, Maven goal, deployment path and HTTPS mirror', await until(`
      ["Tomcat 7.0.109", "JDK 7", "Maven 실행 JDK 17", "package", "target/portal-1", "https://maven.egovframe.go.kr/maven/"]
        .every(item => ${dialog}?.textContent.includes(item))`))
    await driver.shot('tomcat-agent-setup')
    await js(`[...${dialog}.querySelectorAll('button')].find(button => button.textContent === '적용하고 실행').click()`)
    const running = await until(`(async () => {
      const value = await ${list}; return !value.setup && value.presets.some(preset => value.states[preset.id]?.status === 'running');
    })()`, 15000)
    presetId = (await js(list)).presets[0]?.id
    check('one user action saves and starts the new preset without another confirmation', running && await js('!' + dialog))
    for (let i = 0; i < 80 && status()?.status === 'pending'; i++) await sleep(150)
    check('the same agent sees the server ready', status()?.result === 'ready', JSON.stringify(status()))
    const problems = await pageProblems(driver)
    check('no console errors or CSP refusals', problems.length === 0, problems.join(' | '))
  } finally {
    if (presetId) await js(`window.electronAPI.runPresetStop(${folder}, ${JSON.stringify(presetId)})`).catch(() => {})
    if (shellId) await js(`window.electronAPI.localShellClose(${JSON.stringify(shellId)})`).catch(() => {})
    driver.close()
  }
}

run().then(finish).catch(error => { console.error(error); process.exitCode = 1 })
