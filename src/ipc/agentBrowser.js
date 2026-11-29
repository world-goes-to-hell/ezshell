const { setTimeout: delay } = require('node:timers/promises')
const { randomUUID } = require('node:crypto')
const { browserAgentUrl, publicBrowserUrl, createBrowserAgentAccess } = require('./agentBrowserAccess.js')
const { createAgentBrowserPage, treeDiff, LABEL, KEYS, STRUCTURAL_SELECTOR, BrowserAgentError } = require('./agentBrowserPage.js')

const TIMEOUT = 100_000
const MAX_STEPS = 24
const MAX_SURVEY_PAGES = 30
const SURVEY_PAGE_WAIT_MS = 5000
const SURVEY_TOTAL_WAIT_MS = 30_000
const SURVEY_QUIET_MS = 200
const MAX_TABS = 16
const MAX_PER_AGENT = 6
const MAX_TEXT = 4000
const DIRECT_INPUT_IDLE_MS = 2500
const REF = /^e[1-9][0-9]{0,11}$/
const CANCELLED = '작업 시간이 끝났거나 브라우저 조작이 중지되었습니다.'
const USER_STOPPED = '사용자가 작업을 중지했습니다'
const DENIED = '이 사이트의 브라우저 조작 권한이 없습니다.'
const MISSING = '이 에이전트에 맡겨진 브라우저 탭을 찾을 수 없습니다.'
const FAILURE = '페이지 조작에 실패했습니다. 브라우저 탭과 현재 snapshot을 확인해 주세요.'
const HELP_WAITING = '사용자 도움을 기다리고 있습니다. 다시 맡기면 받은편지함으로 알려 드립니다.'
const HELP_FIELDS = { task: 240, blockedAt: 160, request: 600 }
const STEP_LABELS = { click: '클릭', type: '입력', fill: '입력', select: '선택', press: '키 입력',
  navigate: '페이지 이동', wait: '페이지 응답 대기', expect: '페이지 상태 검증', snapshot: '페이지 읽기' }
const TOOL_LABELS = { 'browser-open': '페이지 열기', 'browser-snapshot': '페이지 읽기',
  'browser-screenshot': '화면 캡처', 'browser-console': '콘솔 확인', 'browser-do': '페이지 상태 확인', 'browser-survey': '페이지 둘러보기' }

function stepLabel(step, rows) {
  if (step.type !== 'click') return STEP_LABELS[step.type]
  const row = rows.find(item => item.ref === step.ref)
  const match = row?.text.match(/^\s*(\S+)\s+("(?:\\.|[^"\\])*")/)
  if (!match) return step.ref ? `클릭: ${step.ref}` : STEP_LABELS.click
  const name = JSON.parse(match[2]).slice(0, 80)
  return `클릭: ${name}${match[1] === 'button' ? ' 버튼' : ''}`
}

const error = message => { throw new BrowserAgentError(message) }
const surveyAddress = value => value.length > 220 ? value.slice(0, 219) + '…' : value
const string = (value, max, allowEmpty = false) => typeof value === 'string' && value.length <= max && (allowEmpty || value.length > 0)
const helpText = value => value.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim()
const ref = value => string(value, 13) && REF.test(value)
const bool = value => value === undefined || typeof value === 'boolean'
const url = value => Boolean(browserAgentUrl(value))
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const oneOf = (value, validators) => {
  const supplied = Object.keys(validators).filter(key => value[key] !== undefined)
  return supplied.length === 1 && validators[supplied[0]](value[supplied[0]])
}
const boundedInteger = (value, max) => Number.isInteger(value) && value >= 1 && value <= max
const timeout = step => step.timeoutMs === undefined || boundedInteger(step.timeoutMs, 30_000)
const query = value => string(value, 1000) && !!helpText(value)
const locatorOptions = value => bool(value.exact) && (value.nth === undefined || boundedInteger(value.nth, 1000))
const roleName = value => string(value.role, 40) && /^[a-zA-Z][a-zA-Z0-9]*$/.test(value.role) && query(value.name)
const locator = value => object(value) && locatorOptions(value) &&
  (value.role !== undefined || value.name !== undefined
    ? roleName(value) && value.label === undefined && value.text === undefined
    : oneOf(value, { label: query, text: query }))
const element = step => oneOf(step, { ref, locator }) && timeout(step)

