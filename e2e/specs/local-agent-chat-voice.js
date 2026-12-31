// The microphone of the agent chat (docs/architecture/agent-chat-voice.md)
const fs = require('node:fs')
const path = require('node:path')
const { connect, createChecks, openLocalAgent, pageProblems, sleep, unlock } = require('../support/driver')

const { check, finish } = createChecks()

async function run() {
  if (process.env.E2E_APP || process.platform !== 'win32') {
    console.log('SKIP local agent fixture needs the Windows development build')
    return
  }
  const profile = process.env.E2E_PROFILE
  const real = Boolean(process.env.EZSHELL_TEST_VOICE_MODELS)
  const heard = () => {
    const file = path.join(profile, 'voice-heard')
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
  }
  const driver = await connect()
  const { js, send, until, center, click, shot } = driver
  try {
    await unlock(driver)
    await send('Page.bringToFront')
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    const press = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
      for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers })
    }
    const pane = `[...document.querySelectorAll('.local-terminal-tab')].find(tab => getComputedStyle(tab).visibility === 'visible')?.querySelector('.local-terminal-pane')`
    const cover = `${pane}?.querySelector('.agent-chat-cover')`
    const input = `${cover}?.querySelector('.agent-chat-input')`
    const voice = `${cover}?.querySelector('.agent-chat-voice')`
    const line = `${cover}?.querySelector('.agent-chat-voice-line')`
    const lineButton = text => `[...(${line}?.querySelectorAll('button') ?? [])].find(button => button.textContent === ${JSON.stringify(text)})`
    const phase = name => until(`${voice}?.dataset.phase === ${JSON.stringify(name)}`, 15000)
    await openLocalAgent(driver, 'claude', profile)
    if (!await until(`!!${pane}?.querySelector('.xterm-helper-textarea')`)) throw new Error('The local terminal did not open')
    if (!await until(`!!${cover}`, 1500)) {
      await js(`${pane}.querySelector('.xterm-helper-textarea').focus()`)
      if (!await until(`(async () => (await window.electronAPI.agentMessagesSnapshot()).agents.some(agent => agent.active && agent.status === 'idle'))()`, 15000)) throw new Error('The agent did not get ready')
      await press('F11', 'F11', 122, 10)
    }
    check('the chat has a microphone button', await until(`!!${voice}`))

    if (real) {
      await js(`${voice}.click()`)
      await phase('listening')
      await sleep(Number(process.env.EZSHELL_TEST_VOICE_SECONDS ?? 8) * 1000)
      const stoppedAt = Date.now()
      await press('Enter', 'Enter', 13)
      await until(`${voice}?.dataset.phase === 'idle'`, 100000)
      console.log(`REAL ${Date.now() - stoppedAt}ms: ${await js(`${input}.value`)}`)
      await shot('voice-real')
      return
    }

    await js(`${voice}.click()`)
    check('the first use offers the model instead of recording', await until(`${line}?.textContent.includes('6MB') && !!${lineButton('내려받기')}`) && await js(`${voice}.dataset.phase === 'idle'`))
    await shot('voice-setup')
    await js(`${lineButton('내려받기')}.click()`)
    check('the download shows how far it is', await until(`${line}?.querySelector('progress')?.value >= 1024 * 1024`))
    await shot('voice-download')
    fs.writeFileSync(path.join(profile, 'voice-download-go'), '')
    check('the line closes once the model is there', await until(`!${line}`))

    await js(`${voice}.click()`)
    check('it records and says so', await phase('listening') && await js(`${line}.textContent.includes('듣고 있습니다')`))
    await sleep(2300)
    await shot('voice-listening')
    check('the time runs', await js(`/0:0[1-3]/.test(${line}.textContent)`))
    await press('Enter', 'Enter', 13)
    check('Enter ends the recording and puts the words in the box without sending', await until(`${input}?.value === '로그인 오류를 고쳐 줘'`)
      && await js(`!${cover}.querySelector('.agent-chat-user-message')`), await js(`${input}?.value`))
    check('the engine got real sound of the spoken length', heard().length === 1 && heard()[0].seconds > 1.5 && heard()[0].seconds < 6 && heard()[0].loudest > 0.01, JSON.stringify(heard()))

    await js(`${input}.setSelectionRange(3, 3)`)
    await click(...await center(voice))
    await phase('listening')
    await sleep(500)
    await click(...await center(voice))
    check('a second press of the button ends it too, and the words go in at the caret',
      await until(`${input}?.value === '로그인 로그인 오류를 고쳐 줘 오류를 고쳐 줘'`), await js(`${input}?.value`))

    const before = await js(`${input}.value`)
    await js(`${voice}.click()`)
    await phase('listening')
    await sleep(500)
    await press('Escape', 'Escape', 27)
    await phase('idle')
    await sleep(600)
    check('Escape drops the recording: nothing is transcribed or changed', heard().length === 2 && await js(`${input}.value`) === before)

    await js(`${voice}.click()`)
    await phase('listening')
    await js(`${voice}.focus()`)
    await press('Escape', 'Escape', 27)
    check('Escape from outside the box drops it too and gives the box the keys', await phase('idle') && await js(`document.activeElement === ${input}`))

    await js(`${voice}.click()`)
    await phase('listening')
    await openLocalAgent(driver, undefined, profile)
    for (let i = 0; i < 40 && heard().length < 3; i++) await sleep(100)
    check('going to another tab ends the recording', heard().length === 3)

    await js(`document.activeElement?.blur()`)
    await press(',', 'Comma', 188, 2)
    await until(`!!document.querySelector('.settings-tabs-list')`)
    await js(`[...document.querySelectorAll('.settings-tabs-list > [role=tab]')].find(tab => tab.textContent.trim() === '터미널').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`)
    const settings = `document.querySelector('.voice-input-settings')`
    check('settings list the microphones and the model', await until(`${settings}?.querySelectorAll('option').length > 1 && ${settings}.textContent.includes('설치됨')`))
    await js(`${settings}.scrollIntoView({ block: 'center' })`)
    await shot('voice-settings')
    await js(`[...${settings}.querySelectorAll('button')].find(button => button.textContent === '모델 지우기').click()`)
    check('the model can be removed', await until(`${settings}?.textContent.includes('모델 없음')`) && !fs.readdirSync(path.join(profile, 'voice-models')).length)
    const problems = await pageProblems(driver)
    check('no console errors', !problems.length, JSON.stringify(problems))
  } finally {
    driver.close()
  }
}
run().then(finish).catch(error => { console.error(error); process.exit(1) })
