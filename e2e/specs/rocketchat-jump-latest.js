const { connect, createChecks, pageProblems, unlock } = require('../support/driver')
const { startRocketChatServer } = require('../support/rocketChatServer')

const { check, finish } = createChecks()
const query = selector => `document.querySelector(${JSON.stringify(selector)})`

async function verifyJump(driver, room, server, messageId, label) {
  const header = query(room + ' .rocketchat-picker-header')
  const transcript = query(room + ' .rocketchat-messages')
  const jump = query(room + ' .rocketchat-jump-latest')
  if (!await driver.until(`${transcript}?.scrollHeight > ${transcript}?.clientHeight`)) {
    throw new Error(`${label}: no scrollable history`)
  }
  await driver.js(`${transcript}.scrollTop = 150`)
  if (!await driver.until(`${jump}?.textContent.trim() === '마지막으로 이동'`)) throw new Error(`${label}: no Last button`)
  server.addIncoming(messageId, '이전 글을 읽는 중 도착한 메시지')
  if (!await driver.until(`${jump}?.textContent.trim() === '최신 글로 이동'`)) throw new Error(`${label}: no Latest button`)
  const visibleMessage = `(() => {
    const list = ${transcript}
    return [...list.querySelectorAll('.rocketchat-message-text')].find(body => {
      const rect = body.getBoundingClientRect()
      return rect.width > 0 && body.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
    })
  })()`
  const messagePoint = await driver.center(visibleMessage)
  if (!messagePoint) throw new Error(`${label}: no visible message`)
  const copy = `(${visibleMessage})?.closest('.rocketchat-message')?.querySelector('.rocketchat-message-copy')`
  const jumpRect = () => driver.js(`(() => {
    const { x, y, width } = ${jump}.getBoundingClientRect()
    const transcript = ${transcript}.getBoundingClientRect()
    return { x, y, width, center: transcript.x + transcript.width / 2, scroll: ${transcript}.scrollTop }
  })()`)
  const samePosition = (a, b) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && a.scroll === b.scroll
  await driver.move(...await driver.center(header))
  const initial = await jumpRect()
  await driver.move(...messagePoint)
  const showsCopy = await driver.until(`getComputedStyle(${copy}).opacity === '1'`)
  const overMessage = await jumpRect()
  check(`${label}: showing Copy keeps Latest centered at the same position`,
    showsCopy && Math.abs(initial.x + initial.width / 2 - initial.center) < 0.5 && samePosition(initial, overMessage),
    JSON.stringify({ initial, overMessage }))

  // The right quarter stays under the pointer even if the old hover style shifts the button right.
  const y = (await driver.center(jump))[1]
  await driver.move(initial.x + initial.width * 0.75, y)
  const hovered = await driver.until(`${jump}.matches(':hover')`)
  const overJump = await jumpRect()
  check(`${label}: hovering Latest keeps the button fixed`, hovered && samePosition(initial, overJump),
    JSON.stringify({ initial, overJump }))
  await driver.click(initial.x + initial.width * 0.75, y)
  check(`${label}: Latest still jumps to the new message`, await driver.until(`
    !${jump} && Math.abs(${transcript}.scrollHeight - ${transcript}.clientHeight - ${transcript}.scrollTop) <= 2
  `))
}

;(async () => {
  const server = await startRocketChatServer()
  const main = await connect()
  let detached
  try {
    await unlock(main)
    const settings = { enabled: true, baseUrl: server.baseUrl, userId: 'user1', token: server.token }
    const configured = await main.js(`window.electronAPI.rocketChatSettingsSave(${JSON.stringify(settings)})`)
    if (!configured.success) throw new Error('the Rocket.Chat fixture could not be enabled')
    await main.js(`${query('.workspace-indicator')}.click()`)
    if (!await main.until(`!!${query('#workspace-tab-rocketchat')}`)) throw new Error('no Rocket.Chat workspace tab')
    await main.js(`${query('#workspace-tab-rocketchat')}.click()`)
    const firstRoom = query('.rocketchat-rooms [aria-label="채팅방"] .rocketchat-room')
    if (!await main.until(`!!${firstRoom}`)) throw new Error('no Rocket.Chat room')
    await main.js(`${firstRoom}.click()`)
    await verifyJump(main, '.rocketchat-picker', server, 'newInMain', 'main window')

    await main.js(`${query('.rocketchat-picker [aria-label="별도 창에서 열기"]')}.click()`)
    detached = await connect(target => target.url.includes('rocketChatMode=true'))
    await verifyJump(detached, '#rocketchat-panel-room1', server, 'newInDetached', 'detached window')
    const problems = (await Promise.all([pageProblems(main), pageProblems(detached)])).flat()
    check('no console errors or CSP refusals', !problems.length, JSON.stringify(problems))
  } finally {
    detached?.close()
    main.close()
    await server.close()
  }
  finish()
})().catch(error => { console.error(error); process.exit(1) })
