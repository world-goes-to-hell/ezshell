import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAgentBrowser, summarizeSurvey, validRequest } from './agentBrowser.js'
import { browserAgentUrl, publicBrowserUrl, createBrowserAgentAccess } from './agentBrowserAccess.js'
import { agentTree, createAgentBrowserPage, fieldValues, imageLayout, LABEL, locateNodes, optionByName, treeDiff } from './agentBrowserPage.js'

const origins = { local: 'http://localhost:1234', outside: 'https://example.com', redirect: 'https://example.org' }
const dirs = []
const directory = () => {
  const created = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-browser-agent-'))
  dirs.push(created)
  return created
}
const signal = () => new AbortController().signal
const accepts = () => true

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function fixture() {
  const tabs = new Map()
  const pageGroups = new Map()
  let locked = false
  let sleeping = false
  let next = 1
  const notify = vi.fn()
  const announce = vi.fn()
  const getWaitingAgent = id => ['claude-1', 'codex-1'].includes(id) ? { id, role: '개발' } : null
  const getAgent = id => sleeping ? null : getWaitingAgent(id)
  const deliverHelp = vi.fn()
  const makePage = vi.fn(() => ({
    settle: vi.fn(), perform: vi.fn(), clear: vi.fn(), detach: vi.fn(),
    locate: vi.fn(), matches: vi.fn(), survey: vi.fn(async check => { check(); return { title: 'Fixture', status: 200 } }),
    snapshot: vi.fn(async check => { check(); return { tree: LABEL, rows: [] } })
  }))
  const createTab = (workspace = false, current = origins.local) => {
    const id = `tab-${next++}`
    const contents = Object.assign(new EventEmitter(), {
      id: next, current, mainFrame: {}, isDestroyed: () => false, isDevToolsOpened: () => false,
      isLoadingMainFrame: () => false, getURL() { return this.current },
      getTitle: () => 'Page', loadURL: vi.fn(async dest => { contents.current = dest })
    })
    tabs.set(id, { contents, workspace, publish: vi.fn() })
    return id
  }
  const browser = createAgentBrowser({
    directory: directory(), isLocked: () => locked, getAgent, getWaitingAgent, deliverHelp, getTab: id => tabs.get(id),
    createTab: ({ openerId }) => {
      const id = createTab()
      const group = pageGroups.get(openerId)
      pageGroups.set(id, { groupId: group?.groupId ?? `group-${id}`, primary: !group, openedBy: openerId ? 'popup' : 'browser_open' })
      return id
    },
    groupOf: id => pageGroups.get(id),
    closeTab: id => { browser.release(id); tabs.delete(id); pageGroups.delete(id) },
    announce, notify, makePage
  })
  return { browser, createTab, tabs, makePage, announce, notify, deliverHelp, lock: () => { locked = true },
    sleep: value => { sleeping = value; browser.update() },
    tool: (id, request, requestSignal = signal()) => browser.tool(id, request, accepts, requestSignal) }
}

