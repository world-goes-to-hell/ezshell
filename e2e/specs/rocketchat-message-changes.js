const { connect, createChecks, pageProblems, unlock } = require('../support/driver')
const { startRocketChatServer } = require('../support/rocketChatServer')

const { check, finish } = createChecks()
const q = selector => `document.querySelector(${JSON.stringify(selector)})`
const chatPage = target => target.url.includes('rocketChatMode=true')
const ownMessage = '[data-message-id="message54"]'
const otherMessage = '[data-message-id="message55"]'
const dialog = '.rocketchat-message-change'
const editor = `${dialog} textarea`
const composer = '.rocketchat-composer textarea'
const item = label => `[...document.querySelectorAll('.terminal-menu [role="menuitem"]')].find(item => item.textContent.trim() === ${JSON.stringify(label)})`
const draft = '아직 보내지 않은 초안'

async function run() {
  const server = await startRocketChatServer()
  const main = await connect()
  let chat
  const press = (driver, selector) => driver.js(`${q(selector)}.click()`)
  const setText = (driver, selector, text) => driver.js(`(() => {
    const input = ${q(selector)};
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  const openMenu = async (driver, selector) => {
    await driver.js(`${q(selector)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 350 }))`)
    if (!await driver.until(`!!${item('답글 달기')}`)) throw new Error('The message menu did not open')
  }
  try {
    await unlock(main)
    const configured = await main.js(`window.electronAPI.rocketChatSettingsSave(${JSON.stringify({
      enabled: true, baseUrl: server.baseUrl, userId: 'user1', token: server.token
    })})`)
    if (!configured.success) throw new Error('Could not enable Rocket.Chat')
    await press(main, '.workspace-indicator')
    if (!await main.until(`!!${q('#workspace-tab-rocketchat')}`)) throw new Error('No Rocket.Chat tab')
    await press(main, '#workspace-tab-rocketchat')
    const room = '.rocketchat-rooms [aria-label="채팅방"] .rocketchat-room'
    if (!await main.until(`!!${q(room)}`)) throw new Error('No conversation to open')
    await press(main, room)
    if (!await main.until(`!!${q(ownMessage)} && !${q(composer)}.disabled`)) throw new Error('The chat did not open')

    await openMenu(main, otherMessage)
    check('another user’s message has no edit or delete actions', await main.js(`!${item('메시지 수정')} && !${item('메시지 삭제')}`))
    await main.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    if (!await main.until(`!${item('답글 달기')}`)) throw new Error('The message menu did not close')
    await setText(main, composer, draft)

    await openMenu(main, ownMessage)
    await main.js(`${item('메시지 수정')}.click()`)
    const original = server.findMessage('message54').msg
    check('edit opens with the existing text in a separate field', await main.until(`
      ${q(editor)}?.value === ${JSON.stringify(original)} && ${q(composer)}.value === ${JSON.stringify(draft)} &&
      document.activeElement === ${q(editor)}`))
    await setText(main, editor, '수정 제한 시험')
    await press(main, `${dialog} button[type="submit"]`)
    check('server refusal keeps the dialog and the proposed edit', await main.until(`
      ${q(dialog + ' [role="alert"]')}?.textContent.includes('수정 시간이') && ${q(editor)}.value === '수정 제한 시험'`) &&
      server.findMessage('message54').msg === original)

    const edited = '수정된 본문\n두 번째 줄'
    await setText(main, editor, edited)
    await press(main, `${dialog} button[type="submit"]`)
    check('saving updates the same message on the server and in the chat without replacing the composer draft', await main.until(`
      !${q(dialog)} && ${q(ownMessage + ' .rocketchat-message-text')}?.textContent === ${JSON.stringify(edited)} &&
      ${q(composer)}.value === ${JSON.stringify(draft)}`) && server.findMessage('message54').msg === edited)

    await press(main, '.rocketchat-picker [aria-label="별도 창에서 열기"]')
    chat = await connect(chatPage)
    if (!await chat.until(`${q(ownMessage + ' .rocketchat-message-text')}?.textContent === ${JSON.stringify(edited)}`)) {
      throw new Error('The detached chat did not load the confirmed edit')
    }
    await openMenu(chat, ownMessage)
    await chat.js(`${item('메시지 삭제')}.click()`)
    check('delete opens a confirmation with cancel initially focused', await chat.until(`
      ${q(dialog + ' .modal-title')}?.textContent === '메시지 삭제' && document.activeElement?.textContent.trim() === '취소'`))
    await chat.shot('rocketchat-confirm-delete')
    await press(chat, `${dialog} .btn-secondary`)
    check('cancel leaves the message intact and sends no delete request', await chat.until(`!${q(dialog)} && !!${q(ownMessage)}`) &&
      server.calls.changes.every(change => !change.path.endsWith('chat.delete')))

    await openMenu(chat, ownMessage)
    await chat.js(`${item('메시지 삭제')}.click()`)
    await press(chat, `${dialog} button[type="submit"]`)
    check('confirming removes the same message from the server and the detached chat', await chat.until(`
      !${q(dialog)} && !${q(ownMessage)} && !!${q(otherMessage)} && ${q(composer)}.value === ${JSON.stringify(draft)}`) &&
      !server.findMessage('message54') && server.calls.changes.filter(change => change.path.endsWith('chat.delete')).length === 1)
    const problems = [...await pageProblems(main), ...await pageProblems(chat)]
    check('no console errors or CSP refusals', !problems.length, problems.join(' | '))
  } finally {
    chat?.close()
    main.close()
    await server.close()
  }
  finish()
}

run().catch(error => { console.error(error); process.exitCode = 1 })
