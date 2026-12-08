const { connect, createChecks, pageProblems, unlock } = require('../support/driver')
const { startRocketChatServer } = require('../support/rocketChatServer')

const { check, finish } = createChecks()
const q = selector => `document.querySelector(${JSON.stringify(selector)})`
const press = (driver, selector) => driver.js(`${q(selector)}.click()`)
const typeDraft = (driver, selector, value) => driver.js(`(() => {
  const input = ${q(selector)}
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(value)})
  input.dispatchEvent(new Event('input', { bubbles: true }))
})()`)

;(async () => {
  const server = await startRocketChatServer()
  const main = await connect()
  let chat
  try {
    server.editIncoming('message59', '서비스 오류를 확인해 주세요. 로그도 첨부했습니다.')
    await unlock(main)
    const config = { enabled: true, baseUrl: server.baseUrl, userId: 'user1', token: server.token }
    if (!(await main.js(`window.electronAPI.rocketChatSettingsSave(${JSON.stringify(config)})`)).success) throw Error('fixture setup failed')
    await press(main, '.workspace-indicator')
    if (!await main.until(`!!${q('#workspace-tab-rocketchat')}`)) throw Error('no Rocket.Chat tab')
    await press(main, '#workspace-tab-rocketchat')
    const room = '.rocketchat-room [title="하나"]'
    if (!await main.until(`!!${q(room)}`)) throw Error('no fixture room')
    await press(main, room)

    const picker = '.rocketchat-picker'
    const panel = '.rocketchat-thread-panel'
    const roomContent = '.rocketchat-room-content'
    const count = `${roomContent} [data-message-id="message56"] .rocketchat-thread-link`
    const roomReply = `${roomContent} [data-message-id="message59"] .rocketchat-thread-link`
    const reply = `${panel} [data-message-id="message59"]`
    const chatDraft = `${picker} [aria-label="로켓챗 메시지"]`
    const threadDraft = `${panel} [aria-label="스레드 답글"]`
    const split = `(() => {
      const room = ${q(roomContent)}?.getBoundingClientRect()
      const thread = ${q(panel)}?.getBoundingClientRect()
      return room?.width > 300 && thread?.width > 300 && Math.abs(room.right - thread.left) < 2 && room.top === thread.top
    })()`
    if (!await main.until(`${q(count)}?.textContent === '답글 1개' && !${q(chatDraft)}?.disabled`)) throw Error('no thread count')
    check('a reply identifies its loaded original author and message without a lookup', await main.until(`
      ${q(roomReply)}?.textContent.includes('원글 · 두리') &&
      ${q(roomReply)}.textContent.includes('로그에는 응답을 기다리는 상태만 남습니다.')`) && server.calls.lookups === 0)
    await main.js(`${q(roomReply)}.scrollIntoView({ block: 'center' })`)
    await main.shot('rocketchat-thread-origin')
    await typeDraft(main, chatDraft, '채팅방 초안')
    await press(main, count)
    check('the count opens the root and only its replies using the thread endpoint', await main.until(`
      ${q(panel + ' [data-message-id="message56"]')} && ${q(reply)} &&
      ${q(panel)}.querySelectorAll('[data-message-id]').length === 2 && !!${q(threadDraft)}
    `) && server.calls.threads.some(call => call.tmid === 'message56' && call.offset === 0))
    check('the room stays on the left with its own composer and the thread opens on the right', await main.until(`
      ${split} && ${q(chatDraft)}?.checkVisibility() && ${q(chatDraft)}?.value === '채팅방 초안' &&
      ${q(count)}?.getAttribute('aria-expanded') === 'true' && ${q(count)}?.getAttribute('aria-controls') === ${q(panel)}?.id
    `))
    await press(main, `${reply} [aria-label="notes.txt 미리보기"]`)
    const attachment = '.rocketchat-attachment-preview'
    check('an attachment loaded with the replies can be opened from the thread', await main.until(`
      ${q(attachment + ' pre')}?.textContent.includes('<query>SELECT 1;</query>')
    `))
    await press(main, `${attachment} [aria-label="미리보기 닫기"]`)
    await typeDraft(main, threadDraft, '같은 스레드에 답장')
    await press(main, `${panel} button[type=submit]`)
    check('a plain reply goes to the same thread', await main.until(`${q(panel)}?.textContent.includes('같은 스레드에 답장')`) &&
      [...server.posted.values()].some(item => item.msg === '같은 스레드에 답장' && item.tmid === 'message56' && item.rid === 'room1'))
    await press(main, `${reply} .rocketchat-thread-quote`)
    check('quoting a reply shows the selected message over the focused composer', await main.until(`
      ${q(panel + ' .rocketchat-reply')}?.textContent.includes('서비스 오류를 확인해 주세요') && document.activeElement === ${q(threadDraft)}
    `))
    await main.js(`${q(count)}.closest('[data-message-id]').scrollIntoView({ block: 'center' })`)
    await main.shot('rocketchat-thread')
    await typeDraft(main, threadDraft, '인용해서 답장')
    await press(main, `${panel} button[type=submit]`)
    check('a quoted reply includes the native quote and its body in the original thread', await main.until(`
      ${q(panel + ' .rocketchat-message-quote')}?.textContent.includes('서비스 오류를 확인해 주세요') &&
      ${q(panel)}.textContent.includes('인용해서 답장')
    `) && [...server.posted.values()].some(item => item.tmid === 'message56' &&
      item.msg === `[ ](${server.baseUrl}/direct/room1?msg=message59)\n인용해서 답장`))
    server.addIncoming('threadIncoming', '스레드에 도착한 답글', { threadId: 'message56' })
    check('the open thread receives new messages', await main.until(`${q(panel + ' [data-message-id="threadIncoming"]')}?.textContent.includes('스레드에 도착한 답글')`))
    server.deleteIncoming('threadIncoming')
    check('a removed reply disappears from the open thread', await main.until(`!${q(panel + ' [data-message-id="threadIncoming"]')}`))

    await press(main, `${roomContent} button[type=submit]`)
    check('the left composer sends to the room while the thread stays open', await main.until(`
      ${split} && ${q(chatDraft)}?.value === '' && ${q(roomContent)}?.textContent.includes('채팅방 초안') &&
      !${q(panel)}?.textContent.includes('채팅방 초안')
    `) && [...server.posted.values()].some(item => item.msg === '채팅방 초안' && !item.tmid))
    await typeDraft(main, chatDraft, '채팅방 초안')

    await typeDraft(main, threadDraft, '창 크기를 바꿔도 남는 답글')
    await main.send('Emulation.setDeviceMetricsOverride', { width: 600, height: 720, deviceScaleFactor: 1, mobile: false })
    check('a narrow conversation shows a single readable thread with its draft', await main.until(`
      ${q(roomContent)}?.hidden && ${q(panel)}.clientWidth === ${q('.rocketchat-conversation')}.clientWidth &&
      ${q(threadDraft)}?.value === '창 크기를 바꿔도 남는 답글'
    `))
    await main.shot('rocketchat-thread-narrow')
    await main.send('Emulation.clearDeviceMetricsOverride')
    check('widening restores both panes and both drafts', await main.until(`
      ${split} && ${q(chatDraft)}?.value === '채팅방 초안' && ${q(threadDraft)}?.value === '창 크기를 바꿔도 남는 답글'
    `))

    await main.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await main.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    check('Escape returns to the room with its draft and focus on the thread button', await main.until(`
      !${q(panel)} && ${q(chatDraft)}?.value === '채팅방 초안' && document.activeElement === ${q(count)}
    `))
    const newRoot = '[data-message-id="message55"]'
    await main.js(`(() => {
      const row = ${q(newRoot)}
      row.scrollIntoView({ block: 'center' })
      row.focus()
      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }))
    })()`)
    await main.pick('스레드 열기')
    check('the message menu opens a thread with no previous replies', await main.until(`
      !!${q(panel + ' ' + newRoot)} && ${q(panel)}?.querySelectorAll('[data-message-id]').length === 1 && !!${q(threadDraft)}
    `))
    await press(main, `${panel} [aria-label="스레드 닫기"]`)

    const oldRoot = '[data-message-id="message2"]'
    const oldReply = `${roomContent} [data-message-id="oldThreadReply"] .rocketchat-thread-link`
    const lookupsBeforeOldReply = server.calls.lookups
    server.addIncoming('oldThreadReply', '예전 원글에 새 답글을 남깁니다.', { threadId: 'message2' })
    check('a reply to an unloaded original offers to open it without a background lookup', await main.until(`
      ${q(oldReply)}?.textContent.includes('원글 열기') && !${q(roomContent + ' ' + oldRoot)}`) &&
      server.calls.lookups === lookupsBeforeOldReply)
    await press(main, oldReply)
    check('opening the older thread supplies its actual author and text next to the room reply', await main.until(`
      ${q(panel + ' ' + oldRoot)} && ${q(oldReply)}?.textContent.includes('원글 · 두리') &&
      ${q(oldReply)}.textContent.includes('테스트 메시지 2')`) && server.calls.lookups === lookupsBeforeOldReply + 1)
    await press(main, `${panel} [aria-label="스레드 닫기"]`)
    server.editIncoming('message2', '예전 스레드의 수정된 원글')
    check('a previously opened original remains identified and reflects live edits after closing its thread', await main.until(`
      !${q(panel)} && ${q(oldReply)}?.textContent.includes('예전 스레드의 수정된 원글') && !${q(roomContent + ' ' + oldRoot)}`))
    server.deleteIncoming('message2')
    check('a deleted original clears its preview from the reply', await main.until(`
      ${q(oldReply)}?.textContent.includes('원글 열기') && !${q(oldReply)}.textContent.includes('예전 스레드의 수정된 원글')`))

    await press(main, `${picker} [aria-label="별도 창에서 열기"]`)
    chat = await connect(target => target.url.includes('rocketChatMode=true'))
    const replyLink = `[data-message-id="message59"] .rocketchat-thread-link`
    if (!await chat.until(`${q(replyLink)}?.textContent.includes('원글 · 두리')`)) throw Error('no reply preview in the detached room')
    await chat.js(`localStorage.setItem('ezshell.rocketchat.theme', 'chat-kakao');
      window.dispatchEvent(new StorageEvent('storage', { key: 'ezshell.rocketchat.theme' }))`)
    await press(chat, replyLink)
    check('the reply opens the same thread with the chat theme in the detached window', await chat.until(`
      ${split} && ${q(panel + ' [data-message-id="message56"]')} && ${q(panel)}?.textContent.includes('인용해서 답장') &&
      ${q(panel)}.closest('.rocketchat-picker')?.dataset.chatTheme === 'chat-kakao' &&
      getComputedStyle(${q(panel + ' h3')}).color === getComputedStyle(${q('.rocketchat-window-room[data-active="true"] .modal-title')}).color
    `))
    check('the narrow pane uses the bubble width for the quote and places its actions below', await chat.until(`(() => {
      const quote = ${q(panel + ' .rocketchat-message-quote')}
      const bubble = quote?.closest('.rocketchat-message-bubble')
      const actions = bubble?.nextElementSibling
      return quote?.clientWidth >= 130 && quote.scrollHeight === quote.clientHeight &&
        actions.getBoundingClientRect().top >= bubble.getBoundingClientRect().bottom
    })()`))
    await chat.shot('rocketchat-thread-detached')
    check('no Rocket.Chat console errors or CSP refusals', (await pageProblems(main)).length === 0 && (await pageProblems(chat)).length === 0)
  } finally {
    chat?.close()
    main.close()
    await server.close()
  }
  finish()
})().catch(error => { console.error(error); process.exitCode = 1 })
