const { connect, createChecks, findPage, pageProblems, selectThemeTab, SET, sleep, unlock } = require('../support/driver')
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
    await press(main, '.title-bar-btn[title="설정"]')
    const themeCategory = `[...document.querySelectorAll('.settings-tabs-list [role=tab]')].find(tab => tab.textContent.trim() === '테마')`
    if (!await main.until('!!' + themeCategory)) throw new Error('no theme settings')
    await main.js(`${themeCategory}.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`)
    await selectThemeTab(main, '앱 테마')
    const originalThemeName = await main.js(`${q('.theme-card-main[aria-pressed=true] .theme-name')}.textContent`)
    await main.js(`[...document.querySelectorAll('.theme-action-btn')].find(button => button.textContent.trim() === '커스텀 테마 만들기').click()`)
    if (!await main.until('!!' + q('#theme-editor-name'))) throw new Error('no theme editor')
    await main.js(`(${SET})(${q('#theme-editor-name')}, '로켓챗 테스트 테마')`)
    await main.js(`(${SET})(${q('.theme-editor-color-grid .color-picker-text')}, '#172733')`)
    await press(main, '.theme-editor-btn-primary')
    if (!await main.until(`document.documentElement.dataset.theme.startsWith('custom-')`)) throw new Error('custom theme was not saved')
    const customThemeId = await main.js('document.documentElement.dataset.theme')
    await main.js(`[...document.querySelectorAll('.theme-card-main')].find(card => card.querySelector('.theme-name').textContent === ${JSON.stringify(originalThemeName)}).click()`)
    await press(main, '.settings-modal [aria-label="설정 닫기"]')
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
    server.addIncoming('discussionAvatar', '@7024 @7025 @7026 @7031\n프로필 사진 테스트', {
      roomId: 'discussion1', username: 'duri', name: '두리',
      mentions: [
        { _id: 'user4', username: '7024', name: 'SI 기획팀 김테스트 책임' },
        { _id: 'user6', username: '7025', name: 'SI 개발팀 박예제 선임' },
        { _id: 'user7', username: '7026', name: 'SI 운영팀 이샘플 선임' },
        { _id: 'user5', username: '7031' }
      ]
    })
    const discussionMessage = '[data-message-id="discussionAvatar"]'
    const senderAvatar = discussionMessage + ' button.rocketchat-avatar'
    if (!await main.until('!!' + q(senderAvatar))) throw new Error('no new discussion avatar')
    await main.js(`${q(senderAvatar)}.scrollIntoView({ block: 'center' })`)
    check('the discussion shows the sender avatar by the message', await main.until(
      `${q(senderAvatar + ' img')}?.naturalWidth > 0`))
    const mentionLabels = ['@SI 기획팀 김테스트 책임', '@SI 개발팀 박예제 선임', '@SI 운영팀 이샘플 선임', '@7031']
    const bubble = q(discussionMessage + ' .rocketchat-message-bubble')
    const narrowMentions = await main.js(`(() => {
      const bubble = ${bubble}
      const originalWidth = bubble.style.maxInlineSize
      const labels = [...bubble.querySelectorAll('.rocketchat-message-mention')]
      try {
        bubble.style.maxInlineSize = '205px'
        const bounds = bubble.getBoundingClientRect()
        const mentionBounds = labels.map(label => label.getBoundingClientRect())
        return {
          labels: labels.map(label => label.textContent),
          boxed: labels.every(label => getComputedStyle(label).borderTopStyle === 'solid'),
          wrapped: mentionBounds.some(mention => mention.top > mentionBounds[0].bottom),
          inside: mentionBounds.every(mention => mention.left >= bounds.left && mention.right <= bounds.right),
        }
      } finally {
        bubble.style.maxInlineSize = originalWidth
      }
    })()`)
    check('a live message shows each named mention and unnamed handle in a separate box that wraps',
      JSON.stringify(narrowMentions.labels) === JSON.stringify(mentionLabels) &&
      narrowMentions.boxed && narrowMentions.wrapped && narrowMentions.inside)
    check('mention boxes preserve the spaces and newline in the visible text', await main.js(
      `${q(discussionMessage + ' .rocketchat-message-text')}?.textContent === ${JSON.stringify(mentionLabels.join(' ') + '\n프로필 사진 테스트')}`))
    await main.shot('rocketchat-mention-boxes')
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
    check('the detached chat shows messages directly below the room header', await chat.until(
      `Math.abs(${q(panel('room1') + ' .rocketchat-picker-header')}?.getBoundingClientRect().bottom -
        ${q(panel('room1') + ' .rocketchat-transcript')}?.getBoundingClientRect().top) < 1 && !!` +
      q(panel('room1') + ' [data-message-id="message59"]')))
    const themeTrigger = q(panel('room1') + ' [aria-label^="채팅 테마"]')
    const chooseTheme = async name => {
      const choice = `[...${q(panel('room1'))}.querySelectorAll('[role=menuitemradio]')].find(option => option.textContent.trim() === ${JSON.stringify(name)})`
      await chat.click(...await chat.center(themeTrigger))
      if (!await chat.until('!!' + choice)) throw new Error(`${name} did not appear in the detached picker`)
      await chat.js(`${choice}.scrollIntoView({ block: 'nearest' })`)
      await chat.click(...await chat.center(choice))
    }
    const windowColors = `(() => {
      const getBackground = selector => getComputedStyle(document.querySelector(selector)).backgroundColor
      return [
        getComputedStyle(document.body).colorScheme,
        getBackground('.rocketchat-window'),
        getBackground('.rocketchat-window > .title-bar'),
        getBackground('.rocketchat-window-sidebar .rocketchat-room-group'),
        getBackground('.rocketchat-window-tab[data-active="true"]'),
        getBackground('#rocketchat-panel-room1 .rocketchat-messages')
      ]
    })()`
    const appWindowColors = await chat.js(windowColors)
    const mainBackground = await main.js('getComputedStyle(document.body).backgroundColor')
    await chooseTheme('로켓챗 테스트 테마')
    check('a custom theme made in app settings applies to detached chat and saves across windows', await chat.until(`
      ${q(panel('room1'))}?.dataset.chatTheme === ${JSON.stringify(customThemeId)} &&
      getComputedStyle(${q(panel('room1'))}).getPropertyValue('--bg-primary').trim() === '#172733' &&
      document.documentElement.dataset.theme !== ${JSON.stringify(customThemeId)}`) &&
      await main.js(`localStorage.getItem('ezshell.rocketchat.theme')`) === customThemeId)
    await chat.shot('rocketchat-custom-theme')
    await chooseTheme('카톡 모드')
    const kakaoColors = ['light', 'rgb(255, 255, 255)', 'rgb(234, 240, 247)', 'rgb(234, 240, 247)', 'rgb(245, 248, 252)', 'rgb(245, 248, 252)']
    check('a chat preset repaints the whole detached window including its title, room list and tabs', await chat.until(`
      ${q('.rocketchat-window')}?.dataset.chatTheme === 'chat-kakao' &&
      JSON.stringify(${windowColors}) === ${JSON.stringify(JSON.stringify(kakaoColors))}`) &&
      await main.js('getComputedStyle(document.body).backgroundColor') === mainBackground)
    await chat.shot('rocketchat-detached-full-theme')
    await press(chat, '[aria-label="받은 문서.pdf 미리보기"]')
    check('PDF preview works in the detached chat as well', await chat.until(
      q('.rocketchat-attachment-preview iframe[title="받은 문서.pdf"]') + '?.src.startsWith("blob:")'))
    await press(chat, '.rocketchat-attachment-preview [aria-label="미리보기 닫기"]')
    await press(chat, '[aria-label="받은 표.xlsx 미리보기"]')
    const attachmentPreview = q('.rocketchat-attachment-preview')
    check('an attachment dialog outside the chat panel inherits the detached palette', await chat.until(`
      ${attachmentPreview} && !${attachmentPreview}.closest('.rocketchat-window') &&
      getComputedStyle(${attachmentPreview}).backgroundColor === 'rgb(255, 255, 255)' &&
      getComputedStyle(${attachmentPreview}).colorScheme === 'light'`))
    const workbookPreview = '.rocketchat-attachment-preview .office-sheets'
    const cellPicture = workbookPreview + ' [aria-label="C3 이미지 보기"]'
    check('the attached workbook displays both kinds of embedded sheet pictures', await chat.until(
      `${q(workbookPreview + ' [aria-label="B2 이미지 보기"] img')}?.naturalWidth > 0 && ${q(cellPicture + ' img')}?.naturalWidth > 0`))
    await chat.click(...await chat.center(q(cellPicture)))
    const pictureDialog = '.office-sheet-image-dialog'
    check('the enlarged picture is visible on top of the attached workbook', await chat.until(`(() => {
      const img = ${q(pictureDialog + ' img')}
      if (!img?.naturalWidth) return false
      const rect = img.getBoundingClientRect()
      return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === img
    })()`))
    await press(chat, pictureDialog + ' [aria-label="이미지 닫기"]')
    check('closing a sheet picture returns focus to the workbook without closing it', await chat.until(
      `!${q(pictureDialog)} && document.activeElement === ${q(cellPicture)}`))
    const longCell = workbookPreview + ' [aria-label="D2 셀 내용 보기"]'
    const textDialog = '.office-sheet-value-dialog'
    await chat.click(...await chat.center(q(longCell)))
    check('a sheet cell opens its text above the attachment preview', await chat.until(`(() => {
      const body = ${q(textDialog + ' .office-sheet-value-body')}
      if (!body?.textContent.endsWith('마지막 값 <확인>')) return false
      const rect = body.getBoundingClientRect()
      return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === body
    })()`))
    await press(chat, textDialog + ' [aria-label="셀 내용 닫기"]')
    check('closing the cell text returns focus to the selected cell in the attachment', await chat.until(
      `!${q(textDialog)} && document.activeElement === ${q(longCell)}`))
    const linkedCell = workbookPreview + ' [aria-label="C2 셀 내용 보기"]'
    await chat.click(...await chat.center(q(linkedCell)))
    check('the named link in an attached workbook exposes its destination', await chat.until(
      `${q(textDialog + ' .preview-web-address')}?.textContent === 'https://example.invalid/preview-guide'`))
    await chat.click(...await chat.center(q(textDialog + ' .preview-web-link button')))
    check('the browser action is available in detached chat and leaves the attachment open', await chat.until(
      `!${q(textDialog)} && !!${attachmentPreview} && document.activeElement === ${q(linkedCell)}`))
    await press(chat, '.rocketchat-attachment-preview [aria-label="미리보기 닫기"]')
    await chooseTheme('앱 테마 따르기')
    check('following the app restores its palette throughout the detached window', await chat.until(`
      ${q('.rocketchat-window')}?.dataset.chatTheme === 'app' &&
      !document.body.style.getPropertyValue('--bg-primary') &&
      JSON.stringify(${windowColors}) === ${JSON.stringify(JSON.stringify(appWindowColors))}`))
    await chat.shot('rocketchat-history-no-count')
    await press(chat, '[aria-label="받은 화면.png 이미지 보기"]')
    const imageStage = q('.rocketchat-image-stage')
    await chat.until(`${imageStage}?.querySelector('img')?.naturalWidth === 256 && !${q('[aria-label="이미지 확대"]')}?.disabled`)
    const [imageX, imageY] = await chat.center(imageStage)
    const detachedZoom = await chat.js('window.electronAPI.getAppZoomFactor()')
    await chat.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: imageX, y: imageY, deltaX: 0, deltaY: -120, modifiers: 2 })
    check('Ctrl-wheel zooms only the image in detached chat', await chat.until(
      `!!${q('[aria-label="화면에 맞추기 (125%)"]')}`) && await chat.js('window.electronAPI.getAppZoomFactor()') === detachedZoom)
    await press(chat, '.rocketchat-attachment-preview [aria-label="이미지 보기 닫기"]')

    const downloadsBeforeQuickRequest = server.calls.downloads.length
    const quickMessage = q(panel('room1') + ' [data-message-id="message59"]')
    await chat.js(`${quickMessage}.scrollIntoView({ block: 'center' })`)
    await chat.click(...await chat.center(quickMessage + '.querySelector(".rocketchat-message-text")'), 'right')
    const quickRequest = `[...document.querySelectorAll('.terminal-menu [role="menuitem"]')].find(item => item.textContent.trim() === 'AI 바로요청')`
    if (!await chat.until('!!' + quickRequest)) throw new Error('The detached chat did not offer AI 바로요청')
    await chat.shot('rocketchat-quick-task-menu')
    await chat.click(...await chat.center(quickRequest))
    const agentDialog = '.copied-text-agent-dialog'
    check('a detached message starts an agent request with its masked body and attachments already selected', await chat.until(`
      ${q(agentDialog + ' textarea')}?.value.includes('password: ***') &&
      !${q(agentDialog + ' textarea')}.value.includes('fixture-private') &&
      [...document.querySelectorAll('${agentDialog} .rocketchat-agent-file')].some(file =>
        file.textContent.includes('상태표.bin') && file.querySelector('input').checked) &&
      !${q(panel('room1') + ' .rocketchat-selection-bar')}`) && server.calls.downloads.length === downloadsBeforeQuickRequest)
    await press(chat, agentDialog + ' .modal-actions .btn-secondary')
    check('cancelling the quick request restores the conversation and its draft', await chat.until(`
      !${q(agentDialog)} && ${active('room1')} && ${q(input('room1'))}?.value === ${JSON.stringify(draft)}`))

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
    check('sending in a tab posts the username and displays the confirmed mention by name', await chat.until(
      `${q(panel('channel1') + ' .rocketchat-message-text')}?.textContent === ${JSON.stringify('별도 채팅창에서 @하나 확인해 주세요')} &&
      ${q(panel('channel1') + ' .rocketchat-message-mention')}?.textContent === '@하나'`) &&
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

    chat.close()
    const showChat = '[aria-label="로켓챗 별도 창 열기"]'
    const railChat = '#workspace-rail-rocketchat'
    await press(main, '.workspace-header [aria-label="작업 공간 닫기"]')
    check('collapsing the workspace puts Rocket.Chat after Run on the right rail', await main.until(`
      ${q(railChat)}?.previousElementSibling?.id === 'workspace-rail-run' && !${q(showChat)}
    `))
    await press(main, railChat)
    check('opening Rocket.Chat from the rail restores the separate-window action', await main.until(`
      ${q('#workspace-tab-rocketchat')}?.getAttribute('aria-selected') === 'true' && !${q('.workspace-rail')} && !!${q(showChat)}
    `))
    const favorite = '[aria-label="자료 즐겨찾기"]'
    const discussionSection = '[aria-label="토론"] .rocketchat-room-group-title'
    await press(main, '[aria-label="채널 위로 이동"]')
    await press(main, favorite)
    await press(main, discussionSection)
    await press(main, showChat)
    chat = await connect(pageIsChat)
    const sidebar = '.rocketchat-window-sidebar'
    const sideRoom = name => `${sidebar} .rocketchat-room :is([title="${name}"], [data-held-title="${name}"])`
    check('the workspace header opens the whole chat without opening a room first', await chat.until(
      `!!${q(sidebar + ' .rocketchat-rooms')} && !${q('.rocketchat-window-tab [role="tab"]')} &&
      ${q('.rocketchat-window-body')}?.textContent.includes('왼쪽 목록에서 대화를 선택')`))
    check('the room list is on the left and uses the account’s order, collapsed sections and favorites', await chat.until(`
      ${q(sidebar)}?.getBoundingClientRect().right === ${q('.rocketchat-window-body')}?.getBoundingClientRect().left &&
      [...document.querySelectorAll('${sidebar} section')].map(section => section.getAttribute('aria-label')).join() === '채팅방,채널,토론' &&
      ${q(sidebar + ' ' + discussionSection)}?.getAttribute('aria-expanded') === 'false' &&
      ${q(sidebar + ' [aria-label="채널"] .rocketchat-room-name')}?.textContent === '자료' &&
      ${q(sidebar + ' ' + favorite)}?.getAttribute('aria-pressed') === 'true'`))
    await press(chat, sidebar + ' ' + discussionSection)
    await press(chat, sidebar + ' ' + favorite)
    check('changing a section or favorite in the detached list also updates the workspace', await main.until(
      `${q(discussionSection)}?.getAttribute('aria-expanded') === 'true' && ${q(favorite)}?.getAttribute('aria-pressed') === 'false'`))
    await press(chat, sideRoom('하나'))
    check('picking a room in the detached list opens its tab and highlights the room', await chat.until(
      `${active('room1')} && ${q(sideRoom('하나'))}?.closest('button').getAttribute('aria-current') === 'true' &&
       !!${q(panel('room1') + ' [data-message-id="message59"]')}`))
    await setDraft(chat, input('room1'), '왼쪽 목록을 오갈 때 보존할 초안')
    await press(chat, sideRoom('일반'))
    check('a second room opens from the list in the same window', await chat.until(
      `${active('channel1')} && !!${q(tab('room1'))}`))
    await press(chat, sideRoom('하나'))
    await press(main, showChat)
    check('reopening the standalone view keeps the existing tabs, active room and draft', await chat.until(
      `${active('room1')} && ${q(input('room1'))}?.value === '왼쪽 목록을 오갈 때 보존할 초안' &&
       document.querySelectorAll('.rocketchat-window-tab [role="tab"]').length === 2`))
    await chat.shot('rocketchat-detached-room-list')
    await press(chat, '.title-bar-close')
    check('the standalone window can close without closing the workspace', !(await findPage(pageIsChat, 1200)) && Boolean(await main.js(q(showChat) + ' !== null')))
    await press(main, '[aria-label="하나 별도 창에서 열기"]')
    check('a room can open directly in a new window from the workspace', Boolean(await findPage(pageIsChat, 5000)))
    chat.close()
    chat = await connect(pageIsChat)
    const detachedUrl = `${server.baseUrl}/notes#detached`
    server.addIncoming('detachedLink', detachedUrl, { roomId: 'room1' })
    const detachedLink = '[data-message-id="detachedLink"] .rocketchat-markdown-link'
    if (!await chat.until(`!!${q(detachedLink)}`)) throw Error('the detached conversation did not show the web link')
    await press(chat, detachedLink)
    const internalChoice = `[...document.querySelectorAll('.rocketchat-link-menu [role="menuitem"]')].find(item => item.textContent.trim() === 'ezShell 브라우저로 이동')`
    if (!await chat.until(`!!${internalChoice}`)) throw Error('the detached link menu did not open')
    await chat.click(...await chat.center(internalChoice))
    check('a link from detached chat opens a browser tab in the main window and keeps the room open',
      await main.until(`${q('.browser-review-address input')}?.value === ${JSON.stringify(detachedUrl)}`) &&
      await chat.js(`!!${q(detachedLink)} && !${q('.rocketchat-link-menu')}`))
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