function validExpect(step) {
  if (!timeout(step) || !bool(step.not) || !locatorOptions(step)) return false
  if (step.role !== undefined || step.name !== undefined) return roleName(step) && step.text === undefined && step.url === undefined
  return step.nth === undefined && step.exact === undefined && oneOf(step, { text: query, url: query })
}

function validStep(step) {
  if (!object(step)) return false
  switch (step.type) {
    case 'click': return element(step)
    case 'type': return element(step) && string(step.text, MAX_TEXT) && bool(step.submit)
    case 'fill': return element(step) && string(step.text, MAX_TEXT, true)
    case 'select': return element(step) && string(step.value, MAX_TEXT, true)
    case 'press': return KEYS.has(step.key)
    case 'navigate': return oneOf(step, { url, back: value => value === true, forward: value => value === true, reload: value => value === true })
    case 'wait': return timeout(step) && oneOf(step, { text: query, ref, gone: ref, url: query, locator })
    case 'expect': return validExpect(step)
    case 'snapshot': return bool(step.interactive)
    default: return false
  }
}

function validRequest(request) {
  switch (request.method) {
    case 'browser-open': return url(request.url)
    case 'browser-tabs': return true
    case 'browser-snapshot': return string(request.tabId, 100) && bool(request.interactive)
      && (request.ref === undefined || ref(request.ref)) && (request.selector === undefined || string(request.selector, 500))
      && (request.scope === undefined || request.scope === 'dialog')
      && [request.ref, request.selector, request.scope].filter(value => value !== undefined).length <= 1
      && (request.offset === undefined || (request.ref !== undefined && Number.isSafeInteger(request.offset) && request.offset >= 0))
    case 'browser-do': return string(request.tabId, 100)
      && Array.isArray(request.steps) && request.steps.length > 0 && request.steps.length <= MAX_STEPS && request.steps.every(validStep)
    case 'browser-survey': return string(request.tabId, 100) && oneOf(request, {
      urls: values => Array.isArray(values) && boundedInteger(values.length, MAX_SURVEY_PAGES) && values.every(url),
      links: options => object(options) && string(options.within, 500) && STRUCTURAL_SELECTOR.test(options.within) &&
        boundedInteger(options.max, MAX_SURVEY_PAGES) &&
        (options.offset === undefined || Number.isSafeInteger(options.offset) && options.offset >= 0)
    })
    case 'browser-screenshot': return string(request.tabId, 100) && bool(request.annotated)
    case 'browser-console': return string(request.tabId, 100)
    case 'browser-ask-user': return string(request.tabId, 100) &&
      Object.entries(HELP_FIELDS).every(([key, max]) => string(request[key], max) && Boolean(helpText(request[key])))
    default: return false
  }
}

function summarizeSurvey(pages) {
  const successful = pages.filter(page => !page.error)
  const majority = values => {
    const counts = new Map()
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
    return [...counts].filter(([, count]) => count > successful.length / 2).map(([value]) => value)
  }
  if (successful.length < 2) return { pages }
  const repeated = majority(successful.flatMap(page => [...new Set(page.headings)]))
  const [httpErrors] = majority(successful.map(page => page.httpErrors).filter(Number.isSafeInteger))
  const common = { ...(repeated.length ? { headings: repeated } : {}), ...(httpErrors === undefined ? {} : { httpErrors }) }
  if (!Object.keys(common).length) return { pages }
  return { common, pages: pages.map(page => {
    if (page.error) return page
    const { headings, httpErrors: errors, ...rest } = page
    return { ...rest, ...(headings === undefined ? {} : { headings: headings.filter(heading => !repeated.includes(heading)) }),
      ...(errors === httpErrors ? {} : { httpErrors: errors }) }
  }) }
}

function withAbort(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new BrowserAgentError(CANCELLED))
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
}

