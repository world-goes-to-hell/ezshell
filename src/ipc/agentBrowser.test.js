import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAgentBrowser, validRequest } from './agentBrowser.js'
import { browserAgentUrl, publicBrowserUrl, createBrowserAgentAccess } from './agentBrowserAccess.js'
import { agentTree, createAgentBrowserPage, LABEL, treeDiff } from './agentBrowserPage.js'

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
  let next = 1
  const notify = vi.fn()
  const announce = vi.fn()
  const getAgent = id => ['claude-1', 'codex-1'].includes(id) ? { id, role: '개발' } : null
  const makePage = vi.fn(() => ({
    settle: vi.fn(), perform: vi.fn(), clear: vi.fn(), detach: vi.fn(),
    snapshot: vi.fn(async check => { check(); return { tree: LABEL, rows: [] } })
  }))
  const createTab = (workspace = false, current = origins.local) => {
    const id = `tab-${next++}`
    const contents = Object.assign(new EventEmitter(), {
      id: next, current, isDestroyed: () => false, isDevToolsOpened: () => false,
      isLoadingMainFrame: () => false, getURL() { return this.current },
      getTitle: () => 'Page', loadURL: vi.fn(async dest => { contents.current = dest })
    })
    tabs.set(id, { contents, workspace, publish: vi.fn() })
    return id
  }
  const browser = createAgentBrowser({
    directory: directory(), isLocked: () => locked, getAgent, getTab: id => tabs.get(id),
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
  return { browser, createTab, tabs, makePage, announce, notify, lock: () => { locked = true },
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

describe('compact browser tree', () => {
  const value = value => ({ value })
  const node = (id, role, name, extra = {}) => ({ nodeId: String(id), backendDOMNodeId: id, role: value(role), name: value(name), ...extra })

  it('omits values and iframe contents and shortens accessible names', () => {
    const nodes = [
      node(1, 'RootWebArea', 'Example', { childIds: ['2', '3', '4', '5'] }),
      node(2, 'textbox', 'Password', { parentId: '1', value: value('secret'), properties: [{ name: 'protected', value: value(true) }] }),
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

  it('checks waits against the same public URL displayed in snapshots and tab listings', async () => {
    const page = createAgentBrowserPage({ getURL: () => 'https://example.com/login?code=opaque#hidden' })
    expect(await page.matches(accepts, { url: '/login' })).toBe(true)
    expect(await page.matches(accepts, { url: 'opaque' })).toBe(false)
    expect(await page.matches(accepts, { url: 'hidden' })).toBe(false)
  })
})
