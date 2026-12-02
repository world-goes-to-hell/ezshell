const { connect, createChecks, findPage, pageProblems, sleep, unlock } = require('../support/driver')
const { startRocketChatServer } = require('../support/rocketChatServer')

const { check, finish } = createChecks()
const pageIsChat = target => target.url.includes('rocketChatMode=true')
const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
const press = (driver, selector) => driver.js(q(selector) + '.click()')
const setDraft = (driver, selector, text) => driver.js(`(() => {
  const input = ${q(selector)}
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(text)})
  input.dispatchEvent(new Event('input', { bubbles: true }))
})()`)

;(async () => {
  const server = await startRocketChatServer()
  const main = await connect()
  let chat
  try {
    await unlock(main)
    const settings = { enabled: true, baseUrl: server.baseUrl, userId: 'user1', token: server.token }
    const configured = await main.js(`window.electronAPI.rocketChatSettingsSave(${JSON.stringify(settings)})`)
    if (!configured.success) throw new Error('the Rocket.Chat fixture could not be enabled')
    await press(main, '.workspace-indicator')
    if (!await main.until('!!' + q('#workspace-tab-rocketchat'))) throw new Error('no Rocket.Chat workspace tab')
    await press(main, '#workspace-tab-rocketchat')
    const firstRoom = '.rocketchat-rooms [aria-label="채팅방"] .rocketchat-room'
    if (!await main.until('!!' + q(firstRoom))) throw new Error('no Rocket.Chat rooms')
    await press(main, firstRoom)
    const inlineInput = '.rocketchat-picker textarea'
    if (!await main.until(q(inlineInput) + ' && !' + q(inlineInput) + '.disabled')) throw new Error('no inline message input')
    const draft = '별도 창으로 옮겨도 남아 있어야 하는 초안'
    await setDraft(main, inlineInput, draft)
    await press(main, '.rocketchat-picker [aria-label="별도 창에서 열기"]')

    chat = await connect(pageIsChat)
    const panel = id => '#rocketchat-panel-' + id
    const tab = id => '#rocketchat-tab-' + id
    const input = id => panel(id) + ' textarea'
    const active = id => q(tab(id)) + '?.getAttribute("aria-selected") === "true"'
    check('the detached chat is a separate window and restores the inline draft', await chat.until(
      active('room1') + ' && ' + q(input('room1')) + '?.value === ' + JSON.stringify(draft)) &&
      await main.until('!' + q('.rocketchat-picker')))
    await press(chat, '[aria-label="받은 문서.pdf 미리보기"]')
    check('PDF preview works in the detached chat as well', await chat.until(
      q('.rocketchat-attachment-preview iframe[title="받은 문서.pdf"]') + '?.src.startsWith("blob:")'))
    await press(chat, '.rocketchat-attachment-preview [aria-label="미리보기 닫기"]')

    const firstHistory = q(panel('room1') + ' .rocketchat-messages')
    await chat.js(firstHistory + '.scrollTop = 150')
    await press(main, '.rocketchat-rooms [aria-label="채널"] .rocketchat-room')
    check('opening another room adds it as the active tab in the same window', await chat.until(
      active('channel1') + ' && document.querySelectorAll(".rocketchat-window [role=tab]").length === 2'))
    if (!await chat.until(q(input('channel1')) + ' && !' + q(input('channel1')) + '.disabled')) throw new Error('no channel input')
    check('inactive room panels stay mounted, hidden and inert', await chat.js(
      q(panel('room1')) + '.inert && getComputedStyle(' + q(panel('room1')) + ').visibility === "hidden"'))

    const previousReads = server.calls.reads.filter(id => id === 'room1').length
    server.updateSubscription('room1', { unread: 8, userMentions: 0, alert: true })
    server.addIncoming('backgroundRoom', '다른 탭을 읽는 동안 도착한 글')
    check('a background tab receives the message and shows the unread badge', await chat.until(
      '!!' + q(tab('room1') + ' [aria-label="안 읽음 8"]') + ' && !!' +
      q(panel('room1') + ' [data-message-id=backgroundRoom]')))
    await sleep(450)
    check('only the foreground tab can acknowledge reads', server.calls.reads.filter(id => id === 'room1').length === previousReads)

    const sent = '별도 채팅창에서 일반 채널에 보낸 글'
    await setDraft(chat, input('channel1'), sent)
    await press(chat, panel('channel1') + ' button[type=submit]')
    check('sending in a tab posts to the correct room', await chat.until(
      q(panel('channel1') + ' .rocketchat-message-text') + '?.textContent === ' + JSON.stringify(sent)) &&
      [...server.posted.values()].some(message => message.rid === 'channel1' && message.msg === sent))

    await press(main, firstRoom)
    check('opening a room again selects its existing tab and preserves the draft and scroll position', await chat.until(
      active('room1') + ' && document.querySelectorAll(".rocketchat-window [role=tab]").length === 2 && ' +
      q(input('room1')) + '.value === ' + JSON.stringify(draft) + ' && ' + firstHistory + '.scrollTop === 150'))
    await chat.shot('rocketchat-detached-tabs')
    const problems = await pageProblems(chat)
    check('no console errors or CSP refusals in the detached window', problems.length === 0, problems.join(' | '))
    await press(chat, '[aria-label="하나 탭 닫기"]')
    check('closing the active tab leaves the remaining chat open', await chat.until(
      active('channel1') + ' && !' + q(tab('room1'))))
    await press(chat, '.title-bar-close')
    for (let i = 0; i < 30 && server.activeStreams() > 0; i++) await sleep(50)
    check('closing the window releases its room connections', server.activeStreams() === 0 && !(await findPage(pageIsChat, 600)))
    await press(main, '[aria-label="하나 별도 창에서 열기"]')
    check('a room can open directly in a new window from the workspace', Boolean(await findPage(pageIsChat, 5000)))
    await main.js('window.electronAPI.lockApp()')
    check('locking the main app closes the private chat window', !(await findPage(pageIsChat, 1000)))
  } finally {
    chat?.close()
    main.close()
    await server.close()
  }
  finish()
})().catch(error => {
  console.error(error.message)
  process.exit(1)
})