function createAgentBrowser({ directory, isLocked, getAgent, getTab, createTab, closeTab, announce, notify, nativeImage,
  getWaitingAgent = getAgent, deliverHelp, groupOf = () => null, makePage = createAgentBrowserPage }) {
  const access = createBrowserAgentAccess({ directory, isLocked, notify })
  const controls = new Map()
  const byContents = new Map()
  const opening = new Set()
  const diagnostics = new WeakMap()
  const status = control => Boolean(control) && !isLocked() && controls.get(control.id) === control && byContents.get(control.contents.id) === control
    && Boolean(getAgent(control.actor.id)) && !control.contents.isDestroyed()
  const active = control => status(control) && !control.paused
  const location = control => browserAgentUrl(control.contents.getURL())
  const canRead = control => access.permits(location(control), control.once)
  const helpMembers = help => [...controls.values()].filter(control => control.help === help)
  const safeError = (cause, operation) => operation.stopReason || operation.navigationError || (cause instanceof BrowserAgentError ? cause.message
    : cause?.name === 'AbortError' || operation.signal.aborted ? CANCELLED : FAILURE)

  function halt(control) {
    control.operation?.controller.abort()
    control.rows = []
    control.rowsUrl = undefined
    control.surveyLinks = undefined
    control.page.detach()
    if (!control.contents.isDestroyed() && control.contents.isLoadingMainFrame()) control.contents.stop()
  }

  function release(id) {
    const control = controls.get(id)
    if (!control) return false
    controls.delete(id)
    byContents.delete(control.contents.id)
    if (control.help?.pageId === id) {
      for (const member of helpMembers(control.help)) {
        member.help = null
        if (!member.contents.isDestroyed()) member.tab.publish()
      }
    }
    finishOpening(id)
    control.lifetime.abort()
    halt(control)
    if (!control.contents.isDestroyed()) control.tab.publish()
    return true
  }

  function finishOpening(id) {
    if (opening.delete(id)) notify('browser-agent-opening', { tabId: id, control: null })
  }

  function state(id) {
    const control = controls.get(id)
    return control && { agentId: control.actor.id, role: getWaitingAgent(control.actor.id)?.role ?? null,
      busy: Boolean(control.operation && !control.paused), paused: control.paused, lastActiveAt: control.lastActiveAt,
      step: control.paused ? null : control.operation?.step ?? null, directInput: control.directInput,
      help: control.help?.pageId === id ? control.help.notice : null }
  }

  async function setDirectInput(id, agentId, enabled) {
    const control = controls.get(id)
    if (!active(control) || control.actor.id !== agentId || typeof enabled !== 'boolean') return false
    if (!control.operation && Date.now() - control.lastActiveAt >= DIRECT_INPUT_IDLE_MS) return false
    const previous = control.directInput
    control.directInput = enabled
    try {
      if (control.operation?.controlsInput && !control.operation.finishing) await control.page.setUserInputBlocked(!enabled)
    } catch {
      if (active(control) && control.directInput === enabled) control.directInput = previous
      return false
    }
    if (!active(control)) return false
    control.tab.publish()
    return true
  }

  function blocksUserInput(id) {
    const control = controls.get(id)
    return Boolean(control?.operation && !control.paused && !control.directInput)
  }

  function stopWork(id, agentId) {
    if (isLocked() || !status(controls.get(id)) || controls.get(id).actor.id !== agentId) return false
    // A turn may be using more than one tab. Revoke them together so later steps and calls stop.
    for (const control of controls.values()) {
      if (control.actor.id !== agentId) continue
      if (control.operation) control.operation.stopReason = USER_STOPPED
      release(control.id)
    }
    return true
  }

  function assignPages(ids, agentId) {
    const actor = getAgent(agentId)
    const selected = new Set(ids)
    const pages = [...selected].map(id => [id, getTab(id)])
    if (isLocked() || !actor || !pages.length || pages.some(([id, tab]) => controls.get(id)?.help ||
      !tab || tab.workspace || tab.contents.isDestroyed() || tab.contents.isDevToolsOpened())) return false
    const added = pages.filter(([id]) => !controls.has(id)).length
    const otherPages = [...controls.values()].filter(item => item.actor.id === agentId && !selected.has(item.id)).length
    if (controls.size + added > MAX_TABS || otherPages + pages.length > MAX_PER_AGENT) return false
    for (const [id, tab] of pages) {
      if (controls.get(id)?.actor.id === agentId) {
        resume(id)
        continue
      }
      release(id)
      const control = { id, actor, tab, contents: tab.contents, once: new Set(), lifetime: new AbortController(),
        paused: false, directInput: false, operation: null, lastActiveAt: 0, pendingNavigation: 0, rows: [], page: makePage(tab.contents, nativeImage) }
      controls.set(id, control)
      byContents.set(tab.contents.id, control)
      tab.publish()
    }
    return true
  }
  const assign = (id, agentId) => assignPages([id], agentId)

  function pause(id) {
    const control = controls.get(id)
    if (!control || control.paused) return
    control.paused = true
    control.directInput = false
    control.lifetime.abort()
    halt(control)
    control.tab.publish()
  }

  function resume(id) {
    const control = controls.get(id)
    if (!control || !status(control) || control.contents.isDevToolsOpened()) return false
    if (control.paused) control.lifetime = new AbortController()
    control.paused = false
    control.tab.publish()
    return true
  }

  function resumePages(ids) {
    const owned = [...ids].map(id => controls.get(id))
    if (!owned.length || owned.some(control => !status(control) || control.help || control.contents.isDevToolsOpened())) return false
    for (const control of owned) resume(control.id)
    return true
  }

  function askUser(control, request) {
    if (!active(control) || control.operation) error('사용자에게 넘길 수 있도록 현재 브라우저 작업을 끝내 주세요.')
    if (!canRead(control)) error(DENIED)
    const notice = { id: randomUUID(), origin: location(control).origin }
    for (const key of Object.keys(HELP_FIELDS)) notice[key] = helpText(request[key])
    const help = { pageId: control.id, notice }
    const groupId = groupOf(control.id)?.groupId
    const members = [...controls.values()].filter(member => member === control ||
      (groupId && control.actor.id === member.actor.id && groupOf(member.id)?.groupId === groupId))
    for (const member of members) member.help = help
    for (const member of members) {
      pause(member.id)
      member.lastActiveAt = 0
      member.tab.publish()
    }
    return { waiting: true, message: '사용자가 다시 맡기면 메시지로 알려 줍니다. 지금 턴을 끝내세요.' }
  }

  function respondHelp({ tabId, helpId, decision } = {}) {
    const control = controls.get(tabId)
    const help = control?.help
    if (isLocked() || !help || help.pageId !== tabId || help.notice.id !== helpId ||
      !['resume', 'cancel'].includes(decision) || !getWaitingAgent(control.actor.id)) return false
    const members = helpMembers(help)
    if (decision === 'resume' && members.some(member => member.contents.isDestroyed() || member.contents.isDevToolsOpened())) return false
    // Delivery is synchronous. Retain the waiting state if the inbox cannot accept the notice.
    const { task, blockedAt } = help.notice
    const text = decision === 'resume'
      ? `사용자가 ${JSON.stringify(blockedAt)} 단계를 마쳤습니다. 화면을 다시 읽고 ${JSON.stringify(task)} 작업을 이어서 하세요 (tabId ${tabId}).`
      : `사용자가 작업을 취소했습니다 (tabId ${tabId}).`
    if (!deliverHelp) return false
    deliverHelp({ to: control.actor.id, requestId: `browser-help:${helpId}`, text })
    if (decision === 'cancel') {
      for (const member of members) release(member.id)
    } else {
      for (const member of members) {
        member.help = null
        member.wakingForHelp = !getAgent(member.actor.id)
        member.lifetime = new AbortController()
        member.paused = false
        member.tab.publish()
      }
    }
    return true
  }

  function clearPage(id) {
    const control = controls.get(id)
    if (!control) return
    control.page.clear()
    const survey = control.operation?.survey
    if (survey) {
      survey.pending.clear()
      survey.ignored.clear()
      survey.changedAt = Date.now()
    }
  }

  function permitsSubframe(control, url) {
    if (!control || control.paused) return true
    // Passive embeds do not prompt. A detached tab and ordinary browser tabs use normal navigation.
    return active(control) && (url === 'about:blank' || url === 'about:srcdoc' || access.permits(browserAgentUrl(url), control.once))
  }

  async function guardRequest(details) {
    const control = byContents.get(details.webContentsId)
    if (details.resourceType === 'subFrame') return permitsSubframe(control, details.url)
    if (!control || control.paused || details.resourceType !== 'mainFrame') return true
    const operation = control.operation
    const signal = operation?.signal ?? control.lifetime.signal
    const valid = () => active(control) && !signal.aborted && (!operation || operation.valid())
    const target = browserAgentUrl(details.url)
    if (valid() && access.permits(target, control.once)) return true
    control.pendingNavigation++
    try {
      const accepted = await access.allow(target, { actor: control.actor, tabId: control.id, once: control.once,
        valid, signal })
      if (accepted && valid() && access.permits(target, control.once)) return true
      if (operation && valid()) operation.navigationError = DENIED
      return false
    } finally {
      control.pendingNavigation--
    }
  }

  function record(tab, source, entry) {
    if (!source || !tab) return
    const entries = diagnostics.get(tab) ?? []
    entries.push({ origin: source.origin, ...entry })
    if (entries.length > 40) entries.shift()
    diagnostics.set(tab, entries)
  }

  function consoleMessage(id, { level, lineNumber, sourceId, frame }) {
    if (!['warning', 'error'].includes(level)) return
    const tab = getTab(id)
    if (!tab || !frame || frame !== tab.contents.mainFrame) return
    const source = browserAgentUrl(sourceId)
    if (!source || source.origin !== browserAgentUrl(tab.contents.getURL())?.origin) return
    // Arbitrary page console text can contain user credentials without any recognizable prefix.
    const survey = byContents.get(tab.contents.id)?.operation?.survey
    if (survey && level === 'error') survey.consoleErrors++
    record(tab, source, { level, ...(Number.isSafeInteger(lineNumber) && lineNumber > 0 ? { lineNumber } : {}) })
  }

  function requestFailed(details) {
    requestFinished(details)
    const control = byContents.get(details.webContentsId)
    if (!control || details.error === 'net::ERR_ABORTED') return
    const source = browserAgentUrl(details.url)
    if (source?.origin !== location(control)?.origin) return
    record(control.tab, source, { level: 'request', message: `${details.error} (${details.resourceType})` })
  }

  function requestStarted(details) {
    if (details.resourceType !== 'xhr') return
    const control = byContents.get(details.webContentsId)
    const operation = control?.operation
    if (!operation?.survey || operation.survey.ignored.has(details.id) || !operation.valid() ||
      !canRead(control) || details.frame !== control.contents.mainFrame) return
    const current = location(control)
    if (browserAgentUrl(details.url)?.origin !== current?.origin) return
    operation.survey.pending.add(details.id)
    operation.survey.changedAt = Date.now()
  }

  function requestFinished(details) {
    const survey = byContents.get(details.webContentsId)?.operation?.survey
    if (survey?.pending.delete(details.id)) survey.changedAt = Date.now()
    survey?.ignored.delete(details.id)
  }

  function requestRedirected(details) {
    if (details.resourceType !== 'xhr') return
    const control = byContents.get(details.webContentsId)
    const survey = control?.operation?.survey
    if (!survey || (!survey.pending.has(details.id) && details.frame !== control.contents.mainFrame)) return
    const origin = location(control)?.origin
    if (browserAgentUrl(details.url)?.origin === origin && browserAgentUrl(details.redirectURL)?.origin === origin) return
    if (survey.pending.delete(details.id)) survey.changedAt = Date.now()
    survey.ignored.add(details.id)
  }

  function downloadBlocked(contents, frame, item) {
    const control = byContents.get(contents.id)
    const operation = control?.operation
    if (!operation?.downloads || !operation.valid() || !canRead(control) || frame !== contents.mainFrame) return
    if (operation.downloads.length >= 5) return
    const source = item.getURL()
    let filename
    const sourceOrigin = browserAgentUrl(source) ?? (source.startsWith('blob:') ? browserAgentUrl(source.slice(5)) : null)
    if (access.permits(sourceOrigin, control.once) || source.startsWith('data:')) {
      filename = helpText(item.getFilename().split(/[\\/]/).at(-1)).slice(0, 160)
    }
    const entry = { status: 'blocked', ...(filename ? { filename } : {}) }
    operation.downloads.push(entry)
    notify('browser-agent-download-blocked', entry)
  }

  async function operate(control, request, permitted, requestSignal, startUrl) {
    if (!active(control)) error(control.paused ? '사용자가 조작 중입니다. 탭에서 다시 맡겨 주세요.' : MISSING)
    if (control.operation) error('이 브라우저 탭에서 진행 중인 작업이 있습니다.')
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, control.lifetime.signal, requestSignal, AbortSignal.timeout(TIMEOUT)])
    const valid = () => active(control) && permitted() && !signal.aborted
    const operation = { controller, signal, valid, navigationError: null, stopReason: null, step: TOOL_LABELS[request.method],
      downloads: request.method === 'browser-do' ? [] : undefined,
      controlsInput: Boolean(control.tab.published && control.page.setUserInputBlocked) }
    if (Date.now() - control.lastActiveAt >= DIRECT_INPUT_IDLE_MS) control.directInput = false
    control.lastActiveAt = Date.now()
    control.operation = operation
    const viewport = control.tab.backgroundWork?.(true)
    const alive = () => {
      if (!valid()) error(CANCELLED)
      if (operation.navigationError) error(operation.navigationError)
    }
    const check = () => {
      alive()
      if (!canRead(control)) error(DENIED)
    }
    const allow = async dest => {
      alive()
      const ok = await access.allow(dest, { actor: control.actor, tabId: control.id, once: control.once, valid, signal })
      alive()
      if (!ok || !access.permits(dest, control.once)) error(DENIED)
    }
    const read = async options => {
      const { rows, ...snapshot } = await control.page.snapshot(check, options)
      check()
      control.rows = rows
      control.rowsUrl = publicBrowserUrl(control.contents.getURL())
      return snapshot
    }
    const settle = () => control.page.settle(check, signal, () => control.pendingNavigation > 0, viewport)
    const navigate = async (step, beforeLoad) => {
      const { contents } = control
      const history = contents.navigationHistory
      let dest = step.url ? browserAgentUrl(step.url) : location(control)
      let offset = 0
      if (step.back || step.forward) {
        offset = step.back ? -1 : 1
        if (!history.canGoToOffset(offset)) error('이동할 브라우저 기록이 없습니다.')
        dest = browserAgentUrl(history.getEntryAtIndex(history.getActiveIndex() + offset)?.url)
      }
      await allow(dest)
      beforeLoad?.()
      const loaded = step.url ? contents.loadURL(dest.href) : new Promise((resolve, reject) => {
        const failed = (_event, _code, _description, _url, isMainFrame) => {
          if (isMainFrame) { cleanup(); reject(new BrowserAgentError(FAILURE)) }
        }
        const cleanup = () => {
          contents.off('did-stop-loading', completed)
          contents.off('did-navigate-in-page', sameDocument)
          contents.off('did-fail-load', failed)
          signal.removeEventListener('abort', cleanup)
        }
        const completed = () => { cleanup(); resolve() }
        const sameDocument = (_event, _url, main) => { if (main) completed() }
        contents.on('did-stop-loading', completed)
        contents.on('did-navigate-in-page', sameDocument)
        contents.on('did-fail-load', failed)
        signal.addEventListener('abort', cleanup, { once: true })
        if (offset) history.goToOffset(offset)
        else contents.reload()
      })
      await withAbort(loaded, signal)
      check()
      await settle()
    }
    const poll = async (step, test) => {
      const until = Date.now() + (step.timeoutMs ?? 5000)
      do {
        check()
        const result = await test()
        if (result) return result
        if (Date.now() >= until) break
        await delay(Math.min(80, Math.max(0, until - Date.now())), undefined, { signal })
      } while (Date.now() < until)
      return null
    }
    const wait = async step => {
      const target = step.role ? step : step.locator
      const matches = async () => target ? Boolean(await control.page.locate(check, target)) : control.page.matches(check, step)
      const passed = await poll(step, async () => await matches() !== (step.not === true))
      if (!passed) error(step.type === 'expect' ? '페이지 상태가 예상과 다릅니다.' : '기다리던 페이지 상태가 시간 안에 나타나지 않았습니다.')
    }
    const waitForSurvey = async budget => {
      const started = Date.now()
      const until = started + Math.min(budget, SURVEY_PAGE_WAIT_MS)
      const activity = operation.survey
      let summary
      do {
        check()
        if (!activity.pending.size || !summary) summary = await control.page.survey(check, null)
        if (!summary.loading && !activity.pending.size && Date.now() - Math.max(started, activity.changedAt) >= SURVEY_QUIET_MS) {
          return { summary, waitedMs: Date.now() - started }
        }
        const remaining = until - Date.now()
        if (remaining <= 0) break
        await delay(Math.min(175, remaining), undefined, { signal })
      } while (true)
      const waitedMs = Date.now() - started
      if (activity.pending.size) summary = await control.page.survey(check, null)
      if (summary.loading || activity.pending.size) summary = { ...summary, loading: true, waitedMs }
      return { summary, waitedMs }
    }
    const survey = async () => {
      let addresses = request.urls
      let pagination
      let source
      const checkSource = () => {
        alive()
        if (source && !access.permits(source, control.once)) error(DENIED)
      }
      if (request.links) {
        const { within, max, offset = 0 } = request.links
        if (!offset || control.surveyLinks?.within !== within) {
          await settle()
          const collected = await control.page.survey(check, within)
          source = browserAgentUrl(collected.source)
          if (!access.permits(source, control.once)) error(DENIED)
          control.surveyLinks = { within, ...collected, source }
        }
        const { urls, collectionTruncated } = control.surveyLinks
        source = control.surveyLinks.source
        checkSource()
        addresses = urls.slice(offset, offset + max)
        const skipped = Math.max(0, urls.length - offset - addresses.length)
        pagination = { skipped, ...(skipped ? { nextOffset: offset + addresses.length } : {}),
          ...(collectionTruncated ? { collectionTruncated: true } : {}) }
      }
      const pages = []
      const result = () => ({ label: LABEL, ...pagination, ...summarizeSurvey(pages) })
      let budget = SURVEY_TOTAL_WAIT_MS
      for (const [index, address] of addresses.entries()) {
        operation.step = `페이지 둘러보기 (${index + 1}/${addresses.length})`
        operation.survey = { consoleErrors: 0, pending: new Set(), ignored: new Set(), changedAt: 0 }
        control.tab.publish()
        const requested = publicBrowserUrl(address)
        try {
          checkSource()
          await navigate({ url: address }, checkSource)
          const { summary, waitedMs } = await waitForSurvey(budget)
          budget = Math.max(0, budget - waitedMs)
          const current = publicBrowserUrl(control.contents.getURL())
          pages.push({ url: surveyAddress(current), ...(current !== requested ? { redirectedFrom: surveyAddress(requested) } : {}),
            ...summary, consoleErrors: operation.survey.consoleErrors })
        } catch (cause) {
          if (!valid()) throw cause
          const message = safeError(cause, operation)
          if (message === DENIED) return { ...result(), failedAt: index, error: message }
          pages.push({ url: surveyAddress(requested), error: message })
        }
      }
      return result()
    }

    const stopOnCancel = () => {
      if (controls.get(control.id) === control && !control.contents.isDestroyed() && control.contents.isLoadingMainFrame()) control.contents.stop()
    }
    signal.addEventListener('abort', stopOnCancel, { once: true })
    control.tab.publish()
    const run = async () => {
      if (operation.controlsInput) {
        await control.page.setUserInputBlocked(!control.directInput)
        alive()
      }
      if (startUrl) {
        await navigate({ url: startUrl.href })
        return read({ interactive: true })
      }
      await allow(location(control))
      if (request.method === 'browser-snapshot') { await settle(); return read(request) }
      if (request.method === 'browser-survey') return survey()
      if (request.method === 'browser-screenshot') {
        await settle()
        return await control.page.screenshot(check, request.annotated)
      }
      if (request.method === 'browser-console') {
        check()
        const origin = location(control).origin
        return { label: LABEL, entries: (diagnostics.get(control.tab) ?? []).filter(entry => entry.origin === origin)
          .map(({ origin: _origin, ...entry }) => entry) }
      }

      let before = control.rows
      let beforeUrl = control.rowsUrl ?? publicBrowserUrl(control.contents.getURL())
      let page
      const recordNavigation = async snapshot => {
        const next = publicBrowserUrl(control.contents.getURL())
        if (next === beforeUrl) return
        if (!snapshot) await read({})
        before = control.rows
        beforeUrl = next
        page = { label: LABEL, url: surveyAddress(next), ...await control.page.survey(check, null) }
      }
      const diff = () => treeDiff(before, control.rows)
      const extras = () => ({ ...(page ? { page } : {}),
        ...(operation.downloads.length ? { downloads: operation.downloads } : {}) })
      let done = 0
      let tree
      try {
        await settle()
        await recordNavigation(false)
        for (const step of request.steps) {
          check()
          operation.step = stepLabel(step, control.rows)
          control.tab.publish()
          if (step.type === 'navigate') await navigate(step)
          else if (step.type === 'wait' || step.type === 'expect') await wait(step)
          else if (step.type === 'snapshot') tree = (await read(step)).tree
          else {
            const target = step.locator ? await poll(step, () => control.page.locate(check, step.locator, step.type)) : undefined
            if (step.locator && !target) error('조건에 맞는 요소를 시간 안에 찾을 수 없습니다.')
            await control.page.perform(check, step, target)
            await settle()
          }
          done++
          await recordNavigation(step.type === 'snapshot')
        }
        if (request.steps.at(-1).type !== 'snapshot') {
          tree = undefined
          await read({})
          await recordNavigation(true)
        }
        check()
        return { done, diff: diff(), ...extras(), ...(tree === undefined ? {} : { tree }) }
      } catch (cause) {
        const message = safeError(cause, operation)
        let partialDiff = treeDiff([], [])
        const failedExpect = request.steps[done]?.type === 'expect'
        let failureTree
        if ((done || failedExpect) && valid() && !operation.navigationError && canRead(control)) {
          try {
            const snapshot = await read(failedExpect ? { interactive: true, maxRows: 24 } : {})
            await recordNavigation(true)
            partialDiff = diff()
            if (failedExpect) failureTree = snapshot.tree
          } catch {}
        }
        return { done, ...(done < request.steps.length ? { failedAt: done } : {}),
          error: message, diff: partialDiff, ...extras(), ...(failureTree === undefined ? {} : { tree: failureTree }) }
      }
    }
    try {
      return await withAbort(run(), signal)
    } catch (cause) {
      error(safeError(cause, operation))
    } finally {
      signal.removeEventListener('abort', stopOnCancel)
      if (control.operation === operation) {
        operation.finishing = true
        control.lastActiveAt = Date.now()
        if (operation.controlsInput) await control.page.setUserInputBlocked(false).catch(() => {})
        control.operation = null
        control.tab.backgroundWork?.(false)
        if (control.tab.isShowing?.()) void control.page.useNativeViewport?.()
      }
      if (controls.get(control.id) === control && !control.contents.isDestroyed()) control.tab.publish()
    }
  }

  async function open(agentId, address, permitted, signal, opener) {
    const id = createTab({ openerId: opener?.id })
    if (!id || !assign(id, agentId)) {
      if (id) closeTab(id)
      error('에이전트 브라우저 탭을 더 열 수 없습니다.')
    }
    try {
      const work = operate(controls.get(id), { method: 'browser-open' }, permitted, signal, address)
      // Until navigation is approved and ready, the agent pane can stop it without adding a tab to the UI.
      opening.add(id)
      notify('browser-agent-opening', { tabId: id, control: state(id) })
      const snapshot = await work
      if (!permitted() || signal.aborted || !active(controls.get(id))) error(CANCELLED)
      announce(id)
      return { tabId: id, ...groupOf(id), snapshot }
    } catch (cause) {
      closeTab(id)
      throw cause
    } finally {
      finishOpening(id)
    }
  }

  function openPopup(openerId, address) {
    const opener = controls.get(openerId)
    const target = browserAgentUrl(address)
    if (!active(opener) || !target) return
    const signal = opener.lifetime.signal
    void open(opener.actor.id, target, () => active(opener) && !signal.aborted, signal, opener).catch(() => {})
  }

  async function tool(agentId, request, permitted, signal) {
    if (isLocked() || signal.aborted || !permitted() || !getAgent(agentId)) error(CANCELLED)
    if (!validRequest(request)) error('브라우저 도구 입력이 올바르지 않습니다.')
    if (request.method === 'browser-tabs') {
      return { label: LABEL, tabs: [...controls.values()].filter(control => control.actor.id === agentId && status(control))
        .map(control => ({ tabId: control.id, ...groupOf(control.id), paused: control.paused, busy: Boolean(control.operation),
          ...(control.help ? { waitingForUser: true } : {}),
          ...(!control.paused && canRead(control)
            ? { title: control.contents.getTitle().slice(0, 200), url: publicBrowserUrl(control.contents.getURL()) } : {}) })) }
    }
    if (request.method === 'browser-open') {
      return open(agentId, browserAgentUrl(request.url), permitted, signal)
    }
    const control = controls.get(request.tabId)
    if (!control || control.actor.id !== agentId) error(MISSING)
    if (control.help) error(HELP_WAITING)
    if (request.method === 'browser-ask-user') return askUser(control, request)
    return operate(control, request, permitted, signal)
  }

  return { tool, openPopup, access, assign, assignPages, release, stopWork, respondHelp, setDirectInput, blocksUserInput, pause, resumePages, clearPage,
    guardRequest, consoleMessage, requestStarted, requestFinished, requestRedirected, requestFailed, downloadBlocked,
    useNativeViewport(id) {
      const control = controls.get(id)
      if (control && !control.operation) void control.page.useNativeViewport?.()
    },
    permitsSubframe: (id, url) => permitsSubframe(controls.get(id), url),
    owns: id => controls.has(id) && !controls.get(id).paused,
    state,
    openings: () => [...opening].map(tabId => ({ tabId, control: state(tabId) })),
    update() {
      for (const control of controls.values()) {
        if (status(control)) control.wakingForHelp = false
        else if (isLocked() || control.contents.isDestroyed() || (!control.help && !control.wakingForHelp) ||
          !getWaitingAgent(control.actor.id)) release(control.id)
      }
    },
    close() {
      for (const id of controls.keys()) release(id)
      access.clear()
    }
  }
}

module.exports = { createAgentBrowser, validRequest, summarizeSurvey }
