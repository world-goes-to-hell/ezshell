const fs = require('node:fs')
const path = require('node:path')
const { connect, createChecks, openLocalAgent, pageProblems, SET, sleep, unlock } = require('../support/driver')
const { startRocketChatServer } = require('../support/rocketChatServer')

const { check, finish } = createChecks()
const profile = process.env.E2E_PROFILE

async function readInbox(id) {
  const reply = path.join(profile, id + '-mcp-response')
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
  const settings = '.rocketchat-settings'
  const picker = '.rocketchat-picker'
  const draft = '.copied-text-agent-dialog'
  const tab = '#workspace-tab-rocketchat'
  const badge = tab + ' .rocketchat-tab-count'
  const room = '.workspace-panel .rocketchat-room'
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
    await press('.settings-modal [aria-label="Close"]')
    check('the right workspace tab shows unread even before a terminal opens', await until(
      q(badge) + '?.textContent === "2" && !!' + q('.btn-quick-connect') +
      ' && Math.abs(' + q('.workspace-panel') + '.getBoundingClientRect().right - document.documentElement.clientWidth) < 2'))
    await press(tab)
    check('the workspace shows the unread DM and its mention', await until(
      q(room) + '?.textContent.includes("하나") && ' + q(room) + '.textContent.includes("@1") && ' +
      'document.querySelectorAll(".workspace-panel .rocketchat-room").length === 1'))
    await driver.shot('rocketchat-workspace')
    await press('.sidebar-toggle')
    check('folding the left sidebar keeps both previews and the Rocket.Chat tab stays on the right', await until(
      '!' + q('.rail-summary .rocketchat-count') + ' && document.querySelectorAll(".rail-group[data-peek-target]").length === 2 && !!' + q(room)))
    await press(room)
    check('the picker shows the most recent page, hides system messages and renders attachments as text', await until(
      'document.querySelectorAll(".rocketchat-message").length === 49 && ' +
      q(picker) + '.textContent.includes("[첨부: 상태표]") && !' + q(picker) + '.textContent.includes("시스템 가입 기록") && !' +
      q(picker + ' .rocketchat-messages a')))
    const older = button(picker, '이전 대화 더 보기')
    await js(older + '.click()')
    check('loading earlier messages keeps the unread count and uses a single older page', await until(
      'document.querySelectorAll(".rocketchat-message").length === 59 && ' +
      q(badge) + '?.textContent === "2"') && server.calls.history === 2)
    const boxes = 'Array.from(document.querySelectorAll(".rocketchat-message input"))'
    await js(boxes + '.at(-3).click()')
    await js(boxes + '.at(-1).dispatchEvent(new MouseEvent("click",{bubbles:true,shiftKey:true}))')
    check('Shift+click chooses the intervening visible messages', await until(
      q('.rocketchat-selection-count') + '?.textContent === "3개 선택"'))
    await js(button(picker, '에이전트에게 보내기') + '.click()')
    check('the existing draft dialog shows masked content, the preface, and the attachment name', await until(
      q(draft + ' .modal-title') + '?.textContent.includes("로켓챗 내용 보내기") && ' +
      q(draft + ' textarea') + '?.value.includes("password: ***") && ' +
      q(draft + ' textarea') + '.value.includes("먼저 원인을 분석") && ' +
      q(draft + ' textarea') + '.value.includes("[첨부: 상태표]") && !' +
      q(draft + ' textarea') + '.value.includes("fixture-private") && ' + q(draft + ' button[type=submit]') + '.disabled'))
    await js(button(draft, '취소') + '.click()')
    await until('!' + q(draft))
    const workspace = path.join(profile, 'rocket-work')
    fs.mkdirSync(workspace)
    await openLocalAgent(driver, 'claude', workspace)
    const recipient = await until('window.electronAPI.agentMessagesSnapshot().then(state => state?.agents.find(a => a.active && a.mcpConnected)?.id)', 15000)
    if (!recipient) throw new Error('the local agent fixture did not connect')
    const id = await js('window.electronAPI.agentMessagesSnapshot().then(state => state.agents.find(a => a.active && a.mcpConnected).id)')
    await press(tab)
    await until('!!' + q(room))
    await press(room)
    await until(boxes + '.length > 0')
    await js('Array.from(document.querySelectorAll(".rocketchat-select-person")).at(-1).click()')
    check('all messages by the selected sender can be chosen', await until(
      q('.rocketchat-selection-count') + '?.textContent === "24개 선택"'))
    await driver.shot('rocketchat-picker')
    await js(button(picker, '에이전트에게 보내기') + '.click()')
    await until('!!' + q(draft + ' textarea'))
    const edited = (await js(q(draft + ' textarea') + '.value')) + '\n테스트에서 편집한 요청입니다.'
    await js(`(() => {
      const textarea = ${q(draft + ' textarea')}
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(textarea, ${JSON.stringify(edited)})
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    const agent = q(draft + ' .agent-target-agent[data-agent-id="' + id + '"]')
    if (!await until('!!' + agent, 10000)) throw new Error('the draft did not list the local agent')
    await js(agent + '.click()')
    await press(draft + ' button[type=submit]')
    check('the edited message arrives once via the existing agent inbox', await until('!' + q(draft)) &&
      (await readInbox(id)).filter(message => message.from === 'user' && message.text === edited).length === 1)
    check('the integration only issued GET requests', server.calls.writes === 0)

    await openSettings()
    await press(settings + ' input[role=switch]')
    check('switching off removes the tab and returns to the history panel', await until(
      '!' + q(tab) + ' && ' + q('#workspace-tab-history') + '?.getAttribute("aria-selected") === "true"'))
    await press('.settings-modal [aria-label="Close"]')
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