describe('browser agent permissions', () => {
  it('requires a separate approval for each exact origin and persists only always approvals', async () => {
    const dir = directory()
    const access = createBrowserAgentAccess({ directory: dir, notify: vi.fn(), isLocked: () => false })
    const actor = { id: 'codex-1' }
    const once = new Set()
    const can = value => access.allow(browserAgentUrl(value), { actor, once, valid: accepts, signal: signal() })
    expect(await can(origins.local)).toBe(true)
    expect(access.permissions()).toEqual([])
    const first = can(origins.outside)
    expect(access.decide({ id: access.permissions()[0].id, decision: 'once' })).toBe(true)
    expect(await first).toBe(true)
    expect(access.origins()).toEqual([])
    const second = can(origins.outside + ':8443')
    expect(access.decide({ id: access.permissions()[0].id, decision: 'always' })).toBe(true)
    expect(await second).toBe(true)
    const restored = createBrowserAgentAccess({ directory: dir, notify: vi.fn(), isLocked: () => false })
    expect(restored.origins()).toEqual([origins.outside + ':8443'])
    expect(restored.permits(browserAgentUrl(origins.outside))).toBe(false)
    expect(restored.forget(origins.outside + ':8443')).toBe(true)
    expect(restored.origins()).toEqual([])
  })

  it('keeps pending once approvals separate between pages owned by the same agent', async () => {
    const access = createBrowserAgentAccess({ directory: directory(), notify: vi.fn(), isLocked: () => false })
    const actor = { id: 'codex-1' }
    const target = browserAgentUrl(origins.outside)
    const firstOnce = new Set()
    const secondOnce = new Set()
    const first = access.allow(target, { actor, tabId: 'first', once: firstOnce, valid: accepts, signal: signal() })
    const second = access.allow(target, { actor, tabId: 'second', once: secondOnce, valid: accepts, signal: signal() })
    const [firstApproval, secondApproval] = access.permissions()
    expect([firstApproval?.tabId, secondApproval?.tabId]).toEqual(['first', 'second'])
    access.decide({ id: firstApproval.id, decision: 'once' })
    expect(await first).toBe(true)
    expect(access.permits(target, secondOnce)).toBe(false)
    access.decide({ id: secondApproval.id, decision: 'deny' })
    expect(await second).toBe(false)
  })

  it('does not expose unassigned, foreign, workspace, or paused tabs to browser operations', async () => {
    const { browser, createTab, tabs, tool, lock } = fixture()
    const tabId = createTab()
    const workspace = createTab(true)
    expect(browser.assign(workspace, 'codex-1')).toBe(false)
    const list = id => tool(id, { method: 'browser-tabs' })
    const snapshot = id => tool(id, { method: 'browser-snapshot', tabId })
    expect((await list('codex-1')).tabs).toEqual([])
    expect(browser.assign(tabId, 'codex-1')).toBe(true)
    tabs.get(tabId).contents.current += '/login?code=example#example'
    expect((await list('codex-1')).tabs).toMatchObject([{ tabId, url: origins.local + '/login' }])
    expect((await list('claude-1')).tabs).toEqual([])
    await expect(snapshot('claude-1')).rejects.toThrow()
    browser.pause(tabId)
    tabs.get(tabId).contents.current = origins.outside
    expect((await list('codex-1')).tabs).toEqual([{ tabId, busy: false, paused: true }])
    await expect(snapshot('codex-1')).rejects.toThrow('사용자가 조작 중')
    expect(browser.resumePages([tabId])).toBe(true)
    expect(browser.release(tabId)).toBe(true)
    await expect(snapshot('codex-1')).rejects.toThrow()
    lock()
    await expect(list('codex-1')).rejects.toThrow()
  })

  it('gates each main-frame request and cancels a pending redirect when the user takes over', async () => {
    const { browser, createTab, tabs } = fixture()
    const tabId = createTab()
    browser.assign(tabId, 'codex-1')
    const request = (url, resourceType = 'mainFrame') =>
      browser.guardRequest({ webContentsId: tabs.get(tabId).contents.id, resourceType, url })
    expect(await request(origins.local)).toBe(true)
    expect(await request('file:///secret')).toBe(false)
    const first = request(origins.outside)
    const [approval] = browser.access.permissions()
    expect(approval).toMatchObject({ origin: origins.outside, tabId, agentId: 'codex-1' })
    browser.access.decide({ id: approval.id, decision: 'once' })
    expect(await first).toBe(true)
    const redirect = request(origins.redirect)
    expect(browser.access.permissions()).toMatchObject([{ origin: origins.redirect }])
    browser.pause(tabId)
    expect(await redirect).toBe(false)
    expect(browser.access.permissions()).toEqual([])
  })

  it('allows subframe documents only for permitted origins while an agent controls the tab', async () => {
    const { browser, createTab, tabs } = fixture()
    const tabId = createTab()
    const request = (url, resourceType = 'subFrame') =>
      browser.guardRequest({ webContentsId: tabs.get(tabId).contents.id, resourceType, url })
    expect(await request(origins.outside)).toBe(true)
    browser.assign(tabId, 'codex-1')
    expect(browser.permitsSubframe(tabId, origins.outside)).toBe(false)
    expect(await request(origins.outside)).toBe(false)
    expect(await request(origins.local)).toBe(true)
    expect(browser.permitsSubframe(tabId, 'about:srcdoc')).toBe(true)
    expect(await request(origins.outside, 'image')).toBe(true)
    expect(browser.access.permissions()).toEqual([])
    const navigation = request(origins.outside, 'mainFrame')
    browser.access.decide({ id: browser.access.permissions()[0].id, decision: 'once' })
    expect(await navigation).toBe(true)
    expect(await request(origins.outside)).toBe(true)
    expect(await request(origins.redirect)).toBe(false)
    browser.pause(tabId)
    expect(await request(origins.redirect)).toBe(true)
  })

  it('runs steps in order and reports the first failure without running later steps', async () => {
    const { browser, createTab, makePage, tool } = fixture()
    const tabId = createTab()
    browser.assign(tabId, 'codex-1')
    const page = makePage.mock.results[0].value
    page.perform.mockImplementationOnce(async (_check, step) => {
      expect(step).toMatchObject({ type: 'fill', ref: 'e1' })
    }).mockRejectedValueOnce(new Error('private page data'))
    const result = await tool('codex-1', { method: 'browser-do', tabId, steps: [
      { type: 'fill', ref: 'e1', text: 'username' }, { type: 'click', ref: 'e2' }, { type: 'press', key: 'Enter' }
    ] })
    expect(result).toMatchObject({ done: 1, failedAt: 1, error: expect.any(String) })
    expect(result.error).not.toContain('private page data')
    expect(page.perform).toHaveBeenCalledTimes(2)
  })

  it('keeps explicit direct input local to one page and resets it after a lull or pause', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000)
    try {
      const { browser, createTab, makePage, tool } = fixture()
      const first = createTab()
      const second = createTab()
      browser.assignPages([first, second], 'codex-1')
      const inputBlocked = vi.fn()
      for (const [index, id] of [first, second].entries()) {
        makePage.mock.results[index].value.snapshot.mockImplementation(async check => {
          check()
          inputBlocked(id, browser.blocksUserInput(id))
          return { tree: LABEL, rows: [] }
        })
      }
      const read = tabId => tool('codex-1', { method: 'browser-snapshot', tabId })
      await read(first)
      expect(inputBlocked).toHaveBeenLastCalledWith(first, true)
      expect(await browser.setDirectInput(first, 'claude-1', true)).toBe(false)
      expect(await browser.setDirectInput(first, 'codex-1', true)).toBe(true)
      now.mockReturnValue(11_000)
      await read(first)
      expect(inputBlocked).toHaveBeenLastCalledWith(first, false)
      await read(second)
      expect(inputBlocked).toHaveBeenLastCalledWith(second, true)
      now.mockReturnValue(14_000)
      await read(first)
      expect(inputBlocked).toHaveBeenLastCalledWith(first, true)
      expect(await browser.setDirectInput(first, 'codex-1', true)).toBe(true)
      browser.pause(first)
      expect(browser.state(first).directInput).toBe(false)
    } finally { now.mockRestore() }
  })

  it('reports the current step and stops only the requested agent before sending later requests', async () => {
    const { browser, createTab, tabs, makePage, tool } = fixture()
    const tabId = createTab()
    const sameAgent = createTab()
    const otherAgent = createTab()
    browser.assign(tabId, 'codex-1')
    browser.assign(sameAgent, 'codex-1')
    browser.assign(otherAgent, 'claude-1')
    const page = makePage.mock.results[0].value
    page.snapshot.mockResolvedValueOnce({ tree: LABEL, rows: [{ ref: 'e1', text: 'button "로그인"' }] })
    await tool('codex-1', { method: 'browser-snapshot', tabId })
    expect(browser.state(tabId)).toMatchObject({ busy: false, lastActiveAt: expect.any(Number), step: null })
    let finishClick
    page.perform.mockImplementationOnce(() => new Promise(resolve => { finishClick = resolve }))
    const running = tool('codex-1', { method: 'browser-do', tabId, steps: [
      { type: 'click', ref: 'e1' }, { type: 'navigate', url: origins.local + '/after-stop' }
    ] })
    const stopped = expect(running).rejects.toThrow('사용자가 작업을 중지했습니다')
    await vi.waitFor(() => expect(page.perform).toHaveBeenCalledTimes(1))
    expect(browser.state(tabId)).toMatchObject({ busy: true, step: '클릭: 로그인 버튼' })
    expect(browser.stopWork(tabId, 'claude-1')).toBe(false)
    expect(browser.stopWork(tabId, 'codex-1')).toBe(true)
    await stopped
    finishClick()
    await Promise.resolve()
    expect(tabs.get(tabId).contents.loadURL).not.toHaveBeenCalled()
    expect(browser.state(tabId)).toBeUndefined()
    expect(browser.state(sameAgent)).toBeUndefined()
    expect(browser.state(otherAgent)?.agentId).toBe('claude-1')
  })

  it('does not publish an agent tab when its initial permission is denied', async () => {
    const { browser, tool, announce, tabs } = fixture()
    const request = tool('codex-1', { method: 'browser-open', url: origins.outside })
    const [approval] = browser.access.permissions()
    browser.access.decide({ id: approval.id, decision: 'deny' })
    await expect(request).rejects.toThrow()
    expect(tabs.size).toBe(0)
    expect(announce).not.toHaveBeenCalled()
  })

  it('returns diagnostics without page console text or cross-origin entries', async () => {
    const { browser, createTab, tabs, tool } = fixture()
    const tabId = createTab()
    browser.assign(tabId, 'codex-1')
    const contents = tabs.get(tabId).contents
    contents.mainFrame = {}
    browser.consoleMessage(tabId, { level: 'warning', frame: contents.mainFrame,
      lineNumber: 4, sourceId: origins.local + '/main.js', message: 'an arbitrary private value' })
    browser.consoleMessage(tabId, { level: 'error', frame: contents.mainFrame,
      lineNumber: 5, sourceId: origins.outside + '/other.js', message: 'another site' })
    browser.requestFailed({ webContentsId: contents.id, url: origins.local + '/api?code=private', error: 'net::ERR_FAILED', resourceType: 'xhr' })
    expect(await tool('codex-1', { method: 'browser-console', tabId })).toEqual({ label: LABEL, entries: [
      { level: 'warning', lineNumber: 4 }, { level: 'request', message: 'net::ERR_FAILED (xhr)' }
    ] })
  })

  it('rejects unsupported URLs, arbitrary scripts, and ambiguous requests', () => {
    expect(browserAgentUrl('javascript:alert(1)')).toBeNull()
    expect(browserAgentUrl('https://user:pass@example.com')).toBeNull()
    expect(publicBrowserUrl('https://example.com/login?code=opaque#opaque')).toBe('https://example.com/login')
    expect(validRequest({ method: 'browser-do', tabId: 'tab-1', steps: [{ type: 'evaluate', script: '1+1' }] })).toBe(false)
    expect(validRequest({ method: 'browser-do', tabId: 'tab-1', steps: [{ type: 'navigate', back: true, url: origins.local }] })).toBe(false)
    expect(validRequest({ method: 'browser-snapshot', tabId: 'tab-1', ref: 'e1', selector: 'body' })).toBe(false)
    const snapshot = { method: 'browser-snapshot', tabId: 'tab-1' }
    expect(validRequest({ ...snapshot, scope: 'dialog' })).toBe(true)
    expect(validRequest({ ...snapshot, scope: 'dialog', ref: 'e1' })).toBe(false)
    expect(validRequest({ ...snapshot, scope: 'body' })).toBe(false)
    expect(validRequest({ ...snapshot, offset: 2000 })).toBe(false)
    expect(validRequest({ ...snapshot, ref: 'e1', offset: -1 })).toBe(false)
    expect(validRequest({ ...snapshot, ref: 'e1', offset: 2000 })).toBe(true)
    const batch = { method: 'browser-do', tabId: 'tab-1' }
    const login = { role: 'button', name: 'Sign in' }
    expect(validRequest({ ...batch, steps: [{ type: 'click', locator: login }, { type: 'expect', ...login }] })).toBe(true)
    expect(validRequest({ ...batch, steps: [{ type: 'click', locator: login, ref: 'e1' }] })).toBe(false)
    expect(validRequest({ ...batch, steps: [{ type: 'click', locator: { ...login, label: 'Unexpected' } }] })).toBe(false)
    expect(validRequest({ ...batch, steps: [{ type: 'wait', locator: { ...login, nth: 0 } }] })).toBe(false)
    expect(validRequest({ ...batch, steps: [{ type: 'expect', ...login, url: '/target' }] })).toBe(false)
    const survey = { method: 'browser-survey', tabId: 'tab-1' }
    expect(validRequest({ ...survey, links: { within: 'nav > .links', max: 30 } })).toBe(true)
    expect(validRequest({ ...survey, links: { within: 'footer', max: 30, offset: 30 } })).toBe(true)
    expect(validRequest({ ...survey, links: { within: 'footer', max: 30, offset: -1 } })).toBe(false)
    expect(validRequest({ ...survey, links: { within: '[value=secret]', max: 30 } })).toBe(false)
    expect(validRequest({ ...survey, urls: [origins.local], links: { within: 'nav', max: 30 } })).toBe(false)
    expect(validRequest({ ...survey, urls: Array(31).fill(origins.local) })).toBe(false)
  })

  it('stops a survey at a denied origin, preserving existing summaries and the authorized page', async () => {
    const { browser, tool, tabs, createTab } = fixture()
    const tabId = createTab()
    browser.assign(tabId, 'codex-1')
    const own = origins.local + '/own?secret=hidden#other'
    const tour = tool('codex-1', { method: 'browser-survey', tabId, urls: [own, origins.outside, origins.local + '/never'] })
    await vi.waitFor(() => expect(browser.access.permissions()).toHaveLength(1))
    expect(browser.access.decide({ id: browser.access.permissions()[0].id, decision: 'deny' })).toBe(true)
    const result = await tour
    expect(result).toMatchObject({ failedAt: 1, pages: [{ url: origins.local + '/own', status: 200 }] })
    expect(tabs.get(tabId).contents.loadURL.mock.calls).toEqual([[own]])
  })

  it('does not expose hidden URL parts through survey redirects or navigation diffs', async () => {
    const { browser, tool, tabs, createTab, makePage } = fixture()
    const tabId = createTab()
    browser.assign(tabId, 'codex-1')
    const address = origins.local + '/path'
    const contents = tabs.get(tabId).contents
    contents.current = address + '?hidden=one'
    contents.loadURL.mockImplementation(async () => { contents.current = address + '?hidden=two#fragment' })
    const page = makePage.mock.results[0].value
    page.snapshot.mockResolvedValue({ tree: LABEL, rows: [{ text: 'button "Visible"' }] })
    await tool('codex-1', { method: 'browser-snapshot', tabId })
    const result = await tool('codex-1', { method: 'browser-do', tabId, steps: [{ type: 'navigate', url: address }] })
    expect(result.diff).toBe(LABEL)
    const survey = await tool('codex-1', { method: 'browser-survey', tabId, urls: [address] })
    expect(survey.pages).toEqual([{ url: address, title: 'Fixture', status: 200, consoleErrors: 0 }])
  })

  it('groups survey values across successful pages and preserves anomalies and tied values', () => {
    const pages = [
      { headings: ['Shared', 'Specific', 'Shared'], httpErrors: 1 },
      { headings: ['Shared', 'Other'], httpErrors: 1 },
      { headings: ['Another'], httpErrors: 13 },
      { error: 'Unavailable' }
    ]
    expect(summarizeSurvey(pages)).toEqual({ common: { headings: ['Shared'], httpErrors: 1 }, pages: [
      { headings: ['Specific'] }, { headings: ['Other'] }, { headings: ['Another'], httpErrors: 13 }, { error: 'Unavailable' }
    ] })
    expect(summarizeSurvey(pages.slice(1, 3))).toEqual({ pages: pages.slice(1, 3) })
  })

  it('keeps a link continuation on the original collection after navigation', async () => {
    const { browser, tool, tabs, createTab, makePage } = fixture()
    const tabId = createTab()
    browser.assign(tabId, 'codex-1')
    const page = makePage.mock.results[0].value
    const links = Array.from({ length: 34 }, (_, i) => origins.local + '/page-' + i)
    page.survey.mockImplementation(async (check, within) => {
      check()
      return within ? { urls: links, source: origins.local } : { title: 'Fixture' }
    })
    const request = { method: 'browser-survey', tabId }
    const first = await tool('codex-1', { ...request, links: { within: 'footer', max: 1, offset: 29 } })
    expect(first).toMatchObject({ pages: [{ url: links[29] }], skipped: 4, nextOffset: 30 })
    const next = await tool('codex-1', { ...request, links: { within: 'footer', max: 4, offset: first.nextOffset } })
    expect(next).toMatchObject({ pages: links.slice(30).map(url => ({ url })), skipped: 0 })
    expect(page.survey.mock.calls.filter(([, within]) => within === 'footer')).toHaveLength(1)
    expect(tabs.get(tabId).contents.loadURL.mock.calls.flat()).toEqual(links.slice(29))
  })

  it('rechecks a collected link list source before visits after the origin permission is revoked', async () => {
    const { browser, tool, tabs, createTab, makePage } = fixture()
    const tabId = createTab(false, origins.outside)
    browser.assign(tabId, 'codex-1')
    const page = makePage.mock.results[0].value
    const urls = [origins.local + '/one', origins.local + '/two']
    page.survey.mockImplementation(async (check, within) => {
      check()
      if (within) return { urls, source: origins.outside }
      browser.access.forget(origins.outside)
      return { title: 'Fixture' }
    })
    const running = tool('codex-1', { method: 'browser-survey', tabId, links: { within: 'nav', max: 2 } })
    await vi.waitFor(() => expect(browser.access.permissions()).toHaveLength(1))
    expect(browser.access.decide({ id: browser.access.permissions()[0].id, decision: 'always' })).toBe(true)
    expect(await running).toMatchObject({ pages: [{ url: urls[0] }], failedAt: 1, error: expect.any(String) })
    expect(tabs.get(tabId).contents.loadURL.mock.calls).toEqual([[urls[0]]])
  })

  it('does not wait for same-origin requests after they redirect to a foreign origin', async () => {
    const { browser, tool, createTab, tabs } = fixture()
    const tabId = createTab()
    browser.assign(tabId, 'codex-1')
    const { contents } = tabs.get(tabId)
    const details = { id: 52, webContentsId: contents.id, resourceType: 'xhr',
      frame: contents.mainFrame, url: origins.local + '/data' }
    contents.loadURL.mockImplementationOnce(async dest => {
      contents.current = dest
      browser.requestStarted(details)
      browser.requestRedirected({ ...details, frame: null, redirectURL: origins.outside + '/redirected' })
      browser.requestStarted(details)
    })
    const result = await tool('codex-1', { method: 'browser-survey', tabId, urls: [origins.local + '/page'] })
    expect(result.pages).toEqual([{ url: origins.local + '/page', title: 'Fixture', status: 200, consoleErrors: 0 }])
  })

  it('returns a summary after navigation and compares changes from the newly arrived page', async () => {
    const { browser, tool, createTab, makePage } = fixture()
    const tabId = createTab()
    browser.assign(tabId, 'codex-1')
    const page = makePage.mock.results[0].value
    const row = text => ({ text })
    page.snapshot.mockResolvedValueOnce({ tree: LABEL, rows: [row('Heading of previous page')] })
      .mockResolvedValueOnce({ tree: LABEL, rows: [row('New heading'), row('Waiting')] })
      .mockResolvedValueOnce({ tree: LABEL, rows: [row('New heading'), row('Ready')] })
    await tool('codex-1', { method: 'browser-snapshot', tabId })
    const url = origins.local + '/destination'
    const result = await tool('codex-1', { method: 'browser-do', tabId, steps: [
      { type: 'navigate', url }, { type: 'press', key: 'Enter' }
    ] })
    expect(result).toMatchObject({ page: { url, title: 'Fixture' }, diff: `${LABEL}\n- Waiting\n+ Ready` })
  })

  it('mentions a blocked download in the action result and app, without reading a foreign filename', async () => {
    const { browser, tool, createTab, makePage, tabs, notify } = fixture()
    const tabId = createTab()
    browser.assign(tabId, 'codex-1')
    const { contents } = tabs.get(tabId)
    const item = { getURL: () => origins.local + '/asset', getFilename: () => 'folder\\sample.csv' }
    const unrelated = { getURL: () => origins.outside + '/asset', getFilename: vi.fn() }
    makePage.mock.results[0].value.perform.mockImplementationOnce(() => {
      browser.downloadBlocked(contents, {}, item)
      browser.downloadBlocked(contents, contents.mainFrame, item)
      browser.downloadBlocked(contents, contents.mainFrame, unrelated)
    })
    const result = await tool('codex-1', { method: 'browser-do', tabId, steps: [{ type: 'press', key: 'Enter' }] })
    expect(result.downloads).toEqual([{ status: 'blocked', filename: 'sample.csv' }, { status: 'blocked' }])
    expect(notify).toHaveBeenCalledWith('browser-agent-download-blocked', result.downloads[0])
    expect(unrelated.getFilename).not.toHaveBeenCalled()
  })

  it('waits for an action locator and includes a short tree only when expect fails', async () => {
    const { browser, createTab, makePage, tool } = fixture()
    const tabId = createTab()
    browser.assign(tabId, 'codex-1')
    const page = makePage.mock.results[0].value
    const target = { id: 42, role: 'button', name: 'Submit', contextId: 1 }
    page.locate.mockResolvedValueOnce(null).mockResolvedValueOnce(target).mockResolvedValue(null)
    const request = { method: 'browser-do', tabId, steps: [
      { type: 'click', locator: { role: 'button', name: 'Submit' } },
      { type: 'expect', role: 'heading', name: 'Received', timeoutMs: 1 },
      { type: 'press', key: 'Enter' }
    ] }
    expect(await tool('codex-1', request)).toMatchObject({ done: 1, failedAt: 1, tree: LABEL })
    expect(page.locate).toHaveBeenCalledTimes(3)
    expect(page.perform).toHaveBeenCalledExactlyOnceWith(expect.any(Function), request.steps[0], target)
    expect(page.snapshot).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { interactive: true, maxRows: 24 })
  })
})

