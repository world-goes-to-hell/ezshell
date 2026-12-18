// 설정 > 원격 접속 > AI 비서 API: the connection mode (Tailscale or the user's own ngrok tunnel,
// docs/architecture/assistant-api.md). ngrok is chosen only after the consent card is agreed to, and
// then asks for the authtoken. Nothing is switched on, so no tunnel opens and ngrok is never called.
// Run by e2e/run.js (fresh profile, no server needed).
const { createChecks, connect, unlock, pageProblems } = require('../support/driver')
const { check, finish } = createChecks()

;(async () => {
  const driver = await connect()
  const { send, js, until, shot } = driver
  try {
    await send('Page.bringToFront')
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await unlock(driver)
    if (!await js(`typeof window.electronAPI.assistantApiSetMode === 'function'`)) {
      check('main offers the AI assistant API connection mode', false, 'window.electronAPI.assistantApiSetMode is missing')
      return
    }

    const comma = { key: ',', code: 'Comma', windowsVirtualKeyCode: 188, modifiers: 2 }
    await js(`document.activeElement && document.activeElement.blur()`)
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...comma })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...comma })
    if (!await until(`!!document.querySelector('.settings-tabs-list')`, 5000)) throw new Error('settings did not open')
    const tab = `[...document.querySelectorAll('.settings-tabs-list > [role=tab]')].find(tab => tab.textContent.trim() === '원격 접속')`
    await until(`!!${tab}`)
    await js(`${tab}.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`)

    const radios = `[...document.querySelectorAll('input[name="assistant-api-mode"]')]`
    check('it offers Tailscale and ngrok, Tailscale chosen at first', await until(`${radios}.length === 2 && ${radios}[0].checked && !${radios}[1].checked`, 8000),
      await js(`${radios}.map(radio => radio.checked).join(',')`))

    const card = `[...document.querySelectorAll('.remote-access-card')].find(card => card.textContent.includes('ngrok 으로 인터넷에 공개하기 전에'))`
    const button = label => `[...document.querySelectorAll('.mcp-setup-btn')].find(button => button.textContent.trim() === '${label}')`
    await js(`${radios}[1].click()`)
    check('picking ngrok asks first, saying ngrok can read what passes', await until(`!!${card} && ${card}.textContent.includes('토큰을 볼 수 있는 자리')`, 3000))
    check('it cannot be confirmed before agreeing', await js(`${button('ngrok 으로 바꾸기')}?.disabled === true`))
    check('nothing was chosen yet', (await js(`window.electronAPI.assistantApiStatus()`))?.mode === 'tailnet')

    await js(`${button('취소')}.click()`)
    check('취소 goes back to Tailscale', await until(`!${card} && ${radios}[0].checked`, 3000))

    await js(`${radios}[1].click()`)
    await until(`!!${card}`, 3000)
    await js(`${card}.querySelector('input[type=checkbox]').click()`)
    await until(`${button('ngrok 으로 바꾸기')}?.disabled === false`, 3000)
    await js(`${button('ngrok 으로 바꾸기')}.click()`)
    const field = `document.querySelector('input[aria-label="ngrok authtoken"]')`
    check('after agreeing, ngrok is chosen and asks for the authtoken', await until(`!!${field} && !${card}`, 5000))
    const status = await js(`window.electronAPI.assistantApiStatus()`)
    check('main keeps the mode and the consent, with no authtoken and the tunnel off', status?.mode === 'ngrok' && typeof status.ngrok?.consentAt === 'number' &&
      status.ngrok.hasAuthtoken === false && status.ngrok.state === 'off' && status.isRunning === false, JSON.stringify(status))
    check('the authtoken field hides what is typed', await js(`${field}.type === 'password'`))
    check('it points to sign-up and the authtoken page', await js(`!!${button('ngrok 가입')} && !!${button('authtoken 보기')}`))
    check('the port is not asked for the tunnel', await js(`!document.querySelector('input[aria-label="AI 비서 API 포트"]')`))
    await js(`document.querySelector('input[name="assistant-api-mode"]').closest('section').scrollIntoView()`)
    await shot('assistant-api-ngrok')

    // Back to Tailscale: no consent card the second way round either
    await js(`${radios}[0].click()`)
    check('switching back needs no confirmation', await until(`!${field}`, 5000))
    await js(`${radios}[1].click()`)
    check('and ngrok, once agreed to, is chosen again without asking', await until(`!!${field} && !${card}`, 5000))

    const problems = await pageProblems(driver)
    check('no page errors', !problems.length, JSON.stringify(problems))
  } finally {
    driver.close()
  }
  finish()
})().catch(error => { console.error(error); process.exit(1) })
