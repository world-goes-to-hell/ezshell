const { connect, createChecks, findPage, pageProblems, sleep, unlock } = require('../support/driver')
const { startRocketChatServer } = require('../support/rocketChatServer')

const { check, finish } = createChecks()
const pageIsChat = target => target.url.includes('rocketChatMode=true')
const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
const press = (driver, selector) => driver.js(q(selector) + '.click()')
const setDraft = (driver, selector, text, caret = text.length) => driver.js(`(() => {
  const input = ${q(selector)}
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(text)})
  input.setSelectionRange(${caret}, ${caret})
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
    const roomImage = name => `${q(`.rocketchat-room-name[title="${name}"]`)}?.closest('button').querySelector('.rocketchat-picture img')`
    check('the room list shows the DM peer and channel images with initials for missing photos', await main.until(
      `${roomImage('하나')}?.naturalWidth > 0 && ${roomImage('일반')}?.naturalWidth > 0 &&
      ${q('.rocketchat-room-name[title="둘"]')}?.closest('button').querySelector('.rocketchat-picture')?.textContent === '둘'`))
    await main.shot('rocketchat-room-avatars')
    await press(main, '.rocketchat-room [title="검토 토론"]')
    const discussionAuthor = '.rocketchat-author[aria-label="하나 프로필 보기"]'
    if (!await main.until('!!' + q(discussionAuthor))) throw new Error('no discussion profile')
    server.addIncoming('discussionAvatar', '프로필 사진 테스트', { roomId: 'discussion1', username: 'duri', name: '두리' })
    const senderAvatar = '[data-message-id="discussionAvatar"] button.rocketchat-avatar'
    if (!await main.until('!!' + q(senderAvatar))) throw new Error('no new discussion avatar')
    await main.js(`${q(senderAvatar)}.scrollIntoView({ block: 'center' })`)
    check('the discussion shows the sender avatar by the message', await main.until(
      `${q(senderAvatar + ' img')}?.naturalWidth > 0`))
    const mentionPopup = '.rocketchat-mention-popup'
    const inlineInput = '.rocketchat-picker textarea'
    await main.js(`${q(inlineInput)}.focus()`)
    await setDraft(main, inlineInput, '@두')
    check('typing a Korean name after @ finds a member of the discussion', await main.until(
      `${q(mentionPopup + ' [role=option]')}?.textContent === '두리@duri'`))
    await main.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await main.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    check('Escape closes only the mention list and preserves the inline draft', await main.until(
      `!${q(mentionPopup)} && ${q(inlineInput)}?.value === '@두'`))
    await setDraft(main, inlineInput, '')
    await press(main, discussionAuthor)
    const profile = '.rocketchat-profile'
    const openDirect = profile + ' .btn-primary'
    check('clicking an author in a discussion shows the display name and account before starting a DM', await main.until(
      `${q(profile + ' .rocketchat-profile-name')}?.textContent === '하나' &&
      ${q(profile + ' p')}?.textContent === '@hana' && ${q(profile + ' .rocketchat-profile-picture img')}?.naturalWidth > 0`) &&
      server.calls.avatars.filter(path => path === '/avatar/hana').length === 1 &&
      server.calls.directRooms.length === 0)
    await press(main, openDirect)
    check('starting a DM from a discussion opens the existing conversation inline', await main.until(
      '!' + q(profile) + ' && ' + q('.rocketchat-picker-header .modal-title') + '?.textContent.includes("하나") && !!' +
      q('.rocketchat-message[data-message-id="message59"]')) && server.calls.directRooms.join() === 'hana')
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
    await press(chat, '[aria-label="받은 화면.png 이미지 보기"]')
    const imageStage = q('.rocketchat-image-stage')
    await chat.until(`${imageStage}?.querySelector('img')?.naturalWidth === 256 && !${q('[aria-label="이미지 확대"]')}?.disabled`)
    const [imageX, imageY] = await chat.center(imageStage)
    const detachedZoom = await chat.js('window.electronAPI.getAppZoomFactor()')
    await chat.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: imageX, y: imageY, deltaX: 0, deltaY: -120, modifiers: 2 })
    check('Ctrl-wheel zooms only the image in detached chat', await chat.until(
      `!!${q('[aria-label="화면에 맞추기 (125%)"]')}`) && await chat.js('window.electronAPI.getAppZoomFactor()') === detachedZoom)
    await press(chat, '.rocketchat-attachment-preview [aria-label="이미지 보기 닫기"]')

    const firstHistory = q(panel('room1') + ' .rocketchat-messages')
    const firstJump = q(panel('room1') + ' .rocketchat-jump-latest')
    await chat.js(firstHistory + '.scrollTop = 150')
    check('reading earlier messages in a detached tab shows Last', await chat.until(
      firstJump + '?.textContent.trim() === "마지막으로 이동"'))
    await press(main, '.rocketchat-rooms [aria-label="채널"] .rocketchat-room')
    check('opening another room adds it as the active tab in the same window', await chat.until(
      active('channel1') + ' && document.querySelectorAll(".rocketchat-window [role=tab]").length === 2'))
    if (!await chat.until(q(input('channel1')) + ' && !' + q(input('channel1')) + '.disabled')) throw new Error('no channel input')
    check('inactive room panels stay mounted, hidden and inert', await chat.js(
      q(panel('room1')) + '.inert && getComputedStyle(' + q(panel('room1')) + ').visibility === "hidden"'))

    const previousReads = server.calls.reads.filter(id => id === 'room1').length
    const unopened = '.rocketchat-window-unopened'
    const unopenedCount = q(unopened + ' .rocketchat-count')
    const unopenedMenu = '.rocketchat-window-unopened-menu'
    server.updateSubscription('room1', { unread: 8, userMentions: 0, alert: true })
    server.addIncoming('backgroundRoom', '다른 탭을 읽는 동안 도착한 글')
    check('a background tab receives the message and shows the unread badge', await chat.until(
      '!!' + q(tab('room1') + ' [aria-label="안 읽음 8"]') + ' && !!' +
      q(panel('room1') + ' [data-message-id=backgroundRoom]') + ' && !' + q(unopened)))
    await sleep(450)
    check('only the foreground tab can acknowledge reads', server.calls.reads.filter(id => id === 'room1').length === previousReads)

    const sent = '별도 채팅창에서 @hana 확인해 주세요'
    const partial = '별도 채팅창에서 @하 확인해 주세요'
    await chat.js(`${q(input('channel1'))}.focus()`)
    await setDraft(chat, input('channel1'), partial, partial.indexOf(' 확인'))
    check('the channel composer offers a matching username at the caret', await chat.until(
      `${q(mentionPopup + ' [role=option]')}?.textContent === '하나@hana'`))
    await chat.shot('rocketchat-mention-list')
    await chat.enter()
    check('Enter inserts the mention and preserves the surrounding draft without sending', await chat.until(
      `${q(input('channel1'))}.value === ${JSON.stringify(sent)} && !${q(mentionPopup)}`) &&
      ![...server.posted.values()].some(message => message.rid === 'channel1'))
    await press(chat, panel('channel1') + ' button[type=submit]')
    check('sending in a tab posts to the correct room and styles the confirmed mention', await chat.until(
      `${q(panel('channel1') + ' .rocketchat-message-text')}?.textContent === ${JSON.stringify(sent)} &&
      ${q(panel('channel1') + ' .rocketchat-message-mention')}?.textContent === '@hana'`) &&
      [...server.posted.values()].some(message => message.rid === 'channel1' && message.msg === sent))

    await press(main, firstRoom)
    check('opening a room again selects its existing tab and preserves the draft and scroll position', await chat.until(
      active('room1') + ' && document.querySelectorAll(".rocketchat-window [role=tab]").length === 2 && ' +
      q(input('room1')) + '.value === ' + JSON.stringify(draft) + ' && ' + firstHistory + '.scrollTop === 150'))
    check('a message received in the background changes the restored tab’s jump to Latest', await chat.until(
      firstJump + '?.textContent.trim() === "최신 글로 이동"'))
    const tabOrder = `[...document.querySelectorAll('.rocketchat-window-tabs [role="tab"]')].map(tab => tab.id).join()`
    const firstTabContainer = `${q(tab('room1'))}.closest('.rocketchat-window-tab')`
    await chat.js(`(() => {
      const source = ${q(tab('channel1'))}
      const target = ${firstTabContainer}
      const dataTransfer = new DataTransfer()
      const options = { bubbles: true, cancelable: true, dataTransfer, clientX: target.getBoundingClientRect().left + 2 }
      source.dispatchEvent(new DragEvent('dragstart', options))
      target.dispatchEvent(new DragEvent('dragover', options))
      window.rocketTabDrag = { source, target, options }
    })()`)
    check('dragging a chat tab marks the intended edge', await chat.until(`${firstTabContainer}.dataset.dropEdge === 'before'`))
    await chat.js(`(() => {
      const { source, target, options } = window.rocketTabDrag
      target.dispatchEvent(new DragEvent('drop', options))
      source.dispatchEvent(new DragEvent('dragend', options))
      delete window.rocketTabDrag
    })()`)
    check('moving a tab leaves the active chat, draft and scroll position intact', await chat.until(
      `${tabOrder} === 'rocketchat-tab-channel1,rocketchat-tab-room1' && ${active('room1')} &&
      ${q(input('room1'))}.value === ${JSON.stringify(draft)} && ${firstHistory}.scrollTop === 150`))
    await chat.js(`${q(tab('room1'))}.focus()`)
    await chat.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37, modifiers: 1 })
    await chat.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37, modifiers: 1 })
    check('Alt and an arrow key move the focused tab and keep focus on it', await chat.until(
      `${tabOrder} === 'rocketchat-tab-room1,rocketchat-tab-channel1' && document.activeElement === ${q(tab('room1'))}`))
    await chat.shot('rocketchat-detached-tabs')
    await press(chat, '[aria-label="하나 탭 닫기"]')
    check('closing the active tab leaves the remaining chat open', await chat.until(
      active('channel1') + ' && !' + q(tab('room1'))))
    server.addIncoming('channelProfile', '채널에서 만난 동료', { roomId: 'channel1', username: 'duri', name: '두리' })
    const avatar = panel('channel1') + ' [data-message-id="channelProfile"] button.rocketchat-avatar'
    if (!await chat.until('!!' + q(avatar))) throw new Error('no channel profile')
    await press(chat, avatar)
    await chat.shot('rocketchat-direct-message-profile')
    await press(chat, openDirect)
    check('starting a new DM from a channel avatar opens a new tab in the same window', await chat.until(
      active('dmDuri') + ' && !!' + q(tab('channel1')) + ' && !!' + q(input('dmDuri'))) &&
      server.calls.directRooms.join() === 'hana,duri')
    await press(chat, tab('channel1'))
    await press(chat, avatar)
    await press(chat, openDirect)
    check('starting the same DM again selects its tab without duplicating the conversation', await chat.until(
      active('dmDuri') + ' && document.querySelectorAll(".rocketchat-window [role=tab]").length === 2') &&
      server.calls.directRooms.join() === 'hana,duri,duri')

    server.updateSubscription('room1', { unread: 0, alert: false })
    server.updateSubscription('room2', { unread: 3, alert: true })
    check('the tab bar shows the unread message count from one unopened room', await chat.until(`${unopenedCount}?.textContent === '3'`))
    await press(chat, unopened)
    check('one unopened unread room opens and focuses a tab immediately', await chat.until(
      active('room2') + ' && document.activeElement === ' + q(tab('room2')) + ' && !' + q(unopenedMenu) + ' && !' + q(unopened)))

    server.updateSubscription('discussion1', { unread: 2, alert: true })
    server.updateSubscription('channel2', { unread: 4, alert: true })
    check('the button sums unread messages across unopened rooms', await chat.until(`${unopenedCount}?.textContent === '6'`))
    const unopenedButton = await chat.center(q(unopened))
    if (!unopenedButton) throw new Error('no unread rooms button')
    await chat.click(...unopenedButton)
    const menuItems = `Array.from(${q(unopenedMenu)}?.querySelectorAll('[role="menuitem"]') ?? [])`
    check('several unread rooms show their names and counts before opening a tab', await chat.until(`
      ${menuItems}.length === 2 && ${menuItems}.some(item => item.textContent.includes('검토 토론') && item.textContent.endsWith('2')) &&
      ${menuItems}.some(item => item.textContent.includes('자료') && item.textContent.endsWith('4')) && ${active('room2')}`))
    await chat.shot('rocketchat-unopened-room-alerts')
    await chat.js(`${menuItems}.find(item => item.textContent.includes('검토 토론')).click()`)
    check('choosing a room opens a tab and lowers the total by that room’s unread count', await chat.until(
      `${active('discussion1')} && document.activeElement === ${q(tab('discussion1'))} && !${q(unopenedMenu)} && ${unopenedCount}?.textContent === '4'`))
    server.updateSubscription('channel2', { unread: 0, alert: true })
    check('an unopened room with an alert but no unread count uses a dot', await chat.until(
      '!!' + q(unopened + ' .rocketchat-room-alert') + ' && !' + unopenedCount))
    server.updateSubscription('channel2', { alert: false })
    check('the button hides after the last unopened alert is cleared', await chat.until('!' + q(unopened)))
    const problems = await pageProblems(chat)
    check('no console errors or CSP refusals in the detached window', problems.length === 0, problems.join(' | '))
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