describe('browser agent page groups', () => {
  it('opens a new group for another agent while a tab is busy', async () => {
    const { tool, makePage } = fixture()
    const first = await tool('codex-1', { method: 'browser-open', url: origins.local })
    const action = makePage.mock.results[0].value
    const { promise, resolve } = Promise.withResolvers()
    action.perform.mockReturnValue(promise)
    const doing = tool('codex-1', { method: 'browser-do', tabId: first.tabId, steps: [{ type: 'press', key: 'Enter' }] })
    try {
      await vi.waitFor(() => expect(action.perform).toHaveBeenCalled())
      const second = await tool('claude-1', { method: 'browser-open', url: origins.local + '/additional' })
      expect(first).toMatchObject({ primary: true, openedBy: 'browser_open' })
      expect(second).toMatchObject({ primary: true, openedBy: 'browser_open' })
      expect(second.groupId).not.toBe(first.groupId)
      expect((await tool('codex-1', { method: 'browser-tabs' })).tabs).toMatchObject([{ tabId: first.tabId, primary: true }])
      expect((await tool('claude-1', { method: 'browser-tabs' })).tabs).toMatchObject([{ tabId: second.tabId, primary: true }])
      await expect(tool('codex-1', { method: 'browser-snapshot', tabId: second.tabId })).rejects.toThrow()
      await expect(tool('claude-1', { method: 'browser-snapshot', tabId: first.tabId })).rejects.toThrow()
    } finally {
      resolve()
      await doing
    }
  })

  it('creates a popup in the opener group and checks consent before its first load', async () => {
    const { browser, tool, tabs, announce } = fixture()
    const parent = await tool('codex-1', { method: 'browser-open', url: origins.local })
    browser.openPopup(parent.tabId, origins.outside)
    const [permission] = browser.access.permissions()
    expect(permission).toMatchObject({ origin: origins.outside, agentId: 'codex-1' })
    const child = tabs.get(permission.tabId)
    expect(child.contents.loadURL).not.toHaveBeenCalled()
    browser.access.decide({ id: permission.id, decision: 'deny' })
    await vi.waitFor(() => expect(tabs.has(permission.tabId)).toBe(false))
    expect(announce).toHaveBeenCalledTimes(1)

    browser.openPopup(parent.tabId, origins.local + '/popup')
    await vi.waitFor(() => expect(announce).toHaveBeenCalledTimes(2))
    expect((await tool('codex-1', { method: 'browser-tabs' })).tabs[1]).toMatchObject({
      primary: false, groupId: parent.groupId, openedBy: 'popup', url: origins.local + '/popup'
    })
    const members = (await tool('codex-1', { method: 'browser-tabs' })).tabs.map(page => page.tabId)
    expect(browser.assignPages(members, 'claude-1')).toBe(true)
    expect((await tool('codex-1', { method: 'browser-tabs' })).tabs).toEqual([])
    expect((await tool('claude-1', { method: 'browser-tabs' })).tabs.map(page => page.tabId)).toEqual(members)
  })
})

