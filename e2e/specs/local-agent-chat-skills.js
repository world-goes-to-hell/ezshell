// "/" in the middle of a chat message lists skills (docs/architecture/agent-chat.md, 슬래시 명령).
// With EZSHELL_TEST_REAL_COMMANDS=<folder of claude.exe> the list is the real Claude Code's own.
const fs = require('node:fs')
const path = require('node:path')
const { connect, createChecks, openLocalAgent, pageProblems, unlock } = require('../support/driver')

const { check, finish } = createChecks()

async function run() {
  if (process.env.E2E_APP || process.platform !== 'win32') {
    console.log('SKIP local agent fixture needs the Windows development build')
    return
  }
  const profile = process.env.E2E_PROFILE
  const real = Boolean(process.env.EZSHELL_TEST_REAL_COMMANDS)
  const skill = path.join(profile, 'claude-home', 'skills', 'file-skill')
  fs.mkdirSync(skill, { recursive: true })
  fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: file-skill\ndescription: 파일에서 읽은 스킬\n---\n')
  const driver = await connect()
  const { js, send, until, center, click, shot } = driver
  try {
    await unlock(driver)
    await send('Page.bringToFront')
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    const press = async (key, windowsVirtualKeyCode, modifiers = 0, code = key) => {
      for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers })
    }
    const pane = `[...document.querySelectorAll('.local-terminal-tab')].find(tab => getComputedStyle(tab).visibility === 'visible')?.querySelector('.local-terminal-pane')`
    const cover = `${pane}?.querySelector('.agent-chat-cover')`
    const input = `${cover}?.querySelector('.agent-chat-input')`
    const menu = `${cover}?.querySelector('.agent-chat-slash')`
    const names = `[...(${menu}?.querySelectorAll('.agent-chat-slash-name') ?? [])].map(name => name.textContent).join(',')`
    const type = async text => {
      await js(`(${input}.focus(), ${input}.select())`)
      await press('Backspace', 8)
      await until(`${input}.value === ''`)
      await send('Input.insertText', { text })
    }
    await openLocalAgent(driver, 'claude', profile)
    if (!await until(`!!${pane}?.querySelector('.xterm-helper-textarea')`)) throw new Error('The local terminal did not open')
    if (!await until(`(async () => (await window.electronAPI.agentMessagesSnapshot()).agents.some(agent => agent.active && agent.status === 'idle'))()`, 15000)) throw new Error('The agent did not get ready')
    if (!await until(`!!${cover}`, 1500)) {
      await js(`${pane}.querySelector('.xterm-helper-textarea').focus()`)
      await press('F11', 122, 10)
    }
    if (!await until(`!!${input}`)) throw new Error('The chat did not open')

    if (real) {
      const startedAt = Date.now()
      await type('이거 /code')
      check('the real Claude Code lists its built-in skills', await until(`${names}.includes('/code-review')`, 15000), await js(names))
      console.log(`REAL ${Date.now() - startedAt}ms: ${await js(names)}`)
      await type('이거 /')
      check('and the installed one, without its own switches', await until(`${names}.includes('/file-skill') && !${names}.split(',').includes('/clear')`), await js(names))
      await shot('chat-skills-real')
      return
    }

    await type('이거 /fi')
    check('without the CLI\'s answer the skills on disk are listed', await until(`${names} === '/file-skill'`), await js(names))
    fs.writeFileSync(path.join(profile, 'claude-commands.json'), JSON.stringify([
      { name: '/file-skill', description: '파일에서 읽은 스킬', source: 'user' },
      { name: '/product-management:brainstorm', description: '제품 아이디어를 함께 정리합니다', source: 'synced', args: '<topic>' },
      { name: '/superpowers:brainstorming', description: '만들기 전에 요구를 정리합니다', source: 'plugin' },
      { name: '/code-review', description: '변경 내용을 리뷰합니다', source: 'builtin' },
      { name: '/reload-skills', description: '스킬 다시 읽기', source: 'builtin', control: true }
    ]))
    await type('이거 /')
    check('"/" in a message lists every skill, not the CLI\'s switches', await until(`${names} === '/file-skill,/product-management:brainstorm,/superpowers:brainstorming,/code-review'`), await js(names))
    await shot('chat-skills')
    await type('이거 /brain')
    check('a skill is found by the name after its plugin', await until(`${names} === '/product-management:brainstorm,/superpowers:brainstorming'`), await js(names))
    await press('ArrowDown', 40)
    await until(`${menu}?.querySelector('.is-active')?.textContent.includes('superpowers')`)
    await press('Enter', 13)
    check('Enter puts the name in and does not send', await until(`!${menu} && ${input}.value === '이거 /superpowers:brainstorming '`)
      && await js(`!${cover}.querySelector('.agent-chat-user-message')`), await js(`${input}.value`))
    await send('Input.insertText', { text: '로 해줘 그리고 /code 도' })
    await press('ArrowLeft', 37)
    await press('ArrowLeft', 37)
    if (await until(`${names} === '/code-review'`)) await click(...await center(`${menu}.querySelector('[role=option]')`))
    check('a click replaces only the word at the caret', await until(`${input}.value === '이거 /superpowers:brainstorming 로 해줘 그리고 /code-review 도'`), await js(`${input}.value`))
    await type('이거 /co')
    await until(`!!${menu}`)
    await press('Escape', 27)
    check('Esc closes the list and keeps the text', await until(`!${menu} && ${input}.value === '이거 /co'`))
    await type('src/lib 와 /tmp/a')
    check('paths open no list', await until(`${input}.value.endsWith('/tmp/a')`) && await js(`!${menu}`))
    await type('/reload')
    check('at the start the CLI\'s switches are there too', await until(`${names} === '/reload-skills'`), await js(names))
    await type('이거 /code-review')
    await until(`!!${menu}`)
    await press('Enter', 13)
    check('Enter after a full name sends the message', await until(`[...${cover}.querySelectorAll('.agent-chat-user-message')].some(item => item.textContent.includes('이거 /code-review'))`, 8000), await js(`${cover}.textContent.slice(-300)`))
    const problems = await pageProblems(driver)
    check('no console errors', !problems.length, JSON.stringify(problems))
  } finally {
    driver.close()
  }
}
run().then(finish).catch(error => { console.error(error); process.exit(1) })
