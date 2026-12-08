const fs = require('node:fs')
const path = require('node:path')
const { connect, createChecks, openLocalAgent, pageProblems, SET, sleep, unlock } = require('../support/driver')
const { startRocketChatServer } = require('../support/rocketChatServer')

const { check, finish } = createChecks()
const profile = process.env.E2E_PROFILE

async function readInbox(id) {
  const reply = path.join(profile, id + '-mcp-response')
  fs.rmSync(reply, { force: true })
  fs.writeFileSync(path.join(profile, id + '-mcp-request'), JSON.stringify({ name: 'read_inbox', arguments: {} }))
  for (let i = 0; i < 150; i++) {
    if (fs.existsSync(reply)) {
      const result = JSON.parse(fs.readFileSync(reply, 'utf8'))
      return JSON.parse(result.content[0].text).messages
    }
    await sleep(75)
  }
  throw new Error('the local agent fixture did not return its inbox')
}

;(async () => {
  if (process.env.E2E_APP || process.platform !== 'win32') {
    console.log('SKIP the local agent fixture needs the Windows development build')
    return
  }
  const server = await startRocketChatServer()
  const driver = await connect()
  const { js, until } = driver
  const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const press = selector => js(q(selector) + '.click()')
  const button = (scope, label) => 'Array.from(' + q(scope) + '?.querySelectorAll("button") ?? []).find(b => b.textContent.trim() === ' + JSON.stringify(label) + ')'
  const set = (selector, value) => js('(' + SET + ')(' + q(selector) + ', ' + JSON.stringify(value) + ')')
  const setArea = (selector, value) => js(`(() => {
    const textarea = ${q(selector)}
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(textarea, ${JSON.stringify(value)})
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  const settings = '.rocketchat-settings'
  const picker = '.rocketchat-picker'
  const draft = '.copied-text-agent-dialog'
  const fileBoxes = '[...document.querySelectorAll(".rocketchat-agent-file input")]'
  const transcript = q('.rocketchat-messages')
  const atBottom = '(' + transcript + '.scrollHeight - ' + transcript + '.scrollTop - ' + transcript + '.clientHeight < 3)'
  const jumpLatest = '.rocketchat-jump-latest'
  const jumpLabel = q(jumpLatest) + '?.textContent.trim()'
  const countIs = count => transcript + '?.querySelectorAll("[data-message-id]").length === ' + count
  const messageRow = index => '[...document.querySelectorAll(".rocketchat-message")].at(' + index + ')'
  const selectMessage = async (index, { keyboard = false, remove = false } = {}) => {
    const row = messageRow(index)
    await js(row + '.scrollIntoView({ block: "center" })')
    if (keyboard) {
      await js(row + '.focus()')
      await js(row + '.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }))')
    } else {
      await driver.click(...await driver.center(row + '.querySelector(".rocketchat-message-text")'), 'right')
    }
    const label = remove ? '이 메시지 선택 해제' : '메시지 선택'
    const item = '[...document.querySelectorAll(".rocketchat-picker [role=menuitem]")].find(el => el.textContent.trim() === ' + JSON.stringify(label) + ')'
    if (!await until('!!' + item)) throw new Error('the message selection action did not appear')
    await driver.click(...await driver.center(item))
  }
  const tab = '#workspace-tab-rocketchat'
  const badge = tab + ' .rocketchat-tab-count'
  const room = '.workspace-panel .rocketchat-room'
  const section = label => '.rocketchat-rooms > section[aria-label="' + label + '"]'
  const sectionOrder = 'Array.from(document.querySelectorAll(".rocketchat-rooms > section"), node => node.getAttribute("aria-label")).join(",")'
  const favorite = (label, name) => section(label) + ' [aria-label="' + name + ' 즐겨찾기"]'
  const firstRoom = label => q(section(label) + ' .rocketchat-room-name') + '?.textContent'
  const openSettings = async () => {
    await press('.title-bar-btn[title="설정"]')
    const tab = button('.settings-tabs-list', '로켓챗')
    if (!await until('!!' + tab)) throw new Error('the Rocket.Chat settings category did not appear')
    await js(tab + '.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))')
    if (!await until('!!' + q(settings + ' input[type=url]') + ' && !' + q(settings + ' fieldset') + '.disabled')) {
      throw new Error('the Rocket.Chat settings did not load')
    }
  }
  const config = { enabled: true, baseUrl: server.baseUrl, userId: 'user1', token: server.token }
  try {
    await unlock(driver)
    await press('.workspace-indicator')
    await until('!!' + q('.workspace-panel'))
    check('the right workspace has no Rocket.Chat tab by default', await js('!' + q(tab)) && server.calls.rooms === 0)
    await openSettings()
    await set(settings + ' input[type=url]', server.baseUrl)
    await set(settings + ' input[required]:not([type=url])', config.userId)
    await set(settings + ' input[type=password]', config.token)
    await press(settings + ' input[role=switch]')
    check('typing settings and choosing enable does not contact the server yet', server.calls.me === 0 && server.calls.rooms === 0)
    await press(settings + ' button[type=submit]')
    check('the setting verifies the account and clears the password field', await until(
      q(settings + ' [role=status]') + '?.textContent.includes("계정 연결을 확인") && ' +
      q(settings + ' input[type=password]') + '?.value === ""', 12000))
    const file = JSON.parse(fs.readFileSync(path.join(profile, 'rocketchat.json'), 'utf8'))
    check('the settings file holds a seal while IPC exposes only its presence', Boolean(file.tokenSealed) &&
      !JSON.stringify(file).includes(server.token) &&
      await js('window.electronAPI.rocketChatSettingsGet().then(value => value.hasToken && !Object.hasOwn(value,"token"))'))
    await press('.settings-modal [aria-label="설정 닫기"]')
    check('the right workspace tab shows unread even before a terminal opens', await until(
      q(badge) + '?.textContent === "2" && !!' + q('.btn-quick-connect') +
      ' && Math.abs(' + q('.workspace-panel') + '.getBoundingClientRect().right - document.documentElement.clientWidth) < 2'))
    await press(tab)
    check('the workspace shows all subscribed DMs, discussions and channels, keeping unread and mention badges', await until(
      q(room) + '?.textContent.includes("하나") && ' + q(room) + '.textContent.includes("@1") && ' +
      q('.rocketchat-rooms [aria-label="토론"]') + '?.textContent.includes("검토 토론") && ' +
      q('.rocketchat-rooms [aria-label="채널"]') + '?.textContent.includes("일반") && ' +
      'document.querySelectorAll(".workspace-panel .rocketchat-room").length === 6') && server.calls.history === 0)
    const sectionCount = label => q(section(label) + ' .rocketchat-section-count')
    check('all three section headings show their total in a separate badge', await js(
      ['채팅방', '토론', '채널'].map(label => sectionCount(label) + '?.textContent === "2"').join(' && ')))
    await driver.shot('rocketchat-workspace')
    await press('[aria-label="채널 위로 이동"]')
    check('a section can move with its arrow button', await until(sectionOrder + ' === "채팅방,채널,토론"'))
    await js(`(() => {
      const handle = ${q(section('토론') + ' .rocketchat-room-group-grip')}
      const target = ${q(section('채팅방') + ' .rocketchat-room-group')}
      const event = { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }
      handle.dispatchEvent(new DragEvent('dragstart', event))
      target.dispatchEvent(new DragEvent('dragover', event))
      target.dispatchEvent(new DragEvent('drop', event))
      handle.dispatchEvent(new DragEvent('dragend', event))
    })()`)
    check('dragging a section grip updates the order', await until(sectionOrder + ' === "토론,채팅방,채널"'))
    const starred = [['채팅방', '둘'], ['토론', '추가 토론'], ['채널', '자료']]
    for (const [label, name] of starred) await press(favorite(label, name))
    check('a favorite rises to the top of its own section without opening any room', await until(starred.map(([label, name]) =>
      firstRoom(label) + ' === ' + JSON.stringify(name) + ' && ' + q(favorite(label, name)) + '?.getAttribute("aria-pressed") === "true"').join(' && ')) &&
      server.calls.history === 0 && server.calls.writes === 0)
    const discussionTitle = section('토론') + ' .rocketchat-room-group-title'
    await press(discussionTitle)
    const discussionCollapsed = q(discussionTitle) + '?.getAttribute("aria-expanded") === "false" && ' +
      q(section('토론') + ' ul') + '?.hidden && ' + firstRoom('채팅방') + ' === "둘"'
    check('a section title independently collapses its rooms and keeps its count', await until(discussionCollapsed + ' && ' +
      sectionCount('토론') + '?.textContent === "2"'))
    await press('#workspace-tab-history')
    await until('!' + q('.rocketchat-rooms'))
    await press(tab)
    check('reopening the tab restores section order, collapsed state and favorites', await until(
      sectionOrder + ' === "토론,채팅방,채널" && ' + discussionCollapsed + ' && ' + firstRoom('채널') + ' === "자료"'))
    await driver.shot('rocketchat-room-preferences')
    const collapsedBadge = badge => q(discussionTitle + ' ' + badge)
    const collapsedUnread = collapsedBadge('.rocketchat-count')
    const collapsedMention = collapsedBadge('.rocketchat-mentions')
    const collapsedAlert = collapsedBadge('.rocketchat-room-alert')
    server.updateSubscription('discussion1', { alert: true, tunread: ['discussionMsg0'] })
    check('a collapsed section shows a new-message dot for an unread thread', await until('!!' + collapsedAlert))
    server.updateSubscription('discussion1', { unread: 3, userMentions: 1 })
    server.updateSubscription('discussion2', { unread: 2 })
    check('a collapsed section adds the unread messages from its rooms and shows mentions separately', await until(
      collapsedUnread + '?.textContent === "5" && ' + collapsedMention + '?.textContent === "@1" && !' + collapsedAlert +
      ' && ' + sectionCount('토론') + '?.textContent === "2" && ' + discussionCollapsed))
    await driver.shot('rocketchat-collapsed-unread')
    server.updateSubscription('discussion2', { unread: 0 })
    // Clear the first discussion last so it sorts first by the server's update time after unfavoriting.
    await until(collapsedUnread + '?.textContent === "3"')
    server.updateSubscription('discussion1', { unread: 0, userMentions: 0, alert: false, tunread: [] })
    check('updates from the server clear all unread badges while the section stays collapsed', await until(
      '!' + collapsedUnread + ' && !' + collapsedMention + ' && !' + collapsedAlert + ' && ' + discussionCollapsed))
    await press(discussionTitle)
    check('expanding the section brings back its pinned room', await until(firstRoom('토론') + ' === "추가 토론"'))
    for (const [label, name] of starred) await press(favorite(label, name))
    check('unfavoriting restores the ordinary ordering and keeps the unread badge', await until(
      firstRoom('채팅방') + ' === "하나" && ' + firstRoom('토론') + ' === "검토 토론" && ' + firstRoom('채널') + ' === "일반" && ' +
      q(badge) + '?.textContent === "2"'))
    await press('[aria-label="채팅방 위로 이동"]')
    await until(sectionOrder + ' === "채팅방,토론,채널"')
    await press('.sidebar-toggle')
    check('folding the left sidebar keeps both previews and the Rocket.Chat tab stays on the right', await until(
      '!' + q('.rail-summary .rocketchat-count') + ' && document.querySelectorAll(".rail-group[data-peek-target]").length === 2 && !!' + q(room)))
    await press(room)
    check('the picker shows the most recent page, hides system messages and offers attachment downloads', await until(
      'document.querySelectorAll(".rocketchat-message").length === 49 && ' +
      q(picker + ' [aria-label="상태표 다운로드"]') + ' && !' + q(picker) + '.textContent.includes("시스템 가입 기록") && !' +
      q(picker + ' .rocketchat-messages a')))
    check('the transcript sits below the header with no history count bar or jump button at the bottom', await until(
      `Math.abs(${q('.rocketchat-picker-header')}?.getBoundingClientRect().bottom - ${q('.rocketchat-transcript')}?.getBoundingClientRect().top) < 1` +
      ' && !' + q(jumpLatest) + ' && ' + atBottom))
    check('opening a room fetches one history page and acknowledges the visible latest messages', await until(
      countIs(49) + ' && !' + q(badge)) && server.calls.history === 1 && server.calls.reads.join() === 'room1')
    check('reading mode groups dates and consecutive messages without selection controls', await js(
      'document.querySelectorAll(".rocketchat-day").length === 2 && ' +
      'document.querySelectorAll(".rocketchat-author").length < 49 && !' +
      q('.rocketchat-message input') + ' && !' + q('.rocketchat-send') + ' && !' + button('.rocketchat-picker-header', '메시지 선택')))
    check('the account message from history hugs the right side while another sender stays on the left', await js(`(() => {
      const mine = ${q('.rocketchat-message[data-message-id="message54"][data-mine]')}
      const other = ${q('.rocketchat-message[data-message-id="message55"]:not([data-mine])')}
      if (!mine || !other || mine.querySelector('.rocketchat-author')?.textContent !== '나') return false
      const text = row => row.querySelector('.rocketchat-message-bubble').getBoundingClientRect()
      const left = text(other)
      const right = text(mine)
      const area = mine.getBoundingClientRect()
      return left.left - area.left < 60 && area.right - right.right < 16 &&
        mine.querySelector('time').getBoundingClientRect().right <= right.left
    })()`))
    await driver.shot('rocketchat-reading')
    await press('[aria-label="받은 화면.png 이미지 보기"] > span')
    const attachmentPreview = '.rocketchat-attachment-preview'
    const image = q(attachmentPreview + ' img[alt="받은 화면.png"]')
    check('another participant’s image opens in the chat on request', await until(
      image + '?.naturalWidth === 256 && !!' + q(attachmentPreview + ' [aria-label="받은 화면.png 다운로드"]')))
    const stage = q('.rocketchat-image-stage')
    const compactImageHeader = `(() => {
      const header = ${q(attachmentPreview + ' > header')}
      const controls = [...header.querySelectorAll('h2, button')]
      const aligned = controls.map(button => { const rect = button.getBoundingClientRect(); return rect.top + rect.height / 2 })
      return controls.length === 6 && header.offsetHeight <= 42 && header.scrollWidth <= header.clientWidth + 1 &&
        Math.max(...aligned) - Math.min(...aligned) < 1 && Math.abs(${stage}.getBoundingClientRect().top - header.getBoundingClientRect().bottom) < 1
    })()`
    check('the filename, zoom, download and close fit in one compact row above the image', await until(compactImageHeader))
    const [imageX, imageY] = await driver.center(stage)
    const wheelImage = deltaY => driver.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: imageX, y: imageY, deltaX: 0, deltaY, modifiers: 2 })
    const appZoom = await js('window.electronAPI.getAppZoomFactor()')
    await wheelImage(-120)
    check('Ctrl-wheel up over the image zooms it without scaling the main window', await until(
      `!!${q('[aria-label="화면에 맞추기 (125%)"]')}`) && await js('window.electronAPI.getAppZoomFactor()') === appZoom)
    await wheelImage(120)
    check('Ctrl-wheel down fits the image again', await until(`!!${q('[aria-label="화면에 맞추기 (100%)"]')}`))
    const fitWidth = await js(image + '.getBoundingClientRect().width')
    for (let i = 0; i < 12; i++) await press('[aria-label="이미지 확대"]')
    check('image zoom enlarges the bitmap in a scrollable view', await until(`
      ${image}.getBoundingClientRect().width >= ${fitWidth * 3.9} && ${stage}.scrollHeight > ${stage}.clientHeight &&
      ${q('[aria-label="화면에 맞추기 (400%)"]')}?.textContent === '400%'`))
    const [scrollX, scrollY] = await driver.center(stage)
    await until(`${stage}.dataset.pannable === 'true'`)
    const [panLeft, panTop] = await js(`[${stage}.scrollLeft, ${stage}.scrollTop]`)
    const panMouse = (type, x, y, button, buttons) => driver.send('Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount: 1 })
    await panMouse('mousePressed', scrollX, scrollY, 'left', 1)
    await panMouse('mouseMoved', scrollX - 75, scrollY - 100, 'none', 1)
    check('dragging the enlarged image pans it on both axes at the current zoom', await until(`
      ${stage}.dataset.panning === 'true' && Math.abs(${stage}.scrollLeft - ${panLeft} - 75) <= 2 &&
      Math.abs(${stage}.scrollTop - ${panTop} - 100) <= 2 && !!${q('[aria-label="화면에 맞추기 (400%)"]')}`))
    const [pannedLeft, pannedTop] = await js(`[${stage}.scrollLeft, ${stage}.scrollTop]`)
    await panMouse('mouseReleased', scrollX - 75, scrollY - 100, 'left', 0)
    await panMouse('mouseMoved', scrollX - 100, scrollY - 125, 'none', 0)
    check('releasing the mouse ends panning', await until(`
      !${stage}.dataset.panning && ${stage}.scrollLeft === ${pannedLeft} && ${stage}.scrollTop === ${pannedTop}`))
    await driver.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: scrollX, y: scrollY, deltaX: 0, deltaY: 140 })
    check('an unmodified wheel scrolls the enlarged image at the current zoom', await until(
      `${stage}.scrollTop > ${pannedTop} && !!${q('[aria-label="화면에 맞추기 (400%)"]')}`))
    await press('[aria-label="이미지 축소"]')
    check('zooming out and fitting restore the preview size', await until(`!!${q('[aria-label="화면에 맞추기 (375%)"]')}`))
    await press('[aria-label="화면에 맞추기 (375%)"]')
    check('fit resets the image and clears its overflow', await until(`
      Math.abs(${image}.getBoundingClientRect().width - ${fitWidth}) < 1 && ${stage}.scrollHeight === ${stage}.clientHeight && !${stage}.dataset.pannable`))
    await driver.shot('rocketchat-received-image')
    await driver.send('Emulation.setDeviceMetricsOverride', { width: 280, height: 500, deviceScaleFactor: 1, mobile: false })
    check('the narrow image preview keeps a single row and the download button remains accessible', await until(`
      ${compactImageHeader} && getComputedStyle(${q(attachmentPreview + ' .modal-title')}).textOverflow === 'ellipsis' &&
      getComputedStyle(${q(attachmentPreview + ' .rocketchat-attachment-download span')}).display === 'none' &&
      ${q(attachmentPreview + ' .rocketchat-attachment-download')}.getAttribute('aria-label') === '받은 화면.png 다운로드'
    `))
    await driver.shot('rocketchat-received-image-narrow')
    await driver.send('Emulation.clearDeviceMetricsOverride')
    await press(attachmentPreview + ' [aria-label="이미지 보기 닫기"]')
    check('closing the attachment returns to the same conversation', await until(
      '!' + q(attachmentPreview) + ' && ' + countIs(49)))
    await press('[aria-label="받은 문서.pdf 미리보기"] > span')
    const pdfFrame = q(attachmentPreview + ' iframe[title="받은 문서.pdf"]')
    check('the received PDF opens in an embedded document viewer', await until(`
      ${pdfFrame}?.src.startsWith('blob:') && !!${q(attachmentPreview + ' [aria-label="받은 문서.pdf 다운로드"]')}`))
    await sleep(1200)
    const pdfTree = (await driver.send('Page.getFrameTree')).result?.frameTree
    check('the PDF blob loads in its own frame', pdfTree?.childFrames?.some(node => node.frame.url.startsWith('blob:')))
    await driver.shot('rocketchat-received-pdf')
    await press(attachmentPreview + ' [aria-label="미리보기 닫기"]')
    await press('[aria-label="받은 표.xlsx 미리보기"] > span')
    check('an XLSX attachment opens the shared sheet preview with its data and download action', await until(`
      ${q(attachmentPreview + ' .office-sheet-tab')}?.textContent === '검증 시트' &&
      ${q(attachmentPreview + ' .csv-grid tbody tr')}?.textContent.includes('받은 통합 문서42') &&
      !!${q(attachmentPreview + ' [aria-label="받은 표.xlsx 다운로드"]')}`))
    await driver.shot('rocketchat-received-workbook')
    await press(attachmentPreview + ' [aria-label="미리보기 닫기"]')
    await press('[aria-label="받은 메일.eml 미리보기"] > span')
    const mail = q(attachmentPreview + ' .office-document')
    check('an EML attachment shows subject, sender and inert mail text', await until(`
      ${mail}?.querySelector('h1')?.textContent === '받은 메일' &&
      ${mail}.textContent.includes('Test Sender') && ${mail}.textContent.includes('공유 메일 본문') &&
      !${mail}.querySelector('script') && !${mail}.textContent.includes('untrusted()')`))
    await press(attachmentPreview + ' [aria-label="미리보기 닫기"]')
    check('binary attachments offer downloading without a preview', await js(`
      !${q('[aria-label="상태표 미리보기"]')} && !!${q('[aria-label="상태표 다운로드"]')}`))
    const textAttachment = 'button[aria-label="notes.txt 미리보기"]'
    check('the text attachment name itself is the only preview button', await js(`
      ${q(textAttachment)}?.textContent === 'notes.txt' &&
      ${q(textAttachment)}.closest('.rocketchat-attachment-card').querySelectorAll('button').length === 2`))
    await press(textAttachment + ' > span')
    const previewText = q(attachmentPreview + ' pre')
    check('the received text attachment opens with its original line breaks and literal angle brackets', await until(
      `${previewText}?.textContent === ${JSON.stringify('기관연계 쿼리 요청\n<query>SELECT 1;</query>')} &&
        !${previewText}.children.length && !!${q(attachmentPreview + ' [aria-label="notes.txt 다운로드"]')}`) &&
      server.calls.downloads.join() === 'secondfile')
    await driver.shot('rocketchat-received-text')
    await press(attachmentPreview + ' [aria-label="미리보기 닫기"]')
    check('closing a text preview leaves the conversation and its attachment actions available', await until(
      '!' + q(attachmentPreview) + ' && ' + countIs(49) + ' && !!' + q(textAttachment)))
    server.calls.downloads.length = 0
    const chatInput = '.rocketchat-composer textarea'
    const chatSend = '.rocketchat-composer button[type=submit]'
    const inputSize = q(chatInput) + '.clientHeight'
    const compactHeight = await js(inputSize)
    check('the compact composer puts attachment and send on one row below the full-width text field', await js(`(() => {
      const input = ${q(chatInput)}.getBoundingClientRect()
      const attach = ${q('.rocketchat-attach')}.getBoundingClientRect()
      const send = ${q(chatSend)}
      const action = send.getBoundingClientRect()
      return send.disabled && attach.top === action.top && attach.bottom === action.bottom &&
        attach.top >= input.bottom && input.left <= attach.left && action.right <= input.right
    })()`))
    await setArea(chatInput, Array.from({ length: 18 }, (_, index) => `입력 높이 확인 ${index + 1}`).join('\n'))
    check('the input grows to a limited height and leaves the latest message visible', await until(`(() => {
      const input = ${q(chatInput)}
      const transcript = ${q('.rocketchat-messages')}
      return input.clientHeight > ${compactHeight} && input.clientHeight < input.scrollHeight &&
        transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop < 3
    })()`))
    await setArea(chatInput, '이 조건에서 다시 확인해 볼게요.\n결과는 여기서 공유하겠습니다.')
    await js(q(chatInput) + '.focus()')
    await driver.shot('rocketchat-composer-preview')
    await setArea(chatInput, '')
    check('clearing the draft restores the compact height and disables send', await until(
      inputSize + ' === ' + compactHeight + ' && ' + q(chatSend) + '.disabled'))

    const copyRow = '.rocketchat-message[data-message-id="message56"]'
    const copyButton = q(copyRow + ' .rocketchat-message-copy')
    const copyBody = q(copyRow + ' .rocketchat-message-text')
    const wholeBody = await js(copyBody + '.textContent')
    const fragment = wholeBody.slice(0, 8)
    await driver.move(...await driver.center(q(picker + ' .modal-title')))
    check('the copy action stays hidden until its message is hovered', await js(`getComputedStyle(${copyButton}).opacity === '0'`))
    const [start, end] = await js(`(() => {
      const node = ${copyBody}.firstChild
      const range = document.createRange()
      return [0, ${fragment.length}].map(offset => {
        range.setStart(node, offset)
        range.collapse(true)
        const rect = range.getBoundingClientRect()
        return { x: rect.left + 1, y: rect.top + rect.height / 2 }
      })
    })()`)
    await driver.move(start.x, start.y)
    await driver.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, button: 'left', buttons: 1, clickCount: 1 })
    for (const step of [0.25, 0.5, 0.75, 1]) {
      await driver.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x + (end.x - start.x) * step, y: end.y,
        button: 'left', buttons: 1 })
    }
    await driver.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...end, button: 'left', buttons: 0, clickCount: 1 })
    await js(`document.addEventListener('copy', event => {
      window.rocketSelectionCopied = window.getSelection().toString()
      event.preventDefault()
    }, { once: true })`)
    const ctrlC = { modifiers: 2, key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67 }
    await driver.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...ctrlC })
    await driver.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ctrlC })
    check('a mouse drag followed by Ctrl+C copies only the selected part of the message', await until(
      'window.rocketSelectionCopied === ' + JSON.stringify(fragment), 3000))
    await js(`window.getSelection().removeAllRanges(); navigator.clipboard.writeText = async text => { window.rocketMessageCopied = text }`)
    check('hovering a message reveals its copy action', await js(`getComputedStyle(${copyButton}).opacity === '1'`))
    await driver.click(...await driver.center(copyButton))
    check('the hover button copies the complete multiline body and confirms success', await until(
      'window.rocketMessageCopied === ' + JSON.stringify(wholeBody) + ' && ' +
      q('.toast-success .toast-title') + '?.textContent === "채팅 내용을 복사했습니다"'))
    await js(`delete navigator.clipboard.writeText; ${q('.toast-success .toast-close')}?.click()`)

    const boxes = 'Array.from(document.querySelectorAll(".rocketchat-message input"))'
    await selectMessage(-3)
    check('selecting from the context menu checks the message and enables multi-selection', await until(
      q('.rocketchat-selection-count') + '?.textContent === "1개 선택" && ' +
      boxes + '.at(-3)?.checked && document.activeElement === ' + boxes + '.at(-3)'))
    await js(boxes + '.at(-1).dispatchEvent(new MouseEvent("click",{bubbles:true,shiftKey:true}))')
    check('Shift+click chooses the intervening visible messages', await until(
      q('.rocketchat-selection-count') + '?.textContent === "3개 선택"'))
    await js(boxes + '.at(-4).click()')
    check('clicking a checkbox adds one more message', await until(q('.rocketchat-selection-count') + '?.textContent === "4개 선택"'))
    await selectMessage(-4, { remove: true })
    const rowTop = q('[data-message-id="message10"]') + '.getBoundingClientRect().top - ' + transcript + '.getBoundingClientRect().top'
    const previousTop = await js('(() => { ' + transcript + '.scrollTop = 0; return ' + rowTop + ' })()')
    check('scrolling to the top prepends one earlier page and anchors the previous first message', await until(
      countIs(59) + ' && ' + q(picker) + '.textContent.includes("테스트 메시지 0") && Math.abs((' + rowTop + ') - ' + previousTop + ') < 2') &&
      server.calls.history === 2)
    await driver.shot('rocketchat-history-scroll')
    await js(transcript + '.scrollTop = 0')
    for (let attempt = 0; attempt < 30 && server.calls.history < 3; attempt++) await sleep(50)
    check('reaching the end stops earlier-history requests', await until(
      transcript + '.scrollTop === 0 && !' + q('.rocketchat-history-loading') + ' && ' + countIs(59)) && server.calls.history === 3)
    await js(transcript + '.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }))')
    await sleep(150)
    check('scrolling up again on the oldest page sends no request', server.calls.history === 3)
    check('reading older messages shows Last at the bottom center of the transcript', await until(`(() => {
      const jump = ${q(jumpLatest)}?.getBoundingClientRect()
      const history = ${transcript}.getBoundingClientRect()
      return ${jumpLabel} === '마지막으로 이동' && jump &&
        Math.abs(jump.left + jump.width / 2 - history.left - history.width / 2) < 2 &&
        history.bottom - jump.bottom > 0 && history.bottom - jump.bottom <= 16
    })()`))
    await press(jumpLatest)
    check('Last goes to the bottom and hides the jump', await until(atBottom + ' && !' + q(jumpLatest)))
    check('the context menu can deselect one message and the remaining choices survive a prepend', await until(
      q('.rocketchat-selection-count') + '?.textContent === "3개 선택" && ' +
      'document.querySelectorAll(".rocketchat-message[data-selected]").length === 3'))
    await js(button(picker, '선택 해제') + '.click()')
    check('clearing the selection returns to reading', await until(
      '!' + q('.rocketchat-selection-bar') + ' && !' + q('.rocketchat-message input')))
    await selectMessage(-3, { keyboard: true })
    await js(boxes + '.at(-1).dispatchEvent(new MouseEvent("click",{bubbles:true,shiftKey:true}))')
    await driver.shot('rocketchat-selection')
    await js(button(picker, '에이전트에게 보내기') + '.click()')
    check('the existing draft dialog shows masked content, the preface, and the attachment name', await until(
      q(draft + ' .modal-title') + '?.textContent.includes("로켓챗 내용 보내기") && ' +
      q(draft + ' textarea') + '?.value.includes("password: ***") && ' +
      q(draft + ' textarea') + '.value.includes("먼저 원인을 분석") && ' +
      q(draft + ' textarea') + '.value.includes("[첨부: 상태표]") && !' +
      q(draft + ' textarea') + '.value.includes("fixture-private")'))
    const sendDraft = q(draft + ' button[type=submit]')
    const recipientAlert = q(draft + ' [role=alert]')
    await js(sendDraft + '.click()')
    check('trying to send without any agents explains how to proceed and leaves the draft open', await until(
      recipientAlert + '?.textContent.includes("에이전트를 연 뒤 다시 시도해 주세요") && ' + q(draft + ' textarea') + '.value.includes("먼저 원인을 분석")') &&
      server.calls.downloads.length === 0)
    await js(button(draft, '취소') + '.click()')
    await until('!' + q(draft))
    check('previewing and cancelling the draft never downloads its files', server.calls.downloads.length === 0)
    const workspace = path.join(profile, 'rocket-work')
    fs.mkdirSync(workspace)
    await openLocalAgent(driver, 'claude', workspace)
    const recipient = await until('window.electronAPI.agentMessagesSnapshot().then(state => state?.agents.find(a => a.active && a.mcpConnected)?.id)', 15000)
    if (!recipient) throw new Error('the local agent fixture did not connect')
    const id = await js('window.electronAPI.agentMessagesSnapshot().then(state => state.agents.find(a => a.active && a.mcpConnected).id)')
    const agent = q(draft + ' .agent-target-agent[data-agent-id="' + id + '"]')
    await press(tab)
    await until('!!' + q(room))
    await press(room)
    const quickMessage = q('[data-message-id="message56"] .rocketchat-message-text')
    if (!await until('!!' + quickMessage)) throw new Error('The message for the quick request did not load')
    await js(`${quickMessage}.scrollIntoView({ block: 'center' })`)
    await driver.click(...await driver.center(quickMessage), 'right')
    const quickRequest = `[...document.querySelectorAll('.terminal-menu [role="menuitem"]')].find(item => item.textContent.trim() === 'AI 바로요청')`
    if (!await until('!!' + quickRequest)) throw new Error('The message did not offer AI 바로요청')
    await driver.click(...await driver.center(quickRequest))
    check('AI 바로요청 opens the agent picker immediately with only the clicked message', await until(`
      ${q(draft + ' textarea')}?.value.includes('화면을 다시 열어도 같은 증상이에요.') &&
      !${q(draft + ' textarea')}.value.includes('서비스 오류를 확인해 주세요.') &&
      !!${agent} && !${q('.rocketchat-selection-bar')}`))
    const quickText = await js(q(draft + ' textarea') + '.value')
    await js(agent + '.click()')
    await js(sendDraft + '.click()')
    const quickSent = await until('!' + q(draft))
    const delivered = (await readInbox(id)).filter(message => message.from === 'user' && message.text === quickText)
    check('sending a quick request delivers one task to the chosen agent without posting in the room',
      quickSent && delivered.length === 1 && server.calls.writes === 0 && server.calls.socketSends === 0)

    const panes = '[...document.querySelectorAll(".local-terminal-pane .xterm")].filter(el => getComputedStyle(el).visibility !== "hidden")'
    if (!await until(panes + '.length === 1')) throw new Error('the test terminal is missing')
    await driver.menuPick(...await driver.center(panes + '[0]'), '분할', '좌우 분할')
    if (!await until(panes + '.length === 2')) throw new Error('the test terminal did not split')
    await press(tab)
    await until('!!' + q(room))
    await press(room)
    await until(countIs(49))
    await selectMessage(-1)
    await press('.rocketchat-select-person')
    check('all loaded messages by the selected sender can be chosen', await until(
      q('.rocketchat-selection-count') + '?.textContent === "24개 선택"'))
    await driver.shot('rocketchat-picker')
    await js(button(picker, '에이전트에게 보내기') + '.click()')
    await until('!!' + q(draft + ' textarea'))
    const edited = (await js(q(draft + ' textarea') + '.value')) + '\n테스트에서 편집한 요청입니다.'
    await setArea(draft + ' textarea', edited)
    if (!await until('!!' + agent, 10000)) throw new Error('the draft did not list the local agent')
    await js(sendDraft + '.click()')
    check('pressing send before choosing an agent identifies the missing selection and focuses the agent', await until(
      recipientAlert + '?.textContent.includes("받을 에이전트를 선택해 주세요") && document.activeElement === ' + agent +
      ' && ' + agent + '.getAttribute("aria-pressed") === "false" && ' + q(draft + ' textarea') + '.value === ' + JSON.stringify(edited)) &&
      server.calls.downloads.length === 0)
    await driver.shot('rocketchat-agent-required')
    const layoutView = button(draft + ' .agent-target-view', '레이아웃')
    const listView = button(draft + ' .agent-target-view', '목록')
    await js(layoutView + '.click()')
    check('layout shows the real terminal split with the agent and plain shell beside each other', await until(`(() => {
      const agent = ${agent}
      const shell = ${q(draft + ' .agent-target-pane-empty')}
      if (!agent?.parentElement.matches('.agent-target-panes') || shell?.textContent !== '셸') return false
      const first = agent.getBoundingClientRect()
      const second = shell.getBoundingClientRect()
      return first.right <= second.left && first.top === second.top && ${layoutView}.getAttribute('aria-pressed') === 'true'
    })()`))
    await js(agent + '.click()')
    await js(listView + '.click()')
    check('switching views keeps the recipient and draft selected without sending', await until(
      agent + '?.getAttribute("aria-pressed") === "true" && !' + q(draft + ' .agent-target-panes') + ' && !' +
      q(draft + ' button[type=submit]') + '.disabled && !' + recipientAlert) && (await js(q(draft + ' textarea') + '.value')) === edited)
    await js(layoutView + '.click()')
    check('original files are selected by default and can be excluded individually', await until(
      fileBoxes + '.length === 2 && ' + fileBoxes + '.every(input => input.checked)'))
    await js(fileBoxes + '[1].click()')
    await driver.shot('rocketchat-agent-layout')
    await press(draft + ' button[type=submit]')
    check('the send confirmation closes after delivery', await until('!' + q(draft)))
    const received = (await readInbox(id)).filter(message => message.from === 'user' && message.text === edited)
    check('the edited message arrives once with only the checked original file',
      received.length === 1 && received[0].attachments?.length === 1 && server.calls.downloads.join() === 'fixturefile')
    const fileReceived = received[0]?.attachments?.[0]
    check('the inbox supplies the real filename and a readable path to byte-identical content',
      fileReceived?.name === '상태표.bin' && fileReceived.size === server.attachment.length &&
      fs.readFileSync(fileReceived.path).equals(server.attachment))

    const discussionDot = q('.rocketchat-rooms [aria-label="토론"] .rocketchat-room-alert')
    server.updateSubscription('discussion1', { alert: true, tunread: ['discussionMsg0'], unread: 0, userMentions: 0 })
    check('a discussion with only an unread thread shows the new-message dot', await until('!!' + discussionDot))
    await press('.rocketchat-rooms [aria-label="토론"] .rocketchat-room')
    await until(countIs(50))
    check('reading the latest discussion messages clears the thread-only dot on the server', await until('!' + discussionDot) &&
      server.calls.reads.includes('discussion1'))
    const firstDiscussionRead = server.calls.history
    for (let batchEnd = 100; batchEnd <= 550; batchEnd += 50) {
      await js(transcript + '.scrollTop = 0')
      if (!await until(countIs(Math.min(batchEnd, 525)))) throw new Error('the next history batch did not arrive')
    }
    check('525 discussion messages can be loaded in batches even with identical timestamps',
      server.calls.history === firstDiscussionRead + 10 && await js(q(picker) + '?.textContent.includes("토론 메시지 0")'))
    const oldestIndex = await js('[...document.querySelectorAll(".rocketchat-message")].findIndex(row => row.dataset.messageId === "discussionMsg0")')
    await selectMessage(oldestIndex)
    await js(button(picker, '에이전트에게 보내기') + '.click()')
    check('an oldest message beyond the 500-message boundary can be used for a draft', await until(
      q(draft + ' textarea') + '?.value.includes("토론 메시지 0")'))
    check('the agent layout view is restored in the next draft', await until(
      layoutView + '?.getAttribute("aria-pressed") === "true" && !!' + q(draft + ' .agent-target-panes')))
    await js(button(draft, '취소') + '.click()')
    check('opening rooms and forwarding to an agent never posts to Rocket.Chat', server.calls.writes === 0 && server.calls.socketSends === 0)

    const socketsBeforeChannel = server.calls.socketReady
    await press('.rocketchat-rooms [aria-label="채널"] .rocketchat-room')
    await until('!!' + q(chatInput) + ' && !' + q(chatInput) + '.disabled')
    for (let i = 0; i < 30 && server.calls.socketReady === socketsBeforeChannel; i++) await sleep(50)
    await setArea(chatInput, '전송 거부 테스트')
    await js(q(chatInput) + '.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }))')
    await sleep(150)
    check('confirming an IME composition does not post a message', server.calls.writes === 0 && server.calls.socketSends === 0)
    await press(chatSend)
    check('a server rejection leaves the draft intact', await until(
      q('.rocketchat-composer [role=alert]') + '?.textContent.includes("권한") && ' + q(chatInput) + '.value === "전송 거부 테스트"'))
    const chatText = '일반 채널에 보낸 테스트입니다.\n두 번째 줄도 확인합니다.'
    await setArea(chatInput, chatText)
    await driver.shot('rocketchat-room-composer')
    await press(chatSend)
    check('sending multiline chat uses only the WebSocket and appends one message to the open channel', await until(
      q('.rocketchat-message[data-mine] .rocketchat-message-text') + '?.textContent === ' + JSON.stringify(chatText) + ' && ' + q(chatInput) + '.value === ""') &&
      server.posted.size === 1 && [...server.posted.values()][0].rid === 'channel1' && server.calls.socketSends === 2 && server.calls.writes === 0)
    const lostReply = '전송 응답 유실 테스트'
    await setArea(chatInput, lostReply)
    await js(q(chatInput) + '.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))')
    check('a lost response is confirmed by ID and the server stores the message once', await until(
      q(picker) + '?.textContent.includes(' + JSON.stringify(lostReply) + ') && ' + q(chatInput) + '.value === ""') &&
      server.posted.size === 2 && [...server.posted.values()].filter(message => message.msg === lostReply).length === 1 &&
      server.calls.lookups === 1 && server.calls.socketSends === 3 && server.calls.writes === 0)
    const writesBeforeForwarding = server.calls.writes
    await selectMessage(-1)
    await js(button(picker, '에이전트에게 보내기') + '.click()')
    check('a message just posted to Rocket.Chat can also be forwarded to an agent', await until(
      q(draft + ' textarea') + '?.value.includes(' + JSON.stringify(lostReply) + ')') && server.calls.writes === writesBeforeForwarding)
    await js(button(draft, '취소') + '.click()')

    await press(room)
    await until(countIs(49))
    const themeTrigger = q(picker + ' [aria-label^="채팅 테마"]')
    const themeChoice = label => '[...document.querySelectorAll(".rocketchat-picker [role=menuitemradio]")].find(el => el.textContent.trim() === ' +
      JSON.stringify(label) + ')'
    const pickTheme = async label => {
      if (!await until('!!' + themeChoice(label))) throw new Error('the chat theme menu did not open inside the dialog')
      await js(themeChoice(label) + '.scrollIntoView({ block: "nearest" })')
      await driver.click(...await driver.center(themeChoice(label)))
    }
    const appColor = 'getComputedStyle(document.documentElement).getPropertyValue("--bg-primary")'
    const initialColor = await js(appColor)
    await driver.click(...await driver.center(themeTrigger))
    check('the palette offers chat and app themes with one swatch per look', await until(`(() => {
      const options = [...document.querySelectorAll('.rocketchat-picker [role=menuitemradio]')]
      const labels = options.map(option => option.textContent.trim())
      return labels.includes('앱 테마 따르기') && labels.includes('종이 노트') && labels.includes('Nord') &&
        labels.includes('macOS Light') && labels.filter(label => label.startsWith('카톡 모드')).length === 1 &&
        options.filter(option => option.querySelector('.rocketchat-theme-swatch')).length === options.length - 1
    })()`))
    await js(themeChoice('macOS Light') + '.scrollIntoView({ block: "center" })')
    await driver.shot('rocketchat-theme-options')
    await pickTheme('macOS Light')
    const appChatThemeApplied = q(picker) + '?.dataset.chatTheme === "macos-light" && ' +
      'getComputedStyle(' + q(picker) + ').getPropertyValue("--accent").trim() === "#0071e3"'
    check('an app theme applies inside the chat dialog without changing the app palette', await until(appChatThemeApplied) &&
      await js(appColor) === initialColor)
    await press(picker + ' [aria-label="대화 닫기"]')
    await press(room)
    check('the chosen app theme is restored on reopening', await until(appChatThemeApplied + ' && ' + countIs(49)))
    await driver.click(...await driver.center(themeTrigger))
    await pickTheme('종이 노트')
    check('a light chat theme applies only inside the chat dialog', await until(
      q(picker) + '?.dataset.chatTheme === "chat-paper" && getComputedStyle(' + q(picker) +
      ').colorScheme === "light"') && await js(appColor) === initialColor)
    await until(`[${q(picker)}, ${q(chatSend)}].every(element =>
      !element.getAnimations().some(animation => animation.playState === 'running'))`)
    await driver.shot('rocketchat-composer-light')
    await driver.click(...await driver.center(themeTrigger))
    await pickTheme('네온 시티')
    check('a newly offered theme applies as soon as it is chosen', await until(
      q(picker) + '?.dataset.chatTheme === "chat-neon" && ' + themeTrigger + '?.getAttribute("aria-label").includes("네온 시티")'))
    await press(picker + ' [aria-label="대화 닫기"]')
    await press(room)
    check('the selected dark chat theme is restored on reopening', await until(
      q(picker) + '?.dataset.chatTheme === "chat-neon" && getComputedStyle(' + q(picker) +
      ').colorScheme === "dark" && ' + countIs(49)))
    const lastRow = '[...document.querySelectorAll(".rocketchat-message")].at(-1)'
    const lastMessagePoint = async () => {
      await js(lastRow + '.scrollIntoView({ block: "center" })')
      return driver.center(lastRow + '.querySelector(".rocketchat-message-text")')
    }
    const quickRow = '.rocketchat-quick-reactions'
    const emojiItem = (scope, emoji) => q(scope + ' [data-emoji="' + emoji + '"]')
    const clickItem = async element => {
      if (!await until('!!' + element)) throw new Error('a message menu item did not appear')
      await driver.click(...await driver.center(element))
    }
    const openMessageMenu = async () => {
      await driver.click(...await lastMessagePoint(), 'right')
      await until('!!' + q(quickRow))
    }
    const quickReact = async emoji => {
      await openMessageMenu()
      await clickItem(emojiItem(quickRow, emoji))
    }
    await openMessageMenu()
    check('the right-click menu starts with six immediately available reactions', await js(
      'document.querySelectorAll("' + quickRow + ' [role=menuitemcheckbox]").length === 6 && !' + q('.rocketchat-reaction-picker')))
    await clickItem(emojiItem(quickRow, ':thumbsup:'))
    const reaction = q('.rocketchat-message .rocketchat-reaction')
    check('right-click adds the reaction and shows the count and own reaction state', await until(
      reaction + '?.getAttribute("aria-pressed") === "true" && ' + reaction + '.textContent.trim().endsWith("2")') &&
      server.findMessage('message59').reactions[':thumbsup:'].usernames.includes('fixture-account'))
    await press('.rocketchat-message .rocketchat-reaction')
    check('clicking the reaction chip removes only the current user’s reaction', await until(
      reaction + '?.getAttribute("aria-pressed") === "false" && ' + reaction + '.textContent.trim().endsWith("1")') &&
      server.findMessage('message59').reactions[':thumbsup:'].usernames.join() === 'hana')

    await driver.openSubmenu(...await lastMessagePoint(), '리액션 더 보기')
    check('the expanded menu has 48 categorized emoji', await js(
      'document.querySelectorAll(".rocketchat-reaction-picker [role=menuitemcheckbox]").length === 48 && ' +
      'document.querySelectorAll(".rocketchat-reaction-label").length === 4'))
    await clickItem(emojiItem('.rocketchat-reaction-picker', ':rocket:'))
    const rocketChip = '.rocketchat-reaction[aria-label^="로켓,"]'
    check('an emoji chosen from the expanded menu is added to the message', await until(
      q(rocketChip) + '?.getAttribute("aria-pressed") === "true"'))
    await openMessageMenu()
    const firstQuick = q(quickRow + ' [data-emoji]')
    check('with equal usage counts, the most recently added emoji moves first', await js(
      firstQuick + '?.dataset.emoji === ":rocket:" && ' + firstQuick + '.getAttribute("aria-checked") === "true"'))
    await driver.shot('rocketchat-quick-reactions')
    await clickItem(emojiItem(quickRow, ':rocket:'))
    check('clicking an active quick reaction removes it', await until('!' + q(rocketChip)))
    await quickReact(':rocket:')
    await until('!!' + q(rocketChip))
    await quickReact(':tada:')
    await until('!!' + q('.rocketchat-reaction[aria-label^="축하해요,"]'))
    await press(picker + ' [aria-label="대화 닫기"]')
    await press(room)
    await until(countIs(49))
    await driver.openSubmenu(...await lastMessagePoint(), '리액션 더 보기')
    check('after reopening, a more frequent reaction still ranks above a more recent one', await js(
      firstQuick + '?.dataset.emoji === ":rocket:"'))
    await driver.shot('rocketchat-message-menu')
    await driver.pick('답글 달기')
    const reply = q('.rocketchat-reply')
    check('right-click replies quote the target and focus the composer', await until(
      reply + '?.textContent.includes("하나에게 답글") && document.activeElement === ' + q(chatInput)))
    await driver.shot('rocketchat-reply-composer')
    const replyText = '이 스레드에 진행 상황을 남깁니다.'
    await setArea(chatInput, replyText)
    await press(chatSend)
    check('replying to a reply posts to the parent thread and clears the composer', await until(
      lastRow + '?.hasAttribute("data-mine") && ' +
      lastRow + '.querySelector(".rocketchat-thread")?.textContent.includes("원글 · 두리") && ' +
      lastRow + '.textContent.includes(' + JSON.stringify(replyText) + ') && !' + reply) &&
      [...server.posted.values()].some(message => message.msg === replyText && message.rid === 'room1' && message.tmid === 'message56'))

    await driver.openSubmenu(...await lastMessagePoint(), '리액션 더 보기')
    await driver.pick('답글 달기')
    const imageBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    await js(`(() => {
      const clipboardData = new DataTransfer()
      clipboardData.items.add(new File([new Uint8Array(${JSON.stringify([...imageBytes])})], '붙여넣은 이미지.png', { type: 'image/png' }))
      ${q(chatInput)}.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    })()`)
    const notesFile = path.join(profile, '첨부 메모.txt')
    const noteBytes = Buffer.from('파일 원본 확인')
    fs.writeFileSync(notesFile, noteBytes)
    const { result: { root } } = await driver.send('DOM.getDocument')
    const { result: { nodeId } } = await driver.send('DOM.querySelector', { nodeId: root.nodeId, selector: picker + ' input[type=file]' })
    const fileSelection = await driver.send('DOM.setFileInputFiles', { nodeId, files: [notesFile] })
    if (!fileSelection.result) throw new Error('the file input did not accept the test file')
    await js(`(() => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File(['discard'], '제거할 파일.txt', { type: 'text/plain' }))
      ${q('.rocketchat-composer')}.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }))
    })()`)
    check('pasting, choosing and dropping files prepare the draft without uploading', await until(
      'document.querySelectorAll(".rocketchat-draft-file").length === 3 && ' + q('.rocketchat-draft-file img') + '?.naturalWidth === 1') &&
      server.uploads.size === 0)
    await press('.rocketchat-draft-file [aria-label="제거할 파일.txt 첨부 제거"]')
    await setArea(chatInput, '첨부를 확인해 주세요.')
    await driver.shot('rocketchat-file-draft')
    server.rejectNextUploadOf('첨부 메모.txt')
    await press(chatSend)
    check('after a partial send the confirmed image appears while the rejected file stays in the draft', await until(
      q('.rocketchat-composer [role=alert]') + '?.textContent.includes("허용하지 않는 파일 형식") && ' +
      q('.rocketchat-draft-files') + '?.textContent.includes("첨부 메모.txt") && !' +
      q('.rocketchat-draft-files') + '?.textContent.includes("붙여넣은 이미지.png") && ' +
      q(chatInput) + '?.value === "" && ' + lastRow + '?.hasAttribute("data-mine") && ' +
      '!!' + lastRow + '.querySelector(\'[aria-label="붙여넣은 이미지.png 이미지 보기"]\')'))
    await press(chatSend)
    check('the remaining file sends without text, and the two originals arrive once in the reply thread', await until(
      '!' + q('.rocketchat-draft-files') + ' && !!' + q('.rocketchat-messages [aria-label="첨부 메모.txt 다운로드"]')) &&
      server.uploads.size === 2 &&
      [...server.uploads.values()].some(file => file.name === '붙여넣은 이미지.png' && file.type === 'image/png' && file.data.equals(imageBytes)) &&
      [...server.uploads.values()].some(file => file.name === '첨부 메모.txt' && file.data.equals(noteBytes)) &&
      JSON.stringify([...server.posted.values()].filter(message => message.file).map(({ rid, tmid, msg }) => [rid, tmid, msg])) ===
        JSON.stringify([['room1', 'message56', '첨부를 확인해 주세요.'], ['room1', 'message56', '']]))

    const liveRow = id => q('.rocketchat-message[data-message-id="' + id + '"]')
    await until(atBottom)
    const regularSyncCalls = server.calls.sync
    const connectedStreams = server.calls.socketReady
    const typingStatus = q('.rocketchat-typing[role=status]')
    const composer = q('.rocketchat-composer')
    const typingLayout = `JSON.stringify([${transcript}, ${typingStatus}, ${composer}, ${lastRow}].map(element => {
      const bounds = element?.getBoundingClientRect()
      return bounds && [bounds.top, bounds.bottom]
    }))`
    const idleTypingLayout = JSON.stringify(await js(typingLayout))
    check('a blank typing status line is reserved before anyone starts typing', await js(
      typingStatus + '?.textContent === "" && ' + typingStatus + '.offsetHeight > 0'))
    server.setPresence('hana', 1)
    server.setTyping('hana', true)
    check('presence and typing are delivered through WebSocket', await until(
      q('.rocketchat-room-presence') + '?.textContent === "온라인" && ' +
      typingStatus + '?.textContent.includes("hana님이 입력 중")', 2500))
    check('showing the typing status above the composer keeps the transcript, latest message and composer in place', await until(`(() => {
      const status = ${typingStatus}
      if (!status) return false
      const bar = status.getBoundingClientRect()
      const history = ${transcript}.getBoundingClientRect()
      const input = ${composer}.getBoundingClientRect()
      return bar.height > 0 && Math.abs(bar.top - history.bottom) < 1 &&
        Math.abs(bar.bottom - input.top) < 1 && ${atBottom} && ${typingLayout} === ${idleTypingLayout}
    })()`, 2500))
    await driver.shot('rocketchat-typing')
    server.setTyping('hana', false)
    check('when typing stops, the text clears and the reserved area stays in place', await until(
      `${typingStatus}?.textContent === "" && ${typingLayout} === ${idleTypingLayout}`, 2500))
    await js(transcript + '.scrollTop = 150')
    server.setTyping('hana', true, true)
    check('legacy typing events also show the status and keep the position while reading older messages', await until(
      typingStatus + '?.textContent.includes("hana님이 입력 중") && ' + transcript + '.scrollTop === 150 && ' +
      jumpLabel + ' === "마지막으로 이동"', 2500))
    server.setTyping('hana', false, true)
    await until(typingStatus + '?.textContent === ""', 2500)
    await js(transcript + '.scrollTop = ' + transcript + '.scrollHeight')
    const previousTyping = server.calls.typing.length
    await setArea(chatInput, '입력 표시 테스트')
    await setArea(chatInput, '입력 표시 테스트 두 번째 글자')
    await setArea(chatInput, '')
    await sleep(150)
    check('typing in ezShell sends one start and one stop without any draft text',
      JSON.stringify(server.calls.typing.slice(previousTyping)) === JSON.stringify([
        ['room1/user-activity', 'fixture-account', ['user-typing'], {}],
        ['room1/user-activity', 'fixture-account', [], {}]
      ]))
    server.addIncoming('live1', '다른 사람이 지금 보낸 글입니다.')
    check('an open room receives new messages without reopening and follows the bottom', await until(
      lastRow + '?.dataset.messageId === "live1" && ' + atBottom, 2500))
    await js(transcript + '.scrollTop = 150')
    await setArea(chatInput, '답장을 작성하는 중입니다.')
    server.editIncoming('live1', '다른 사람이 수정한 글입니다.')
    server.deleteIncoming('message58')
    server.addIncoming('liveMine', '다른 기기에서 내가 보낸 글입니다.', { username: 'fixture-account' })
    check('edits, deletes and a synced message from the same account keep the Last label', await until(
      liveRow('live1') + '?.textContent.includes("다른 사람이 수정한 글입니다.") && !' + liveRow('message58') + ' && ' +
      liveRow('liveMine') + '?.hasAttribute("data-mine") && ' + jumpLabel + ' === "마지막으로 이동"', 2500))
    server.addIncoming('live2', '이전 글을 읽는 중 도착한 메시지')
    const previousReads = server.calls.reads.length
    server.updateSubscription('room1', { unread: 1, userMentions: 0, alert: true })
    check('another sender’s new message switches the jump to Latest without moving the transcript or draft', await until(
      liveRow('live1') + '?.textContent.includes("다른 사람이 수정한 글입니다.") && !' + liveRow('message58') + ' && ' +
      transcript + '.scrollTop === 150 && ' + q(chatInput) + '.value === "답장을 작성하는 중입니다." && ' +
      jumpLabel + ' === "최신 글로 이동"', 2500))
    await sleep(450)
    check('messages remain unread while the reader is looking at earlier history',
      server.calls.reads.length === previousReads && await js(q(badge) + '?.textContent === "1"'))
    await driver.shot('rocketchat-room-sync')
    await press(jumpLatest)
    check('Latest goes to the incoming message, hides the jump and returns focus to the transcript', await until(
      lastRow + '?.dataset.messageId === "live2" && ' + atBottom + ' && !' + q(jumpLatest) + ' && document.activeElement === ' + transcript))
    check('the new-message badge clears once the latest messages are visible',
      await until('!' + q(badge)) && server.calls.reads.length === previousReads + 1)
    server.notifyRoom('room1')
    await sleep(150)
    check('a late standalone notification cannot recreate a cleared alert',
      await js('!' + q('.rocketchat-room-alert') + ' && !' + q(badge)))
    await sleep(7500)
    check('a healthy WebSocket delivers updates without repeating REST sync', connectedStreams > 0 &&
      server.calls.socketReady === connectedStreams && server.calls.sync === regularSyncCalls)
    server.disconnectStreams()
    server.limitNextSync()
    for (let i = 1; i <= 12; i++) server.addIncoming('burst' + i, '연속 수신 ' + i)
    check('reconnecting catches up all 12 messages sent during the outage, even after a REST 429', await until(
      '[...document.querySelectorAll(".rocketchat-message[data-message-id^=burst]")].map(row => row.dataset.messageId).join() === ' +
      JSON.stringify(Array.from({ length: 12 }, (_, i) => 'burst' + (i + 1)).join()), 12_000) &&
      server.calls.syncLimited === 1 && server.calls.socketReady === connectedStreams + 1)

    const previousPosts = server.posted.size
    const previousSocketSends = server.calls.socketSends
    const previousRestWrites = server.calls.writes
    server.limitNextSocketSend()
    await setArea(chatInput, '전송 제한 테스트')
    await press(chatSend)
    check('a WebSocket rate limit shows the remaining seconds, disables send and keeps the draft', await until(
      q('.rocketchat-composer [role=alert]') + '?.textContent.includes("초 후") && ' + q(chatSend) + '?.disabled && ' +
      q(chatInput) + '.value === "전송 제한 테스트"') && server.posted.size === previousPosts && server.calls.sendLimited === 1 &&
      server.calls.socketSends === previousSocketSends + 1 && server.calls.writes === previousRestWrites)
    await driver.shot('rocketchat-send-rate-limit')
    check('after the countdown the draft can be sent again without an automatic retry', await until('!' + q(chatSend) + '?.disabled') &&
      server.posted.size === previousPosts && server.calls.socketSends === previousSocketSends + 1)
    await press(chatSend)
    check('retrying after the cooldown sends the draft once over WebSocket', await until(q(chatInput) + '?.value === ""') &&
      server.posted.size === previousPosts + 1 && server.calls.socketSends === previousSocketSends + 2 && server.calls.writes === previousRestWrites)
    server.disableSocketSend()
    for (const draftText of ['REST 호환 전송', 'REST 후속 전송']) {
      await setArea(chatInput, draftText)
      await press(chatSend)
      if (!await until(q(chatInput) + '?.value === ""')) throw new Error('REST fallback did not deliver ' + draftText)
    }
    check('a missing WebSocket method falls back to REST and is only probed once', server.posted.size === previousPosts + 3 &&
      server.calls.socketSends === previousSocketSends + 3 && server.calls.writes === previousRestWrites + 2)
    await press(picker + ' [aria-label="대화 닫기"]')
    for (let i = 0; i < 20 && server.activeStreams(); i++) await sleep(50)
    check('closing the chat also closes its WebSocket', server.activeStreams() === 0)

    await press(room)
    await until('!' + q(chatInput) + '?.disabled')
    const foundInput = '.rocketchat-search input[type=search]'
    const resultRow = '.rocketchat-search li button'
    await js(q(chatInput) + '.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyF", key: "f", ctrlKey: true, bubbles: true, cancelable: true }))')
    check('Ctrl+F opens room search and focuses its input', await until(
      '!!' + q(foundInput) + ' && document.activeElement === ' + q(foundInput)))
    const historyBeforeSearch = server.calls.history
    const setSearch = value => js(`(() => {
      const field = ${q(foundInput)}
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)})
      field.dispatchEvent(new InputEvent('input', { bubbles: true }))
    })()`)
    await setSearch('연속 수신 12')
    check('search finds loaded messages without a Rocket.Chat request', await until(
      q(resultRow) + '?.textContent.includes("연속 수신 12")') && server.calls.searches === 0)
    await press(resultRow)
    check('selecting a loaded result highlights its message without loading history', await until(
      q('.rocketchat-message[data-search-target][data-message-id=burst12]') + ' === document.activeElement') &&
      server.calls.history === historyBeforeSearch)
    await setSearch('테스트 메시지 9')
    await press('.rocketchat-search button[type=submit]')
    check('explicit search queries Rocket.Chat for older messages once', await until(
      q(resultRow) + '?.textContent.includes("테스트 메시지 9")') && server.calls.searches === 1)
    await press(resultRow)
    check('an older result opens the target with its earlier messages without changing live history', await until(
      '!!' + q('[aria-label="검색 결과의 대화 기록"] [data-search-target][data-message-id=message9]') + ' && !!' +
      q('[aria-label="검색 결과의 대화 기록"] [data-message-id=message8]') + ' && ' + transcript + '.hidden') &&
      server.calls.history === historyBeforeSearch + 1)
    await driver.shot('rocketchat-room-search')
    await js(q(foundInput) + '.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))')
    check('Escape returns to the live transcript while keeping the room open', await until(
      '!' + q('.rocketchat-search') + ' && ' + transcript + '?.hidden === false'))
    await press('.rocketchat-picker-header [aria-label="대화 검색"]')
    await press('.rocketchat-search [aria-label="검색 닫기"]')
    check('closing search with its own button leaves the chat open', await until('!' + q('.rocketchat-search') + ' && !!' + q(chatInput)))

    await setArea(chatInput, '방을 닫아도 남는 초안')
    await press(picker + ' [aria-label="대화 닫기"]')
    await until('!' + q(picker))
    await press('.rocketchat-rooms [aria-label="채널"] .rocketchat-room')
    check('drafts are isolated by room', await until('!!' + q(chatInput) + ' && !' + q(chatInput) + '.disabled && ' + q(chatInput) + '.value === ""'))
    await press(picker + ' [aria-label="대화 닫기"]')
    await until('!' + q(picker))
    await press(room)
    check('reopening the original room restores its unsent draft', await until(
      q(chatInput) + '?.value === "방을 닫아도 남는 초안"'))

    await setArea(chatInput, '')
    await press(picker + ' [aria-label="대화 닫기"]')
    await until('!' + q(picker))

    const listRequests = server.calls.rooms
    const accountConnections = server.calls.accountReady
    server.updateSubscription('room1', { unread: 7, userMentions: 2 })
    server.renameRoom('channel2', '새 자료')
    server.updateSubscription('channel2', { alert: true })
    check('the account stream updates unread, mentions, renamed rooms and notifications without REST', await until(
      q(badge) + '?.textContent === "7" && !!' + q('.rocketchat-mentions[aria-label="멘션 2"]') + ' && ' +
      q('.rocketchat-room-alert') + '?.parentElement.textContent.includes("새 자료")', 2500) && server.calls.rooms === listRequests)
    server.disconnectAccount()
    server.updateSubscription('room1', { unread: 8, userMentions: 2 })
    check('reconnecting the account stream refreshes the room list once to fill in missed changes',
      await until(q(badge) + '?.textContent === "8"', 8500) &&
      server.calls.rooms === listRequests + 1 && server.calls.accountReady === accountConnections + 1)

    const directRoom = q(section('채팅방') + ' .rocketchat-room-name[title="하나"]') + '?.closest("button")'
    server.disableAccountStream()
    server.setDirectSubscription(0, 0)
    check('a read on the server clears the room unread and mention badges before the background poll', await until(
      '!' + q(badge) + ' && !!' + directRoom + ' && !' + directRoom + '?.querySelector(".rocketchat-count, .rocketchat-mentions")', 8500))
    server.setDirectSubscription(1, 0)
    await js('window.dispatchEvent(new Event("focus"))')
    check('returning to the app refreshes the badges immediately', await until(
      q(badge) + '?.textContent === "1" && ' + directRoom + '?.querySelector(".rocketchat-count")?.textContent === "1"', 3000))

    await press(room)
    if (!await until(`!!${q(chatInput)} && !${q(chatInput)}.disabled`)) throw Error('Markdown room did not open')
    const linkUrl = `${server.baseUrl}/notes#rocketchat`
    const markdownDraft = [
      '# Markdown 확인', '', '*로켓챗 굵게*와 _기울임_, ~취소선~', '', '> 인용문', '',
      '- [x] 완료 항목', '', '| 이름 | 상태 |', '| --- | --- |', '| 하나 | 준비 |', '',
      '```txt', '<원문 코드>', '```', '', `[주소](${linkUrl})`
    ].join('\n')
    await setArea(chatInput, markdownDraft)
    await press(chatSend)
    const markdownText = `${lastRow}.querySelector('.rocketchat-message-markdown')`
    check('sending Markdown preserves its source and renders the formatting in the bubble', await until(`
      ${markdownText}?.querySelector('h1')?.textContent === 'Markdown 확인' &&
      ${markdownText}.querySelector('strong')?.textContent === '로켓챗 굵게' &&
      ${markdownText}.querySelector('em')?.textContent === '기울임' &&
      ${markdownText}.querySelector('s')?.textContent === '취소선' && !!${markdownText}.querySelector('blockquote') &&
      !!${markdownText}.querySelector('[aria-label="완료"]') &&
      ${markdownText}.querySelector('table td')?.textContent === '하나' &&
      ${markdownText}.querySelector('pre code')?.textContent.trim() === '<원문 코드>'
    `) && [...server.posted.values()].some(message => message.msg === markdownDraft))
    await driver.shot('rocketchat-message-markdown')
    await js('navigator.clipboard.writeText = async text => { window.rocketMarkdownCopied = text }')
    const markdownLink = q(`${picker} .rocketchat-markdown-link[data-href="${linkUrl}"]`)
    const linkMenu = q('.rocketchat-link-menu')
    const linkItems = `[...(${linkMenu}?.querySelectorAll('[role="menuitem"]') ?? [])]`
    const chooseLink = async label => {
      const item = `${linkItems}.find(item => item.textContent.trim() === ${JSON.stringify(label)})`
      if (!await until(`(() => {
        const item = ${item}
        if (!item) return false
        const bounds = item.getBoundingClientRect()
        return item.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2))
      })()`)) throw Error(`the link menu did not place ${label} where it can be clicked`)
      await driver.click(...await driver.center(item))
    }
    await js(`${markdownLink}.scrollIntoView({ block: 'center' })`)
    await driver.click(...await driver.center(markdownLink))
    check('clicking a link offers three actions without automatically copying it', await until(`
      JSON.stringify(${linkItems}.map(item => item.textContent.trim())) === ${JSON.stringify(JSON.stringify(['ezShell 브라우저로 이동', '기본 브라우저로 이동', '복사']))} &&
      window.rocketMarkdownCopied === undefined
    `))
    await driver.shot('rocketchat-link-menu')
    await chooseLink('복사')
    check('the copy action copies the URL and puts focus back on the link', await until(`
      window.rocketMarkdownCopied === ${JSON.stringify(linkUrl)} && !${linkMenu} && document.activeElement === ${markdownLink}
    `))
    await driver.enter()
    await chooseLink('기본 브라우저로 이동')
    const externalLinkLog = path.join(profile, 'test-rocketchat-open-external')
    await until(`!${linkMenu}`)
    for (let i = 0; i < 40 && !fs.existsSync(externalLinkLog); i++) await sleep(50)
    check('the default-browser action sends the full URL to Electron and keeps the conversation open',
      fs.existsSync(externalLinkLog) && fs.readFileSync(externalLinkLog, 'utf8') === linkUrl && await js(`!!${q(picker)}`))
    await js(`${lastRow}.querySelector('.rocketchat-message-copy')?.click()`)
    check('copying the whole message keeps its Markdown source', await until('window.rocketMarkdownCopied === ' + JSON.stringify(markdownDraft)))
    await js('delete navigator.clipboard.writeText')
    await selectMessage(-1)
    check('Markdown stays readable in selection mode with only the message checkbox interactive', await until(`
      !!${markdownText}?.querySelector('strong') && !${markdownText}.querySelector('button') && ${lastRow}.querySelector('input')?.checked
    `))
    await js(`${markdownText}.querySelector('strong')?.click()`)
    check('clicking formatted text toggles the selected message', await until(`!${lastRow}.querySelector('input')?.checked`))
    await js(button(picker, '선택 종료') + '.click()')

    server.addIncoming('markdownReceived', '*받은 Markdown*과 <b>HTML 원문</b> ![참조 이미지](https://example.com/image.png)')
    const receivedMarkdown = q('[data-message-id="markdownReceived"] .rocketchat-message-markdown')
    check('incoming Markdown formats the message while raw HTML and image URLs stay inert', await until(`
      ${receivedMarkdown}?.querySelector('strong')?.textContent === '받은 Markdown' &&
      ${receivedMarkdown}.textContent.includes('<b>HTML 원문</b>') &&
      ${receivedMarkdown}.textContent.includes('[참조 이미지]') && !${receivedMarkdown}.querySelector('b, img')
    `))
    await js(`${markdownLink}.click()`)
    await chooseLink('ezShell 브라우저로 이동')
    check('the ezShell action opens the browser tab and brings it into view', await until(`
      !${q(picker)} && ${q('.browser-review-address input')}?.value === ${JSON.stringify(linkUrl)}
    `))

    await openSettings()
    await press(settings + ' input[role=switch]')
    check('switching off removes the tab and returns to the history panel', await until(
      '!' + q(tab) + ' && ' + q('#workspace-tab-history') + '?.getAttribute("aria-selected") === "true"'))
    await press('.settings-modal [aria-label="설정 닫기"]')
    const redirected = await js('window.electronAPI.rocketChatSettingsSave(' + JSON.stringify({ ...config, baseUrl: server.baseUrl + '/redirect' }) + ')')
    check('Electron rejects redirects before reaching the destination', !redirected.success && server.calls.redirected === 0)
    await js('void window.electronAPI.rocketChatSettingsSave(' + JSON.stringify({ ...config, baseUrl: server.baseUrl + '/timeout' }) +
      ').then(result => { window.rocketTimeoutDone = !result.success })')
      .catch(() => {})
    check('Electron aborts a stalled request', await until('window.rocketTimeoutDone === true', 21000) &&
      server.calls.stalled === 1 && server.calls.aborted === 1)
    check('the main page has no console errors or CSP refusals', (await pageProblems(driver)).length === 0)
    await driver.shot('rocketchat-send')
  } finally {
    driver.close()
    await server.close()
  }
  finish()
})().catch(error => { console.error(error); process.exitCode = 1 })