describe('browser handoff to the user', () => {
  const request = tabId => ({ method: 'browser-ask-user', tabId, task: 'Update task',
    blockedAt: 'Sign\u0000in\u202e', request: 'Use the login form\nthen resume' })

  it('returns immediately, pauses the whole group, and resumes a sleeping recipient through the inbox', async () => {
    const { browser, tool, announce, deliverHelp, sleep } = fixture()
    const { tabId } = await tool('codex-1', { method: 'browser-open', url: origins.local })
    browser.openPopup(tabId, origins.local + '/popup')
    await vi.waitFor(() => expect(announce).toHaveBeenCalledTimes(2))
    const [, child] = (await tool('codex-1', { method: 'browser-tabs' })).tabs
    await expect(tool('claude-1', request(child.tabId))).rejects.toThrow('맡겨진')
    await expect(tool('codex-1', request(child.tabId))).resolves.toMatchObject({ waiting: true })
    const help = browser.state(child.tabId).help
    expect(help).toMatchObject({ task: 'Update task', blockedAt: 'Sign in', request: 'Use the login form then resume', origin: origins.local })
    expect(browser.state(tabId)).toMatchObject({ help: null, paused: true })
    for (const pageId of [tabId, child.tabId]) {
      await expect(tool('codex-1', { method: 'browser-snapshot', tabId: pageId })).rejects.toThrow('사용자 도움')
      expect(browser.blocksUserInput(pageId)).toBe(false)
    }
    expect(browser.resumePages([tabId, child.tabId])).toBe(false)
    expect(browser.respondHelp({ tabId, helpId: help.id, decision: 'resume' })).toBe(false)
    expect(deliverHelp).not.toHaveBeenCalled()
    sleep(true)
    expect(browser.state(child.tabId).help.id).toBe(help.id)
    expect(browser.respondHelp({ tabId: child.tabId, helpId: help.id, decision: 'resume' })).toBe(true)
    expect(deliverHelp).toHaveBeenCalledWith(expect.objectContaining({ to: 'codex-1', text: expect.stringContaining('Sign in') }))
    browser.update()
    expect(browser.state(child.tabId)).toMatchObject({ help: null, paused: false })
    sleep(false)
    await expect(tool('codex-1', { method: 'browser-snapshot', tabId: child.tabId })).resolves.toHaveProperty('tree')
  })

  it('keeps the request on delivery failure and releases the group only after sending cancellation', async () => {
    const { browser, createTab, deliverHelp, tool, lock } = fixture()
    const tabId = createTab()
    browser.assign(tabId, 'codex-1')
    await tool('codex-1', request(tabId))
    const response = { tabId, helpId: browser.state(tabId).help.id, decision: 'cancel' }
    deliverHelp.mockImplementationOnce(() => { throw new Error('inbox full') })
    expect(() => browser.respondHelp(response)).toThrow('inbox full')
    expect(browser.state(tabId).help.id).toBe(response.helpId)
    expect(browser.respondHelp(response)).toBe(true)
    expect(deliverHelp).toHaveBeenLastCalledWith(expect.objectContaining({ text: expect.stringContaining('사용자가 작업을 취소했습니다') }))
    expect(browser.state(tabId)).toBeUndefined()
    expect(browser.respondHelp(response)).toBe(false)
    browser.assign(tabId, 'codex-1')
    await tool('codex-1', request(tabId))
    lock()
    expect(browser.respondHelp({ ...response, helpId: browser.state(tabId).help.id })).toBe(false)
  })
})

describe('compact browser tree', () => {
  const value = value => ({ value })
  const node = (id, role, name, extra = {}) => ({ nodeId: String(id), backendDOMNodeId: id, role: value(role), name: value(name), ...extra })
  const labeled = (text, sourceId = 99) => ({ value: text, sources: [{ type: 'relatedElement', value: {
    value: text, relatedNodes: [{ backendDOMNodeId: sourceId }]
  } }] })

  it('masks protected values, omits iframe contents and shortens accessible names', () => {
    const nodes = [
      node(1, 'RootWebArea', 'Example', { childIds: ['2', '3', '4', '5'] }),
      node(2, 'textbox', 'Password', { name: labeled('Password'), parentId: '1', value: value('secret'), properties: [{ name: 'protected', value: value(true) }] }),
      node(3, 'StaticText', 'Login', { parentId: '1' }),
      node(4, 'Iframe', 'Other site', { parentId: '1', childIds: ['6'] }),
      node(5, 'button', 'x'.repeat(500), { parentId: '1' }),
      node(6, 'button', 'Unapproved frame', { parentId: '4' })
    ]
    const rows = agentTree(nodes, { interactive: true }, id => `e${id}`)
    expect(rows).toMatchObject([{ text: 'textbox "Password" ••••', ref: 'e2' }, { text: 'Iframe "Other site"', ref: null }, { ref: 'e5' }])
    expect(rows[2].text.length).toBeLessThan(250)
    expect(JSON.stringify(rows)).not.toMatch(/secret|Unapproved frame|Login/)
  })

  it('uses a local text diff and ignores changes to ref numbers', () => {
    const before = [{ text: 'button "Login"', ref: 'e1' }, { text: 'StaticText "Waiting"' }]
    const after = [{ text: 'button "Login"', ref: 'e11' }, { text: 'StaticText "Done"' }]
    expect(treeDiff(before, after).split('\n')).toEqual([LABEL, '- StaticText "Waiting"', '+ StaticText "Done"'])
  })

  it('resolves normalized labels and text but never names below protected or foreign AX nodes', () => {
    const nodes = [node(1, 'RootWebArea', '', { childIds: ['2', '3', '4', '5'] }),
      node(2, 'textbox', 'Project   title', { parentId: '1' }),
      node(3, 'group', '', { parentId: '1', childIds: ['6'] }),
      node(4, 'button', 'Save now', { parentId: '1', name: { value: 'Save now', sources: [{ type: 'contents', value: value('Save now') }] } }),
      node(5, 'button', 'Save abroad', { parentId: '1', frameId: 'other' }),
      node(6, 'button', 'Save privately', { parentId: '3' })]
    const fields = new Map([[3, { masked: true }]])
    expect(locateNodes(nodes, fields, 'main', { label: 'Project title' }, 'fill')).toMatchObject([{ id: 2 }])
    expect(locateNodes(nodes, fields, 'main', { role: 'button', name: 'Save', exact: false }, 'click')).toMatchObject([{ id: 4 }])
    expect(locateNodes(nodes, fields, 'main', { text: 'Save now' }, 'click')).toMatchObject([{ id: 4 }])
    expect(locateNodes(nodes, fields, 'main', { label: 'Save now' }, 'click')).toEqual([])
  })

  it('shows a continuation before a surrogate pair and omits protected text entirely', () => {
    const start = 'x'.repeat(1999)
    const makeRef = vi.fn(() => 'e1')
    const nodes = [node(1, 'RootWebArea', '', { childIds: ['2', '3'] }),
      node(2, 'StaticText', start + '🙂\nend'), node(3, 'StaticText', 'private'.repeat(600))]
    const rows = agentTree(nodes, { fields: new Map([[3, { concealed: true }]]) }, makeRef)
    expect(rows[1]).toEqual({ text: `  StaticText "${start}" …(6자 더) (offset=1999)`, ref: 'e1' })
    expect(makeRef).toHaveBeenCalledExactlyOnceWith(2, { nodeId: '2' })
    expect(rows).toHaveLength(2)
  })

  it('prefers an exact option value, then a visible label and then a whitespace-normalized name', () => {
    const a = { value: 'raw-a', label: 'Oldest first', text: 'First', visible: true }
    const b = { value: 'Oldest first', label: 'Latest', text: '  Recently   updated  ', visible: true }
    const c = { value: 'raw-c', label: 'Hidden', text: 'Invisible', visible: false }
    expect(optionByName([a, b, c], 'Oldest first')).toBe(b)
    expect(optionByName([a, b, c], 'Latest')).toBe(b)
    expect(optionByName([a, b, c], ' Recently updated ')).toBe(b)
    expect(optionByName([a, b, c], 'Hidden')).toBeUndefined()
  })

  it('reads regular input values and masks password, card and verification fields from the same document', () => {
    const nodes = [node(1, 'RootWebArea', '', { childIds: ['2', '3', '4', '5', '6'] }),
      node(2, 'textbox', 'Title'), node(3, 'textbox', 'Password', { name: labeled('Password'), value: value('fake raw secret') }),
      node(4, 'textbox', 'OTP', { name: labeled('OTP') }), node(5, 'textbox', 'Note'), node(6, 'combobox', 'Status', { value: value('Open') })]
    const strings = ['main', 'INPUT', 'TEXTAREA', 'SELECT', 'type', 'text', 'password', 'autocomplete',
      'section-pay cc-number', 'one-time-code', '  Existing title  ', 'fake raw secret', '000000', 'line\nbreak']
    const doc = { frameId: 0, nodes: { backendNodeId: [2, 3, 4, 5, 6, 7], nodeName: [1, 1, 1, 2, 3, 1],
      attributes: [[4, 5], [4, 6], [7, 9], [], [], [7, 8]],
      inputValue: { index: [0, 1, 2], value: [10, 11, 12] }, textValue: { index: [3], value: [13] } } }
    const fields = fieldValues({ documents: [doc], strings }, 'main', new Map(nodes.map(item => [item.backendDOMNodeId, item])))
    const text = agentTree(nodes, { interactive: true, fields }, id => `e${id}`).map(row => row.text)
    expect(text).toEqual(['textbox "Title" value="  Existing title  "', 'textbox "Password" ••••', 'textbox "OTP" ••••',
      'textbox "Note" value="line\\nbreak"', 'combobox "Status" value="Open"'])
    expect(fields.get(7)).toMatchObject({ masked: true })
    const known = new Set()
    const candidates = new Map(nodes.map(item => [item.backendDOMNodeId, item]))
    fieldValues({ documents: [doc], strings }, 'main', candidates, known)
    doc.nodes.attributes[1] = [4, 5]
    expect(fieldValues({ documents: [doc], strings }, 'main', candidates, known).get(3)).toMatchObject({ masked: true })
  })

  it('conceals accessible names derived from protected field contents', () => {
    const nodes = [node(1, 'RootWebArea', '', { childIds: ['2', '3', '4', '5'] }),
      node(2, 'textbox', 'Private text', { name: labeled('Private text', 20) }),
      node(3, 'button', 'Private text', { name: labeled('Private text', 20) }),
      node(4, 'textbox', 'Password', { name: labeled('Password') }),
      node(5, 'combobox', 'Private text')]
    const fields = new Map([[2, { masked: true }], [4, { masked: true }],
      [5, { value: 'Private text', containsProtectedText: true }], [20, { concealed: true }]])
    expect(agentTree(nodes, { interactive: true, fields }, id => `e${id}`).map(row => row.text))
      .toEqual(['textbox ••••', 'button', 'textbox "Password" ••••', 'combobox'])
  })

  it('keeps the input’s own native label while concealing names that use a label with an embedded protected input', () => {
    const ownLabel = labeled('Verification code', 3)
    ownLabel.sources[0].nativeSource = 'labelwrapped'
    const nodes = [node(1, 'RootWebArea', '', { childIds: ['2', '4'] }),
      node(2, 'textbox', 'Verification code', { name: ownLabel }),
      node(4, 'button', 'Verification code 123456', { name: labeled('Verification code 123456', 3) })]
    const fields = new Map([[2, { masked: true, nativeInput: true }],
      [3, { containsProtectedText: true, label: true, onlyProtectedId: 2 }]])
    expect(agentTree(nodes, { interactive: true, fields }, id => `e${id}`).map(row => row.text))
      .toEqual(['textbox "Verification code" ••••', 'button'])
  })

  it('masks only sensitive controls and embedded documents in capture geometry', () => {
    class Input {
      constructor(type, autocomplete, left) { Object.assign(this, { type, autocomplete, left }) }
      matches() { return false }
      getAttribute(name) { return name === 'autocomplete' ? this.autocomplete : null }
      getBoundingClientRect() { return { left: this.left, top: 10, right: this.left + 10, bottom: 20 } }
    }
    const iframe = Object.assign(new Input('', null, 80), { matches: () => true })
    const controls = [new Input('text', null, 10), new Input('password', null, 20), new Input('text', 'cc-number', 40),
      new Input('text', 'one-time-code', 60), iframe]
    vi.stubGlobal('HTMLInputElement', Input)
    vi.stubGlobal('document', { querySelectorAll: () => controls })
    vi.stubGlobal('visualViewport', null)
    vi.stubGlobal('innerWidth', 200)
    vi.stubGlobal('innerHeight', 100)
    vi.stubGlobal('scrollX', 0)
    vi.stubGlobal('scrollY', 0)
    try {
      expect(imageLayout([]).masks).toEqual([[20, 10, 30, 20], [40, 10, 50, 20], [60, 10, 70, 20], [80, 10, 90, 20]])
      const known = controls[1]
      known.type = 'text'
      const classified = (type, autocomplete) => type === 'password' || Boolean(autocomplete)
      expect(imageLayout([], classified, [known]).masks).toContainEqual([20, 10, 30, 20])
    } finally { vi.unstubAllGlobals() }
  })

  it('marks row and character truncation and summarizes large removals', () => {
    const buttons = Array.from({ length: 132 }, (_, i) => node(i + 2, 'button', `Item ${i + 1}`))
    const root = node(1, 'RootWebArea', '', { childIds: buttons.map(item => item.nodeId) })
    const rows = agentTree([root, ...buttons], { interactive: true }, id => `e${id}`)
    expect(rows.at(-1)).toMatchObject({ text: expect.stringContaining('12줄 더 있음'), ref: null })
    const wide = buttons.map(item => ({ ...item, name: value('x'.repeat(220)) }))
    expect(agentTree([root, ...wide], { interactive: true }, id => `e${id}`).at(-1).text).toContain('잘림')
    const diff = treeDiff([], rows)
    expect(diff.match(/^\+ /gm)).toHaveLength(60)
    expect(diff).toContain('약 60줄 더 있음')
    expect(treeDiff(rows, [])).toBe(`${LABEL}\n- (이전 화면 120줄 사라짐)`)
  })

  it('checks waits against the same public URL displayed in snapshots and tab listings', async () => {
    const page = createAgentBrowserPage({ getURL: () => 'https://example.com/login?code=opaque#hidden' })
    expect(await page.matches(accepts, { url: '/login' })).toBe(true)
    expect(await page.matches(accepts, { url: 'opaque' })).toBe(false)
    expect(await page.matches(accepts, { url: 'hidden' })).toBe(false)
  })
})
