import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRunPresets, registerRunPresetIpc, resolveProject, withSubject } from './runPresets.js'
import { HOT_ARGS, MAVEN_ARGS } from './hotReload.js'
import { commandHash, createRunPresetStore, presetApproval, projectKey, realDirectory, validatePreset } from './runPresetStore.js'
import { pathKey } from '../renderer/lib/localWorkspaceTree'
import { withSubject as rendererSubject } from '../renderer/lib/runPresets'
import { zipOf } from '../../e2e/support/jdkFixture.js'

let base
beforeEach(async () => { base = await mkdtemp(path.join(tmpdir(), 'ezshell-run-')) })
afterEach(async () => {
  vi.useRealTimers()
  await rm(base, { recursive: true, force: true })
})

async function fixture(options = {}) {
  const root = await realDirectory(base)
  const file = path.join(root, 'run-presets.json')
  const outside = path.join(root, 'second-project')
  const folder = path.join(root, 'project')
  const subfolder = path.join(folder, 'sub')
  const checkout = path.join(root, 'other-checkout')
  const checkoutSubfolder = path.join(checkout, 'sub')
  await Promise.all([mkdir(subfolder, { recursive: true }), mkdir(checkoutSubfolder, { recursive: true }), mkdir(outside)])
  const location = (cwd, worktree = cwd, root = worktree) => ({ root, key: projectKey(root), worktree, worktreeKey: pathKey(worktree), cwd })
  const project = location(folder)
  const shellTasks = new Map()
  const operations = []
  const sendAsUser = vi.fn()
  const sendState = vi.fn()
  const notifyCrash = vi.fn()
  const state = { locked: false, now: 100, cwd: subfolder, bound: true, agentId: 'agent-1' }
  const handlers = new Map()
  const frame = {}
  const event = { senderFrame: frame, sender: { mainFrame: frame } }
  const allowed = () => !state.locked
  const emit = (id, event) => shellTasks.get(id).onEvent({ shellId: id, ...event })
  const shells = {
    currentDirectory: async () => state.displayCwd ?? state.cwd,
    runAuthorityDirectory: async () => state.cwd,
    chatAgentId: () => state.bound ? state.agentId : null,
    async openDevelopmentTask(task) {
      if (state.beforeOpen) await state.beforeOpen()
      const id = `local:${shellTasks.size + 1}`
      shellTasks.set(id, task)
      operations.push(['start', task.name, id])
      emit(id, { type: 'start', phase: task.preparation ? 'prepare' : 'server' })
      return { id }
    },
    async changeDevelopmentTask(id, _taskId, action, _allowed, prepare) {
      operations.push([action, shellTasks.get(id).name, id])
      emit(id, { type: 'exit', action, exitCode: 1 })
      if (action === 'restart') {
        const task = await prepare()
        shellTasks.set(id, task)
        emit(id, { type: 'start', phase: task.preparation ? 'prepare' : 'server' })
      }
    }
  }
  const makeController = (options = {}) => createRunPresets({ file, getShells: () => shells, getAgent: id => id === state.agentId ? { id, active: true, shellId: 'agent-shell' } : null,
    isLocked: () => state.locked, sendState, sendAsUser, notifyCrash, now: () => state.now, jarHome: root, javaHomeOf: id => id === 'jdk-21' ? outside : null,
    projectOf: async cwd => cwd === checkout || cwd === checkoutSubfolder ? { ...location(cwd, checkout, folder), gitWorktree: true } : location(cwd), ...options })
  const controller = makeController(options)
  const ipc = registerRunPresetIpc({ ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) }, controller,
    fromMainWindow: e => e.sender === event.sender, isLocked: () => state.locked, chooseSetupJdk: async () => state.setupJdkFolder })
  const invoke = (channel, ...args) => handlers.get(channel)(event, folder, ...args)
  const invokeCheckout = (channel, ...args) => handlers.get(channel)(event, checkout, ...args)
  const save = async (name, input = {}) => (await invoke('run-presets-save', { name, relative: '.', kind: 'custom', command: 'npm run dev', ...input })).preset
  const agent = (method, name, fields = {}) => controller.agentTool('agent-1', { method: `run-${method}`, name, ...fields }, allowed)
  const list = () => controller.list(project)
  const start = async (id, command = 'npm run dev') => {
    expect(await invoke('run-preset-start', id, { dependencies: 'only' })).toEqual({ needsConfirm: { command: expect.stringContaining(command) } })
    expect(await invoke('run-preset-start', id, { confirmCustom: true, dependencies: 'only' })).toEqual({ ok: true })
  }
  return { file, outside, folder, subfolder, checkout, checkoutSubfolder, project, controller, makeController, allowed, event, handlers, ipc,
    state, list, operations, emit, save, start, invoke, invokeCheckout, agent, sendAsUser, sendState, notifyCrash, shellTasks }
}

async function mavenFixtureJdk(root, name, version) {
  const folder = path.join(root, name)
  const suffix = process.platform === 'win32' ? '.exe' : ''
  await mkdir(path.join(folder, 'bin'), { recursive: true })
  for (const binary of ['java', 'javac']) await writeFile(path.join(folder, 'bin', `${binary}${suffix}`), 'fixture')
  await writeFile(path.join(folder, 'release'), `JAVA_VERSION="${version}"\nOS_ARCH="amd64"\n`)
  return folder
}

describe('saved project runs', () => {
  it('offers the ways found one folder down only when the chosen folder has none', async () => {
    const f = await fixture()
    await writeFile(path.join(f.subfolder, 'package.json'), JSON.stringify({ scripts: { dev: 'node dev.js' } }))
    const below = await f.invoke('run-presets-candidates', '.')
    expect(below.candidates).toEqual([])
    expect(below.nested).toEqual([expect.objectContaining({ relative: 'sub', taskId: '.:node', name: 'Node' })])
    // The offered pair saves as it is
    expect((await f.save('web', { kind: 'task', relative: 'sub', taskId: '.:node' })).relative).toBe('sub')

    await writeFile(path.join(f.folder, 'package.json'), JSON.stringify({ scripts: { dev: 'node dev.js' } }))
    const here = await f.invoke('run-presets-candidates', '.')
    expect(here.candidates).toHaveLength(1)
    expect(here).not.toHaveProperty('nested')
  })

  it('shows a known repository migration before a Maven run and saves only the official mirror the user selected', async () => {
    const f = await fixture()
    const pomFile = path.join(f.subfolder, 'pom.xml')
    const originalUrl = 'https://maven.egovframe.kr/maven/'
    const officialUrl = 'https://maven.egovframe.go.kr/maven/'
    const oldPom = `<project><repositories><repository><id>egovframe</id><url>${originalUrl}</url></repository></repositories></project>`
    await writeFile(pomFile, oldPom)
    expect(await f.invoke('run-presets-candidates', 'sub')).toMatchObject({
      mavenRepository: { repositoryId: 'egovframe', previousUrl: originalUrl, url: officialUrl }
    })
    expect(await f.invokeCheckout('run-presets-candidates', 'sub')).not.toHaveProperty('mavenRepository')

    const input = { name: 'Portal', kind: 'tomcat', relative: 'sub', tomcat: 'tomcat-7.0.109', webapp: 'sub/target/portal',
      prepare: { tool: 'maven', goals: 'package' }, mavenMirrors: [{ repositoryId: 'egovframe', url: 'https://untrusted.test/' }] }
    const plain = await f.invoke('run-presets-save', input)
    expect(plain).toMatchObject({ preset: { kind: 'tomcat' } })
    expect(plain.preset).not.toHaveProperty('mavenMirrors')
    const saved = await f.invoke('run-presets-save', { ...input, id: plain.preset.id }, originalUrl)
    expect(saved).toMatchObject({ preset: { mavenMirrors: [{ repositoryId: 'egovframe', url: officialUrl }] } })
    expect((await f.invoke('run-preset-start', saved.preset.id)).needsConfirm.command).toContain(officialUrl)
    expect(await readFile(pomFile, 'utf8')).toBe(oldPom)
    expect(f.operations).toEqual([])

    await writeFile(pomFile, oldPom.replace(originalUrl, officialUrl))
    expect(await f.invoke('run-presets-candidates', 'sub')).not.toHaveProperty('mavenRepository')
    expect(await f.invoke('run-presets-save', { ...input, id: plain.preset.id }, originalUrl)).toMatchObject({
      ok: false, error: expect.stringContaining('저장소 설정이 바뀌었습니다')
    })
  })

  it('lets an authorized agent prepare a WAR and only applies the reviewed revision from the main window', async () => {
    const runner = await mavenFixtureJdk(base, 'maven-jdk-17', '17.0.14')
    const java7 = await mavenFixtureJdk(base, 'user-selected-jdk-7', '1.7.0_352')
    const tomcat = path.join(base, 'tomcat')
    const file = process.platform === 'win32' ? 'catalina.bat' : 'catalina.sh'
    await mkdir(path.join(tomcat, 'bin'), { recursive: true })
    await mkdir(path.join(tomcat, 'conf'))
    await writeFile(path.join(tomcat, 'bin', file), 'fixture')
    const f = await fixture({
      listJdks: () => [{ id: 'jdk-17', feature: 17, managed: true }],
      javaHomeOf: () => runner,
      toolHomeOf: () => tomcat, toolVersionOf: () => '7.0.109',
      listTools: () => [{ tool: 'tomcat', id: 'tomcat-7.0.109', series: '7', version: '7.0.109' }]
    })
    const pom = `<project><artifactId>fixture</artifactId><packaging>war</packaging><version>1</version>
      <repositories><repository><id>egovframe</id><url>http://maven.egovframe.kr:8080/maven/</url></repository></repositories>
      <build><pluginManagement><plugins><plugin><artifactId>maven-compiler-plugin</artifactId>
      <configuration><source>1.7</source><target>1.7</target></configuration></plugin></plugins></pluginManagement></build></project>`
    const pomFile = path.join(f.folder, 'pom.xml')
    await writeFile(pomFile, pom)
    await writeFile(path.join(f.folder, process.platform === 'win32' ? 'mvnw.cmd' : 'mvnw'), 'fixture')
    f.state.cwd = f.folder
    f.state.locked = true
    await expect(f.agent('prepare-tomcat')).rejects.toThrow('잠금')
    f.state.locked = false
    const submitted = await f.agent('prepare-tomcat', undefined, { command: 'unexpected command', url: 'https://other.test' })
    expect(submitted).toMatchObject({ status: 'pending', name: 'Tomcat', java: 7, missing: ['jdk'] })
    expect(submitted).not.toHaveProperty('jdkPath')
    expect(f.list().presets).toEqual([])
    const { id, revision } = f.list().setup
    expect(f.sendState).toHaveBeenCalledWith(expect.objectContaining({ setupChanged: true, folder: f.folder }))
    expect(await f.invokeCheckout('run-setup-apply', id, revision)).toMatchObject({ ok: false })
    expect(await f.handlers.get('run-setup-apply')({ ...f.event, senderFrame: {} }, f.folder, id, revision)).toMatchObject({ ok: false })
    expect(await f.invoke('run-setup-apply', id, revision)).toMatchObject({ ok: false, error: expect.stringContaining('개발 도구') })
    f.state.setupJdkFolder = runner
    expect(await f.invoke('run-setup-choose-jdk', id)).toMatchObject({ ok: false, error: expect.stringContaining('JDK 7') })
    f.state.setupJdkFolder = java7
    expect(await f.invoke('run-setup-choose-jdk', id)).toEqual({ ok: true })
    const chosen = f.list().setup
    expect(chosen).toMatchObject({ missing: [], jdkPath: java7, mavenJava: 17, webapp: 'target/fixture-1',
      mirrors: [{ repositoryId: 'egovframe', url: 'https://maven.egovframe.go.kr/maven/' }] })
    await writeFile(pomFile, pom.replace('<version>1</version>', '<version>2</version>'))
    expect(await f.invoke('run-setup-apply', id, chosen.revision)).toMatchObject({ ok: false, error: expect.stringContaining('갱신') })
    const updated = f.list().setup
    expect(updated.webapp).toBe('target/fixture-2')
    expect(f.list().presets).toEqual([])
    const saved = await f.invoke('run-setup-apply', id, updated.revision)
    expect(saved).toMatchObject({ ok: true, preset: { kind: 'tomcat', jdk: 'system', env: { JAVA_HOME: java7, JRE_HOME: java7 },
      webapp: 'target/fixture-2', prepare: { tool: 'maven', goals: 'package' }, mavenRunner: 'jdk-17', mavenSplit: true,
      mavenMirrors: chosen.mirrors } })
    expect((await f.invoke('run-preset-start', saved.preset.id)).ok).toBe(true)
    expect(f.operations).toHaveLength(1)
    expect((await f.agent('prepare-tomcat')).status).toBe('existing')
    expect(f.list().setup).toBeUndefined()
  })

  it('publishes health loss and recovery while a run stays active, and clears health when the run exits', async () => {
    vi.useFakeTimers()
    const url = 'http://127.0.0.1:8181/health'
    const address = 'http://localhost:8182'
    let healthy = false
    const probeHealth = vi.fn(async target => target.kind === 'url' && healthy)
    const f = await fixture({ probeHealth })
    const api = await f.save('api', { agentControl: false })
    const web = await f.save('web')
    const script = await f.save('script')
    await f.invoke('run-start-order-save', { ...f.list().startOrder, stages: [
      { ids: [api.id], gate: { kind: 'url', value: url } },
      { ids: [web.id], gate: { kind: 'ready' } },
      { ids: [script.id], gate: { kind: 'log', value: 'ready' } }
    ] })
    for (const preset of [api, web, script]) await f.start(preset.id)
    const data = (preset, text) => f.emit(f.list().states[preset.id].shellId, { type: 'data', data: text })
    data(api, 'Server ready in 11 ms\n')
    data(web, `Local: ${address}/\n`)
    data(script, 'Script ready in 11 ms\n')
    const tick = async () => { f.state.now += 30_000; await vi.advanceTimersByTimeAsync(30_000) }

    await tick()
    expect(probeHealth.mock.calls.map(([target]) => target)).toEqual([{ kind: 'url', value: url }, { kind: 'port', value: address }])
    expect(f.list().states[api.id].unresponsive).toBeUndefined()
    await tick()
    const since = f.state.now
    expect(f.sendState).toHaveBeenCalledWith(expect.objectContaining({ id: api.id,
      state: expect.objectContaining({ status: 'running', unresponsive: { since } }) }))
    expect((await f.agent('list')).presets).toEqual([
      expect.objectContaining({ name: 'api', status: 'running', agentControl: false, unresponsive: { since } }),
      expect.objectContaining({ name: 'web', status: 'running', unresponsive: { since } }),
      expect.not.objectContaining({ unresponsive: expect.anything() })
    ])

    healthy = true
    await tick()
    expect(f.sendState).toHaveBeenCalledWith(expect.objectContaining({ id: api.id,
      state: expect.objectContaining({ status: 'running', unresponsive: undefined }) }))
    expect(f.list().states[api.id].unresponsive).toBeUndefined()
    expect(f.list().states[web.id].unresponsive).toEqual({ since })
    f.emit(f.list().states[web.id].shellId, { type: 'exit', exitCode: 1 })
    expect(f.list().states[web.id]).toMatchObject({ status: 'crashed', unresponsive: undefined })
    await f.invoke('run-preset-stop', api.id)
    await tick()
    expect(probeHealth).toHaveBeenCalledTimes(6)
  })

  it('persists a staged order and inherits it in another worktree', async () => {
    const f = await fixture()
    const a = await f.save('a')
    const b = await f.save('b')
    const manual = await f.save('manual')
    const order = { ...f.list().startOrder, stages: [{ ids: [b.id, a.id], gate: { kind: 'none' } }] }
    expect(await f.invoke('run-start-order-save', order, [a.id, b.id])).toMatchObject({ ok: false })
    expect(await f.invoke('run-start-order-save', order, [a.id, b.id, manual.id])).toEqual({ ok: true })
    expect(f.makeController().list(f.project).startOrder).toEqual(order)
    expect((await f.invokeCheckout('run-presets-list')).startOrder).toEqual(order)
    expect(f.list().presets.find(preset => preset.id === manual.id).inAll).toBe(false)
    const next = await f.save('new')
    expect(f.list().startOrder.stages).toEqual([...order.stages, { ids: [next.id], gate: { kind: 'none' } }])
    await f.invoke('run-presets-delete', b.id)
    expect(f.makeController().list(f.project).startOrder.stages[0].ids).toEqual([a.id])
  })

  it('pauses on a missing log, can skip it, and stops in reverse stage order', async () => {
    const f = await fixture()
    const db = await f.save('db')
    const api = await f.save('api')
    const web = await f.save('web')
    await f.invoke('run-start-order-save', {
      ...f.list().startOrder, timeoutSeconds: 1,
      stages: [{ ids: [db.id, api.id], gate: { kind: 'log', value: 'healthy' } }, { ids: [web.id], gate: { kind: 'none' } }]
    })
    const start = f.controller.startAll(f.project, f.allowed, () => true)
    await vi.waitFor(() => expect(f.list().batch).toMatchObject({ status: 'waiting', ids: [db.id, api.id] }))
    const dbShell = f.operations.find(([, name]) => name === 'db')[2]
    f.emit(dbShell, { type: 'data', data: 'service healthy\n' })
    f.state.now += 1001
    expect(await start).toMatchObject({ paused: true, step: 1, reason: 'timeout' })
    expect(f.list().batch).toMatchObject({ status: 'paused', ids: [api.id] })
    expect(await f.invoke('run-start-order-resume', 'skip')).toEqual({ ok: true })
    expect(f.operations.at(-1).slice(0, 2)).toEqual(['start', 'web'])
    await f.controller.stopAll(f.project, f.allowed)
    const stops = f.operations.filter(([action]) => action === 'stop').map(([, name]) => name)
    expect(stops[0]).toBe('web')
    expect(stops.slice(1).sort()).toEqual(['api', 'db'])
  })

  it.each([{ exitCode: 0 }, { exitCode: 130, action: 'stop' }])(
    'accepts a successful or intentional exit ($exitCode) while waiting for readiness', async event => {
      const f = await fixture()
      await f.save('prepare')
      await f.save('web', { waitReady: true })
      const run = f.controller.startAll(f.project, f.allowed, () => true)
      await vi.waitFor(() => expect(f.list().batch?.status).toBe('waiting'))
      f.emit('local:1', { ...event, type: 'exit' })
      expect(await run).toEqual({ ok: true })
      expect(f.operations.map(([, name]) => name)).toEqual(['prepare', 'web'])
    }
  )

  it('includes selected presets outside the saved order and stops them in reverse when selected', async () => {
    const f = await fixture()
    const a = await f.save('a')
    const manual1 = await f.save('manual1', { inAll: false })
    const manual2 = await f.save('manual2', { inAll: false })
    const selected = [manual2.id, a.id, manual1.id]
    await f.controller.startAll(f.project, f.allowed, () => true, { selected })
    expect(f.operations.map(([, name]) => name)).toEqual(['a', 'manual1', 'manual2'])
    await f.controller.stopAll(f.project, f.allowed, { selected })
    expect(f.operations.slice(3).map(([, name]) => name)).toEqual(['manual2', 'manual1', 'a'])
  })

  it('uses only terminal server output for a saved log gate, including an already running service', async () => {
    const f = await fixture()
    const back = await f.save('back')
    const front = await f.save('front')
    await f.start(back.id)
    f.emit('local:1', { type: 'data', phase: 'prepare', data: 'fixture healthy\n' })
    await f.invoke('run-start-order-save', { ...f.list().startOrder, timeoutSeconds: 1, stages: [
      { ids: [back.id], gate: { kind: 'log', value: 'fixture healthy' } }, { ids: [front.id], gate: { kind: 'none' } }
    ] })
    const run = f.controller.startAll(f.project, f.allowed, () => true)
    await vi.waitFor(() => expect(f.list().batch?.status).toBe('waiting'))
    f.emit('local:1', { type: 'data', phase: 'launch', data: 'fixture healthy\n' })
    f.state.now += 1001
    expect(await run).toMatchObject({ paused: true, reason: 'timeout' })
    f.emit('local:1', { type: 'data', phase: 'server', data: 'fixture heal' })
    f.emit('local:1', { type: 'data', phase: 'server', data: 'thy\n' })
    expect(await f.invoke('run-start-order-resume', 'retry')).toEqual({ ok: true })
    expect(f.operations.map(([, name]) => name)).toEqual(['back', 'front'])
  })

  it('protects queued presets from agent stop-all, refuses changes from other worktrees and can dismiss a pause without stopping services', async () => {
    const f = await fixture()
    const back = await f.save('back')
    const protectedPreset = await f.save('protected', { agentControl: false, waitReady: true })
    await f.invoke('run-start-order-save', { ...f.list().startOrder, timeoutSeconds: 1 })
    const run = f.controller.startAll(f.project, f.allowed, () => true)
    await vi.waitFor(() => expect(f.list().batch?.status).toBe('waiting'))
    await expect(f.agent('stop-all')).rejects.toThrow('에이전트 조작')
    expect(await f.invokeCheckout('run-start-order-save', f.list().startOrder)).toMatchObject({ ok: false, error: expect.stringContaining('실행이 끝난 뒤') })
    f.state.now += 1001
    expect(await run).toMatchObject({ paused: true, reason: 'timeout' })
    expect(await f.invoke('run-start-order-resume', 'cancel')).toEqual({ ok: true })
    expect(f.list().batch).toBeNull()
    expect(f.list().states[back.id].status).toBe('starting')
    expect(f.list().states[protectedPreset.id].status).toBe('idle')
    expect(await f.invoke('run-start-order-save', f.list().startOrder)).toEqual({ ok: true })
  })

  it('remembers a cancelled phase after the app unlocks and permits dismissing it', async () => {
    const f = await fixture()
    await f.save('back')
    await f.save('web', { waitReady: true })
    const run = f.controller.startAll(f.project, f.allowed, () => true)
    await vi.waitFor(() => expect(f.list().batch?.status).toBe('waiting'))
    f.state.locked = true
    f.controller.cancelBatches()
    expect(await run).toEqual({ ok: true, cancelled: true })
    f.state.locked = false
    expect((await f.invoke('run-presets-list')).batch).toMatchObject({ status: 'cancelled', reason: 'cancelled', index: 0 })
    expect(await f.invoke('run-start-order-resume', 'cancel')).toEqual({ ok: true })
    expect(f.list().batch).toBeNull()
    expect(f.operations.map(([, name]) => name)).toEqual(['back'])
  })

  it('asks about earlier stages for a single start and can start only the chosen preset', async () => {
    const f = await fixture()
    await f.save('db', { command: 'node db.js' })
    const web = await f.save('web', { command: 'node web.js' })
    expect(await f.invoke('run-preset-start', web.id)).toEqual({ needsDependencies: ['db'] })
    expect(await f.invoke('run-preset-start', web.id, { dependencies: 'only' })).toEqual({ needsConfirm: { command: 'node web.js' } })
    expect(await f.invoke('run-preset-start', web.id, { dependencies: 'only', confirmCustom: true })).toEqual({ ok: true })
    expect(f.operations.map(operation => operation[1])).toEqual(['web'])
  })

  it('continues an authorized agent batch after acceptance and refuses unauthorized presets before starting', async () => {
    const f = await fixture()
    const back = await f.save('back')
    const front = await f.save('front', { waitReady: true })
    const restricted = await f.save('restricted', { agentControl: false, inAll: false })
    const store = createRunPresetStore(f.file)
    store.write(f.folder, store.list(f.project.key).map(preset => ({ ...preset, confirmedHash: presetApproval(preset).hash })))
    const controller = f.makeController({ store })
    const agent = method => controller.agentTool(f.state.agentId, { method: `run-${method}` }, () => f.allowed() && f.state.bound)
    expect(await agent('start-all')).toMatchObject({ ok: true, stages: 2 })
    await vi.waitFor(() => expect(controller.list(f.project).batch).toMatchObject({ status: 'waiting' }))
    expect(await agent('list')).toMatchObject({ startup: { status: 'waiting', step: 1, total: 2 } })
    f.state.bound = false
    f.emit('local:1', { type: 'data', data: 'VITE ready in 12 ms\n' })
    await vi.waitFor(() => expect(controller.list(f.project).batch).toBeNull())
    expect(f.operations.map(operation => operation[1])).toEqual(['back', 'front'])
    f.state.bound = true
    await agent('stop-all')
    const order = controller.list(f.project).startOrder
    controller.saveOrder(f.project, { ...order, stages: [...order.stages, { ids: [restricted.id], gate: { kind: 'none' } }] }, f.allowed)
    await expect(agent('start-all')).rejects.toThrow('에이전트 조작')
    expect(f.operations.filter(operation => operation[0] === 'restart')).toHaveLength(0)
    expect(controller.list(f.project).states[back.id].status).toBe('stopped')
    expect(controller.list(f.project).states[front.id].status).toBe('stopped')
  })

  it.each(['gradle', 'maven'])('passes the Spring Boot port and VM arguments to the %s server launch after confirmation', async tool => {
    const f = await fixture()
    if (tool === 'gradle') await writeFile(path.join(f.folder, 'build.gradle'), "plugins { id 'org.springframework.boot' }")
    else await writeFile(path.join(f.folder, 'pom.xml'), '<project>spring-boot-maven-plugin</project>')
    const vmArgs = '-Xmx256m -Dlabel="local backend"'
    const saved = await f.save('백엔드', { kind: 'task', taskId: `.:${tool}`, port: 8181, vmArgs, env: { SERVER_PORT: '8888' } })
    expect(f.makeController().list(f.project).presets[0]).toMatchObject({ port: 8181, vmArgs })
    await f.start(saved.id, `Spring Boot 실행 포트\n8181\n\nSpring Boot VM 인자\n${vmArgs}`)
    const task = f.shellTasks.get('local:1')
    expect(task.env.SERVER_PORT).toBe('8181')
    if (tool === 'gradle') {
      expect(task.command).toContain('init.gradle')
      expect(JSON.parse(task.env[HOT_ARGS])).toEqual(['-Xmx256m', '-Dlabel=local backend'])
    } else {
      const arg = '-Xmx256m "-Dlabel=local backend"'
      expect(task.command).toContain('-Dspring-boot.run.jvmArguments=')
      expect(process.platform === 'win32' ? task.env[MAVEN_ARGS] : task.command).toContain(arg)
    }
    const edited = await f.save('백엔드', { ...saved, port: 8282, vmArgs: '-Xmx512m' })
    expect(await f.invoke('run-preset-restart', edited.id)).toMatchObject({
      needsConfirm: { command: expect.stringContaining('Spring Boot 실행 포트\n8282\n\nSpring Boot VM 인자\n-Xmx512m') }
    })
    expect(f.operations).toHaveLength(1)
  })

  it('validates Spring Boot options and leaves omitted options on their default path', () => {
    const input = { name: '백엔드', kind: 'task', taskId: '.:gradle' }
    const validate = fields => validatePreset({ ...input, ...fields }, 'cfd63b4a-5bb8-4381-8642-f6f8dd7ac8fd')
    expect(validate()).not.toHaveProperty('port')
    expect(validate()).not.toHaveProperty('vmArgs')
    for (const port of [0, 65536, 8080.2, '8080']) expect(() => validate({ port })).toThrow('실행 포트')
    for (const vmArgs of ['-Dfoo="open', '-Xmx256m\n-Xms64m', 'run']) expect(() => validate({ vmArgs })).toThrow('VM 인자')
    expect(() => validate({ hotReload: 'standard', vmArgs: '-Xrunjdwp:server=y' })).toThrow('JDWP')
  })
  it('keeps agent proposals separate from the preset until the user approves or dismisses them', async () => {
    const f = await fixture()
    await writeFile(path.join(f.folder, 'pom.xml'), '<project>spring-boot-maven-plugin</project>')
    await writeFile(path.join(f.folder, process.platform === 'win32' ? 'mvnw.cmd' : 'mvnw'), 'fixture')
    const saved = await f.save('Maven 제안', { kind: 'task', taskId: '.:maven', agentControl: false })
    const propose = fields => f.agent('propose', saved.name, fields)
    const log = () => f.agent('log', saved.name, { errors: true })
    await expect(f.agent('start', saved.name)).rejects.toThrow('꺼져')
    await expect(propose({ suggestion: 'f'.repeat(64), note: 'N/A' })).rejects.toThrow('최신 진단')
    await f.start(saved.id, '기동 후보\n.:maven')
    const fileBefore = await readFile(f.file, 'utf8')
    const { shellId } = f.list().states[saved.id]
    const blocked = '[ERROR] Could not transfer artifact example:demo:jar:1 from/to maven-default-http-blocker (http://0.0.0.0/): Blocked mirror for repositories: [legacy (http://legacy.invalid/maven/, default)]\n'
    f.emit(shellId, { type: 'data', data: blocked })
    f.emit(shellId, { type: 'exit', exitCode: 1 })
    const [item] = (await log()).suggestions
    expect(item).toMatchObject({ kind: 'mavenHttpBlocked', suggestion: expect.stringMatching(/^[a-f\d]{64}$/), proposalKind: 'mavenMirror' })
    const fields = { suggestion: item.suggestion, note: '제안합니다.' }
    await expect(propose({ ...fields, url: 'http://example.test/unsupported/' })).rejects.toThrow('HTTPS')
    await expect(propose({ ...fields, url: 'https://user:secret@example.test/' })).rejects.toThrow('자격 증명')
    await expect(propose({ ...fields, url: 'https://example.test/', note: '\u200b' })).rejects.toThrow('메모')
    f.state.locked = true
    await expect(propose({ ...fields, url: 'https://example.test/' })).rejects.toThrow('잠금')
    f.state.locked = false
    f.state.bound = false
    await expect(propose({ ...fields, url: 'https://example.test/' })).rejects.toThrow('작업 폴더')
    f.state.bound = true
    f.state.cwd = f.checkoutSubfolder
    await expect(propose({ ...fields, url: 'https://example.test/' })).rejects.toThrow('최신 진단')
    f.state.cwd = f.subfolder
    const recent = []
    for (let index = 0; index < 6; index++) {
      const url = `https://repo${index}.example.test/maven/`
      const result = await propose({ ...fields, url, note: `\x1b[31m저장소 ${index} password=fixture-proposal-marker\x1b[0m` })
      expect(result).toMatchObject({ status: 'pending' })
      recent.unshift({ ...result, url, note: `저장소 ${index} password=****` })
    }
    expect(await readFile(f.file, 'utf8')).toBe(fileBefore)
    expect(f.list().states[saved.id].proposals.map(({ id }) => id)).toEqual(recent.slice(0, 5).map(({ id }) => id))
    expect(f.sendState).toHaveBeenLastCalledWith(expect.objectContaining({ id: saved.id, state: expect.objectContaining({ proposals: [
      expect.objectContaining({ id: recent[0].id, by: 'agent-1', note: recent[0].note, at: f.state.now,
        suggestion: { id: item.suggestion, apply: 'mavenMirror', repositoryId: 'legacy', replacementUrl: recent[0].url } }),
      ...Array(4).fill(expect.anything())
    ] }) }))
    expect((await log()).proposals).toMatchObject(recent.slice(0, 5).map(({ note }) => ({ status: 'pending', note })))
    f.state.agentId = 'agent-2'
    const other = await f.controller.agentTool('agent-2', { method: 'run-log', name: saved.name, errors: true }, f.allowed)
    expect(other.proposals).toEqual([])
    f.state.agentId = 'agent-1'
    expect(await f.invokeCheckout('run-preset-dismiss-proposal', saved.id, recent[1].id)).toMatchObject({ ok: false })
    const childFrame = { ...f.event, senderFrame: {} }
    expect(await f.handlers.get('run-preset-dismiss-proposal')(childFrame, f.folder, saved.id, recent[1].id)).toMatchObject({ ok: false })
    expect(await f.invoke('run-preset-dismiss-proposal', saved.id, recent[1].id)).toEqual({ ok: true })
    expect(await f.invoke('run-preset-dismiss-proposal', saved.id, recent[1].id)).toEqual({ ok: true })
    expect((await log()).proposals[1].status).toBe('dismissed')
    expect(await f.invoke('run-preset-apply-suggestion', saved.id, { id: item.suggestion, replacementUrl: recent[0].url })).toMatchObject({ ok: true })
    expect((await log()).proposals.map(({ status }) => status)).toEqual(['applied', 'dismissed', 'dismissed', 'dismissed', 'dismissed'])
    expect(f.list().states[saved.id].proposals).toEqual([])
    expect((await f.makeController().agentTool('agent-1', { method: 'run-log', name: saved.name, errors: true }, f.allowed)).proposals).toEqual([])
    expect(await f.invoke('run-preset-start', saved.id)).toMatchObject({ needsConfirm: { command: expect.stringContaining(recent[0].url) } })
    expect(await f.invoke('run-preset-start', saved.id, { confirmCustom: true })).toEqual({ ok: true })
    expect((await log()).proposals).toEqual([])
    await expect(propose({ ...fields, url: recent[0].url })).rejects.toThrow('최신 진단')
  })

  it.each([7, 9])('approves one current missing JDBC JAR and mounts it for Tomcat %i', async major => {
    let home
    const f = await fixture({ toolHomeOf: () => home, toolVersionOf: () => `${major}.0.99` })
    home = f.outside
    const webLib = path.join(f.folder, 'WebContent', 'WEB-INF', 'lib')
    const projectLib = path.join(f.folder, 'lib')
    const cacheLib = path.join(path.dirname(f.file), '.m2', 'repository', 'example', 'jdbc', 'driver', '3.0')
    await Promise.all([mkdir(path.join(home, 'bin')), mkdir(path.join(home, 'conf')), mkdir(path.join(home, 'lib')),
      mkdir(webLib, { recursive: true }), mkdir(projectLib), mkdir(cacheLib, { recursive: true })])
    const driverJar = zipOf({ 'example/jdbc/Driver.class': 'fixture' })
    const first = path.join(projectLib, 'driver-1.jar')
    const alternate = path.join(projectLib, 'driver-2.jar')
    await Promise.all([
      writeFile(path.join(home, 'bin', process.platform === 'win32' ? 'catalina.bat' : 'catalina.sh'), 'fixture'),
      writeFile(path.join(home, 'conf', 'server.xml'), '<Server><Service><Connector/><Engine><Host/></Engine></Service></Server>'),
      writeFile(path.join(home, 'conf', 'context.xml'), '<Context><Resources cacheMaxSize="10240"/></Context>'),
      writeFile(path.join(f.folder, 'context.xml'), '<Context><Resource name="jdbc/Test" driverClassName="example.jdbc.Driver" password="fixture-secret"/></Context>'),
      writeFile(first, driverJar), writeFile(alternate, driverJar), writeFile(path.join(cacheLib, 'driver-3.0.jar'), driverJar)
    ])
    const input = { kind: 'tomcat', tomcat: 'fixture-tomcat', webapp: 'WebContent', contextXml: 'context.xml' }
    expect(await f.invoke('run-presets-save', { ...input, name: 'JDBC', extraLibs: ['lib/driver-1.jar'] })).toMatchObject({ ok: false })
    const saved = await f.save('JDBC', input)
    await f.start(saved.id, 'Tomcat 컨텍스트 설정 파일\ncontext.xml')
    const { shellId } = f.list().states[saved.id]
    const initial = f.shellTasks.get(shellId)
    expect(initial.missingJdbcDrivers).toEqual(['example.jdbc.Driver'])
    f.emit(shellId, { type: 'launched' })
    f.emit(shellId, { type: 'exit', exitCode: 1 })
    await initial.cleanup()
    const logged = await f.agent('log', 'JDBC', { errors: true })
    expect(logged.suggestions).toMatchObject([{ kind: 'missingClass' }])
    expect(logged.suggestions[0].jars).toEqual(expect.arrayContaining([
      { path: 'lib/driver-1.jar' }, { path: 'lib/driver-2.jar' }, { coordinate: 'example.jdbc:driver:3.0' }
    ]))
    expect(JSON.stringify(logged)).not.toContain(cacheLib)
    expect(JSON.stringify(logged)).not.toContain('fixture-secret')
    expect(logged.suggestions[0]).not.toHaveProperty('id')
    const proposalFields = { suggestion: logged.suggestions[0].suggestion, note: '이 드라이버를 연결해 주세요.' }
    expect(logged.suggestions[0]).toMatchObject({ proposalKind: 'tomcatJar' })
    await expect(f.agent('propose', 'JDBC', { ...proposalFields, jar: path.join(cacheLib, 'driver-3.0.jar') })).rejects.toThrow('JAR 후보')
    const fromCache = await f.agent('propose', 'JDBC', { ...proposalFields, jar: 'example.jdbc:driver:3.0' })
    const fromProject = await f.agent('propose', 'JDBC', { ...proposalFields, jar: 'lib/driver-2.jar' })
    const { suggestions: [suggestion] } = await f.invoke('run-preset-diagnosis', saved.id)
    expect(suggestion).toMatchObject({ kind: 'missingClass', className: 'example.jdbc.Driver', apply: 'tomcatJar' })
    expect(suggestion.jars).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'lib/driver-1.jar', source: 'project' }),
      expect.objectContaining({ path: 'lib/driver-2.jar', source: 'project' }),
      expect.objectContaining({ path: '~/.m2/repository/example/jdbc/driver/3.0/driver-3.0.jar', source: 'maven' })
    ]))
    const request = { id: suggestion.id, jarId: suggestion.jars.find(jar => jar.path === 'lib/driver-2.jar').id }
    expect(await f.invokeCheckout('run-preset-apply-suggestion', saved.id, request)).toMatchObject({ ok: false })
    expect(await f.invoke('run-preset-apply-suggestion', saved.id, { ...request, jarId: alternate })).toMatchObject({ ok: false })
    await writeFile(alternate, zipOf({ 'example/jdbc/Missing.class': 'fixture' }))
    await expect(f.agent('propose', 'JDBC', { ...proposalFields, jar: 'lib/driver-2.jar' })).rejects.toThrow('JAR 후보')
    expect(await f.invoke('run-preset-apply-suggestion', saved.id, request)).toMatchObject({ ok: false })
    await writeFile(alternate, driverJar)
    const { preset } = await f.invoke('run-preset-apply-suggestion', saved.id, request)
    expect(preset.extraLibs).toEqual(['lib/driver-2.jar'])
    expect((await f.agent('log', 'JDBC', { errors: true })).proposals).toMatchObject([
      { id: fromProject.id, status: 'applied' }, { id: fromCache.id, status: 'dismissed' }
    ])
    await expect(f.agent('start', 'JDBC')).rejects.toThrow('사용자가')
    await f.start(saved.id, 'Tomcat 컨텍스트 설정 파일\ncontext.xml\n\nTomcat에 연결할 JAR\nlib/driver-2.jar')
    const runtime = f.shellTasks.get(shellId)
    const base = runtime.env.CATALINA_BASE
    expect(runtime.missingJdbcDrivers).toBeUndefined()
    expect(await readFile(path.join(base, 'approved-lib', 'ezshell-approved-1.jar'))).toEqual(driverJar)
    expect(await readFile(path.join(base, 'lib', 'ezshell-approved-1.jar'))).toEqual(driverJar)
    const xml = await readFile(path.join(base, 'conf', 'server.xml'), 'utf8')
    expect(xml).toContain(major === 7 ? 'VirtualWebappLoader' : '<PostResources')
    expect(xml).toContain(major === 7 ? 'ezshell-approved-1.jar' : 'webAppMount="/WEB-INF/lib/ezshell-approved-1.jar"')
    if (major >= 8) {
      const defaults = await readFile(path.join(base, 'conf', 'context.xml'), 'utf8')
      expect(defaults).toContain('<Resources cacheMaxSize="10240">')
      expect(defaults).toContain('webAppMount="/WEB-INF/lib/ezshell-approved-1.jar"')
      expect(await readFile(path.join(home, 'conf', 'context.xml'), 'utf8')).not.toContain('PostResources')
    }
    expect(await readdir(webLib)).toEqual([])
    expect(await readdir(path.join(home, 'lib'))).toEqual([])
    expect(await f.invoke('run-preset-apply-suggestion', saved.id, request)).toMatchObject({ ok: false })
    f.emit(shellId, { type: 'exit', exitCode: 0 })
    await runtime.cleanup()
    const { preset: removed } = await f.invoke('run-presets-save', { ...preset, extraLibs: [] })
    expect(removed).not.toHaveProperty('extraLibs')
  })

  it('applies Maven suggestions only to their current run and confirms changed invocation options', async () => {
    const f = await fixture()
    const wrapper = path.join(f.folder, '.mvn', 'wrapper')
    await mkdir(wrapper, { recursive: true })
    await writeFile(path.join(wrapper, 'maven-wrapper.properties'), 'distributionUrl=https://example.invalid/apache-maven-3.6.3-bin.zip')
    await writeFile(path.join(f.folder, 'pom.xml'), '<project>spring-boot-maven-plugin</project>')
    await writeFile(path.join(f.folder, process.platform === 'win32' ? 'mvnw.cmd' : 'mvnw'), 'fixture')
    const saved = await f.save('Maven', { kind: 'task', taskId: '.:maven', mavenMirrors: [{ repositoryId: 'forged', url: 'https://wrong.example.test/' }] })
    expect(saved).not.toHaveProperty('mavenMirrors')
    await f.start(saved.id, '기동 후보\n.:maven')
    const { shellId } = f.list().states[saved.id]
    const blocked = '[ERROR] Could not transfer artifact example:demo:jar:1 from/to maven-default-http-blocker (http://0.0.0.0/): Blocked mirror for repositories: [legacy (http://legacy.invalid/maven/, default)]'
    f.emit(shellId, { type: 'data', data: blocked + '\n' })
    f.emit(shellId, { type: 'exit', exitCode: 1 })
    const { suggestions } = await f.invoke('run-preset-diagnosis', saved.id)
    expect(suggestions).toMatchObject([{ kind: 'mavenHttpBlocked', repositoryId: 'legacy', apply: 'mavenMirror' }])
    expect(await f.agent('log', 'Maven', { errors: true })).toMatchObject({
      suggestions: [expect.objectContaining({ kind: 'mavenHttpBlocked', repositoryId: 'legacy' })]
    })
    const report = await f.agent('log', 'Maven', { errors: true })
    expect(report.suggestions[0]).not.toHaveProperty('apply')
    expect(report.suggestions[0]).not.toHaveProperty('id')
    const request = { id: suggestions[0].id, replacementUrl: 'https://repo.example.test/maven/' }
    expect(await f.invokeCheckout('run-preset-apply-suggestion', saved.id, request)).toMatchObject({ ok: false })
    const otherFrame = { ...f.event, senderFrame: {} }
    expect(await f.handlers.get('run-preset-apply-suggestion')(otherFrame, f.folder, saved.id, request)).toMatchObject({ ok: false })
    const result = await f.invoke('run-preset-apply-suggestion', saved.id, request)
    expect(result).toMatchObject({ ok: true, preset: { mavenMirrors: [{ repositoryId: 'legacy', url: request.replacementUrl }] } })
    const renamed = await f.invoke('run-presets-save', { ...result.preset, name: 'Maven 실행', mavenMirrors: [] })
    expect(renamed.preset.mavenMirrors).toEqual(result.preset.mavenMirrors)
    await expect(f.agent('start', 'Maven 실행')).rejects.toThrow(/사용자가/)
    expect(await f.invoke('run-preset-start', saved.id)).toMatchObject({ needsConfirm: { command: expect.stringContaining('legacy → https://repo.example.test/maven/') } })
    expect(await f.invoke('run-preset-start', saved.id, { confirmCustom: true })).toEqual({ ok: true })
    const setting = path.join(path.dirname(f.file), 'runtimes', 'maven-settings', `${saved.id}.xml`)
    expect(f.shellTasks.get(shellId).command).toContain(' -gs ')
    expect(f.shellTasks.get(shellId).command).toContain(`${path.dirname(setting)}${path.sep}.run-${saved.id}-`)
    expect((await readFile(setting, 'utf8'))).not.toContain('<blocked>')
    expect(await f.invoke('run-preset-apply-suggestion', saved.id, request)).toMatchObject({ ok: false })

    f.emit(shellId, { type: 'data', data: '[DEBUG] Using mirror user-mirror (https://other.example.test/maven) for legacy (http://legacy.invalid/maven/).\n' })
    f.emit(shellId, { type: 'exit', exitCode: 1 })
    const conflict = (await f.invoke('run-preset-diagnosis', saved.id)).suggestions[0]
    expect(conflict).toMatchObject({ kind: 'mavenUserMirror', apply: 'mavenUserSettings' })
    const beforeUserSettings = await f.agent('propose', renamed.preset.name, { suggestion: conflict.id, note: '사용자 설정 없이 한 번 시도하세요.' })
    expect(beforeUserSettings.status).toBe('pending')
    expect(await f.invoke('run-preset-apply-suggestion', saved.id, { id: conflict.id })).toMatchObject({
      ok: true, preset: { mavenUserSettings: false }
    })
    expect((await f.agent('log', renamed.preset.name, { errors: true })).proposals).toMatchObject([{ id: beforeUserSettings.id, status: 'applied' }])
    expect(await f.invoke('run-preset-start', saved.id)).toMatchObject({ needsConfirm: { command: expect.stringContaining('서버 인증·프록시·미러·로컬 저장소') } })
    expect(await f.invoke('run-preset-start', saved.id, { confirmCustom: true })).toEqual({ ok: true })
    expect(f.shellTasks.get(shellId).command).toContain(' -s ')
    f.emit(shellId, { type: 'exit', exitCode: 0 })
    f.emit(shellId, { type: 'closed' })
    expect(await f.invoke('run-presets-delete', saved.id)).toEqual({ ok: true })
    await expect(readFile(setting, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('splits a Spring Maven run, captures a successful repository and applies a current pinned-build diagnosis', async () => {
    const homes = {}
    const f = await fixture({ javaHomeOf: id => homes[id], listJdks: () => [{ id: 'managed-17', feature: 17, managed: true }] })
    const suffix = process.platform === 'win32' ? '.exe' : ''
    for (const [id, version] of [['legacy-8', '1.8.0_281'], ['managed-17', '17.0.15']]) {
      homes[id] = await mavenFixtureJdk(path.dirname(f.file), `${id} JDKs`, version)
    }
    await writeFile(path.join(f.folder, 'pom.xml'), '<project>spring-boot-maven-plugin</project>')
    const saved = await f.save('보관할 Maven', { kind: 'task', taskId: '.:maven', jdk: 'legacy-8', mavenSplit: true, mavenPin: true })
    expect(f.makeController().list(f.project).presets[0]).toMatchObject({ mavenPin: true })
    expect(await f.invoke('run-preset-maven-pin-status', saved.id)).toEqual({ ok: true, pinned: false })
    const split = '프로젝트 JDK로 Maven 컴파일·테스트 켜기'
    await f.start(saved.id, `${split}\n성공한 Maven 빌드의 의존성 보관`)
    const [shellId, task] = [...f.shellTasks][0]
    expect(task).toMatchObject({ javaHome: homes['managed-17'], projectJavaHome: homes['legacy-8'], clearJavaCommand: true })
    expect(task.launchNotice).toContain('Spring Boot 앱')
    expect(task.command).toContain(`-Dmaven.compiler.executable=${path.join(homes['legacy-8'], 'bin', `javac${suffix}`)}`)
    expect(task.command).toContain('-Dmaven.repo.local=')
    const pinRoot = path.join(path.dirname(f.file), 'runtimes', 'maven-pinned', saved.id)
    const [scratch] = await readdir(pinRoot)
    const artifact = path.join(pinRoot, scratch, 'local', 'example', 'sample', '1')
    await mkdir(artifact, { recursive: true })
    await writeFile(path.join(artifact, 'sample-1.jar'), 'artifact')
    await writeFile(path.join(artifact, '_remote.repositories'), 'sample-1.jar>private-repo=\n')
    await task.cleanup(0)
    f.emit(shellId, { type: 'exit', exitCode: 0 })
    expect(await f.invoke('run-preset-maven-pin-status', saved.id)).toEqual({ ok: true, pinned: true })
    expect(await f.invoke('run-preset-export-maven-pin', saved.id, { confirmCustom: true })).toHaveProperty('needsConfirm')
    expect(await f.invokeCheckout('run-preset-export-maven-pin', saved.id, { confirmCustom: true })).toHaveProperty('needsConfirm')
    await rename(f.checkout, `${f.checkout}-previous`)
    await mkdir(f.checkout)
    expect(await f.invokeCheckout('run-preset-export-maven-pin', saved.id, { confirmCustom: true })).toHaveProperty('needsConfirm')
    expect(await readdir(f.checkout)).toEqual([])
    expect(await f.invoke('run-preset-export-maven-pin', saved.id, { confirmCustom: true })).toEqual({ ok: true })
    expect(await readFile(path.join(f.folder, '.mvn-repo', 'example', 'sample', '1', 'sample-1.jar'), 'utf8')).toBe('artifact')
    expect(await f.invoke('run-preset-export-maven-pin', saved.id)).toHaveProperty('needsConfirm')
    expect(await f.invoke('run-preset-export-maven-pin', saved.id, { confirmCustom: true })).toMatchObject({ ok: false, error: expect.stringContaining('이미') })

    expect(await f.invoke('run-preset-start', saved.id)).toEqual({ ok: true })
    f.emit(shellId, { type: 'data', phase: 'server', data: '[ERROR] Could not transfer artifact example:sample:jar:1 from/to private-repo (https://repo.invalid): status code: 401\n' })
    await f.shellTasks.get(shellId).cleanup(1)
    f.emit(shellId, { type: 'exit', exitCode: 1 })
    const { suggestions } = await f.invoke('run-preset-diagnosis', saved.id)
    const replay = suggestions.find(item => item.apply === 'mavenPinned')
    expect(replay).toMatchObject({ kind: 'mavenPinnedAvailable' })
    expect(await f.invoke('run-preset-apply-suggestion', saved.id, { id: replay.id })).toMatchObject({ ok: true, preset: { mavenSource: 'pinned' } })
    await f.start(saved.id, `${split}\nMaven 보관본으로 빌드 (file: 미러)`)
    const replayTask = f.shellTasks.get(shellId)
    expect(replayTask.command.match(/\s-gs\s/g)).toHaveLength(1)
    expect(replayTask.command.match(/\s-s\s/g)).toHaveLength(1)
    expect(replayTask.command).toContain('pinned-settings.xml')
    await replayTask.cleanup(null)
    f.emit(shellId, { type: 'exit', exitCode: 1 })
    f.emit(shellId, { type: 'closed', wasRunning: false })
    expect(await f.invoke('run-presets-delete', saved.id)).toEqual({ ok: true })
    expect(await readdir(pinRoot)).toEqual(expect.arrayContaining(['current.json', expect.stringMatching(/^repo-/)]))
    expect(await readdir(pinRoot)).toHaveLength(2)
  })

  it('keeps the Spring Boot project JVM by default and rejects a different runtime with enhanced reload', async () => {
    const homes = {}
    const f = await fixture({ javaHomeOf: id => homes[id], listJdks: () => [{ id: 'managed-17', managed: true, feature: 17 }],
      enhancedJvmArgs: () => ['-XX:+AllowEnhancedClassRedefinition'], prepareReload: async task => task })
    for (const [id, version] of [['legacy', '1.8.0_281'], ['managed-17', '17.0.15'], ['jbr-21', '21.0.11']]) {
      homes[id] = await mavenFixtureJdk(path.dirname(f.file), id, version)
    }
    await writeFile(path.join(f.folder, 'pom.xml'), '<project>spring-boot-maven-plugin</project>')
    const legacy = await f.save('Spring Boot 8', { kind: 'task', taskId: '.:maven', jdk: 'legacy' })
    await f.start(legacy.id, 'JDK\nlegacy')
    const [legacyShell, first] = [...f.shellTasks][0]
    expect(first.javaHome).toBe(homes.legacy)
    expect(first.command).not.toContain('-Dmaven.compiler.fork=')
    f.emit(legacyShell, { type: 'data', data: '[ERROR] Could not transfer artifact sample:demo:jar:1 from/to legacy (https://repo.invalid): SSLHandshakeException: protocol_version\n' })
    f.emit(legacyShell, { type: 'exit', exitCode: 1 })
    expect((await f.invoke('run-preset-diagnosis', legacy.id)).suggestions).toContainEqual(expect.objectContaining({
      apply: 'mavenRunner', message: expect.stringContaining('Spring Boot 앱')
    }))

    const enhanced = await f.save('Spring Boot 21', { kind: 'task', taskId: '.:maven', jdk: 'jbr-21', hotReload: 'enhanced' })
    await f.start(enhanced.id, '바로 반영\n확장')
    const [shellId, task] = [...f.shellTasks].at(-1)
    expect(task.javaHome).toBe(homes['jbr-21'])
    expect(task.launchNotice).toBeUndefined()
    f.emit(shellId, { type: 'exit', exitCode: 0 })
    expect((await f.invoke('run-presets-save', { ...enhanced, mavenRunner: 'managed-17' })).preset.mavenRunner).toBe('managed-17')
    expect(await f.invoke('run-preset-start', enhanced.id, { dependencies: 'only' })).toHaveProperty('needsConfirm')
    expect(await f.invoke('run-preset-start', enhanced.id, { confirmCustom: true, dependencies: 'only' })).toMatchObject({
      ok: false, error: expect.stringContaining('같은 JetBrains Runtime')
    })
  })

  it('offers JDK 17 after legacy Maven TLS failure and uses it only for Tomcat preparation', async () => {
    let managed = false
    const paths = {}
    const f = await fixture({ javaHomeOf: id => paths[id], toolHomeOf: () => paths.tomcat,
      listJdks: () => managed ? [{ id: 'modern', managed: true, feature: 17 }] : [] })
    const windows = process.platform === 'win32'
    for (const [id, version] of [['legacy', '1.8.0_281'], ['modern', '17.0.15']]) {
      paths[id] = await mavenFixtureJdk(path.dirname(f.file), id, version)
    }
    paths.tomcat = path.join(path.dirname(f.file), 'tomcat')
    for (const rel of ['bin', 'conf']) await mkdir(path.join(paths.tomcat, rel), { recursive: true })
    await writeFile(path.join(paths.tomcat, 'bin', windows ? 'catalina.bat' : 'catalina.sh'), 'fixture')
    const saved = await f.save('오래된 Maven', { kind: 'tomcat', tomcat: 'fixture', jdk: 'legacy', webapp: 'WebContent', prepare: { tool: 'maven', goals: 'verify' } })
    await f.start(saved.id, '기동 전 빌드\nmaven verify')
    const [shellId, fallback] = [...f.shellTasks][0]
    expect(fallback.preparation.launch.javaHome).toBe(paths.legacy)
    f.emit(shellId, { type: 'data', phase: 'prepare', data: '[ERROR] Could not transfer artifact sample:demo:jar:1 from/to legacy (https://repo.invalid): SSLHandshakeException: protocol_version\n' })
    f.emit(shellId, { type: 'exit', phase: 'prepare', exitCode: 1 })
    expect((await f.invoke('run-preset-diagnosis', saved.id)).suggestions).toContainEqual(expect.objectContaining({ kind: 'mavenTls', message: expect.stringContaining('개발 도구') }))
    managed = true
    const suggestion = (await f.invoke('run-preset-diagnosis', saved.id)).suggestions.find(item => item.apply === 'mavenRunner')
    expect(suggestion.kind).toBe('mavenTls')
    expect(await f.invoke('run-preset-apply-suggestion', saved.id, { id: suggestion.id })).toMatchObject({ ok: true, preset: { mavenRunner: 'modern' } })
    await f.start(saved.id, '기동 전 빌드\nmaven verify\n\nMaven 실행 JDK modern')
    expect(f.shellTasks.get(shellId)).toMatchObject({ javaHome: paths.legacy,
      preparation: { command: expect.stringContaining('-Dmaven.compiler.executable='), launch: { javaHome: paths.modern, clearJavaCommand: true } } })
    f.emit(shellId, { type: 'data', phase: 'prepare', data: "Unrecognized VM option 'MaxPermSize=256m'\nError: Could not create the Java Virtual Machine.\n" })
    f.emit(shellId, { type: 'exit', phase: 'prepare', exitCode: 1 })
    expect((await f.invoke('run-preset-diagnosis', saved.id)).suggestions).toContainEqual(expect.objectContaining({
      kind: 'mavenObsoleteJvmOption', message: expect.stringContaining('MAVEN_OPTS'), option: 'MaxPermSize'
    }))
  })

  it('applies Maven settings to Tomcat preparation and reads the selected Maven version', async () => {
    let home, maven
    const f = await fixture({ toolHomeOf: () => home, toolHomeFor: kind => kind === 'maven' ? maven : null })
    home = f.outside
    maven = path.join(path.dirname(f.file), 'maven-install')
    await Promise.all([mkdir(path.join(home, 'bin')), mkdir(path.join(home, 'conf')),
      mkdir(path.join(maven, 'bin'), { recursive: true }), mkdir(path.join(maven, 'lib'), { recursive: true }),
      mkdir(path.join(f.folder, 'WebContent', 'WEB-INF'), { recursive: true })])
    await Promise.all([
      writeFile(path.join(home, 'bin', process.platform === 'win32' ? 'catalina.bat' : 'catalina.sh'), 'fixture'),
      writeFile(path.join(home, 'conf', 'server.xml'), '<Server><Service><Connector/><Engine><Host/></Engine></Service></Server>'),
      writeFile(path.join(maven, 'bin', process.platform === 'win32' ? 'mvn.cmd' : 'mvn'), 'fixture'),
      writeFile(path.join(maven, 'lib', 'maven-core-3.6.3.jar'), 'fixture')
    ])
    const saved = await f.save('Tomcat Maven', { kind: 'tomcat', tomcat: 'fixture', webapp: 'WebContent', prepare: { tool: 'maven', goals: 'verify' } })
    await f.start(saved.id, '기동 전 빌드\nmaven verify')
    const { shellId } = f.list().states[saved.id]
    f.emit(shellId, { type: 'data', phase: 'prepare', data: '[ERROR] Could not transfer artifact a:b:jar:1 from/to retired (https://retired.invalid/maven): status code: 404\n' })
    f.emit(shellId, { type: 'exit', phase: 'prepare', exitCode: 1 })
    const { suggestions } = await f.invoke('run-preset-diagnosis', saved.id)
    expect(await f.invoke('run-preset-apply-suggestion', saved.id, {
      id: suggestions[0].id, replacementUrl: 'https://mirror.example.test/maven/'
    })).toMatchObject({ ok: true })
    expect(await f.invoke('run-preset-start', saved.id)).toMatchObject({ needsConfirm: { command: expect.stringContaining('기동 전 빌드\nmaven verify') } })
    expect(await f.invoke('run-preset-start', saved.id, { confirmCustom: true })).toEqual({ ok: true })
    const task = f.shellTasks.get(shellId)
    expect(task.preparation.command).toContain('verify -gs ')
    const xml = await readFile(path.join(path.dirname(f.file), 'runtimes', 'maven-settings', `${saved.id}.xml`), 'utf8')
    expect(xml).toContain('<mirrorOf>retired</mirrorOf>')
    expect(xml).not.toContain('<blocked>')
    const server = await task.preparation.finish()
    expect(server.command).not.toContain('-gs')
    await server.cleanup()
  })

  it('confirms Tomcat preparation and VM options, reports build failure and lets MCP run approved builds by name', async () => {
    let home
    const f = await fixture({ toolHomeOf: () => home })
    home = f.outside
    await Promise.all([mkdir(path.join(home, 'bin')), mkdir(path.join(home, 'conf')), mkdir(path.join(f.folder, 'WebContent', 'WEB-INF'), { recursive: true })])
    await Promise.all([writeFile(path.join(home, 'bin', process.platform === 'win32' ? 'catalina.bat' : 'catalina.sh'), 'fixture'),
      writeFile(path.join(home, 'conf', 'server.xml'), '<Server><Service><Connector/><Engine><Host/></Engine></Service></Server>'),
      writeFile(path.join(f.folder, 'build.xml'), '<project><target name="pack"/><target name="compile"/></project>')])
    expect(await f.invoke('run-preset-ant-targets', '.')).toEqual({ ok: true, targets: ['pack', 'compile'] })
    expect(await f.invoke('run-preset-webapps')).toEqual({ ok: true, folders: ['WebContent'] })
    const saved = await f.save('Tomcat', { kind: 'tomcat', tomcat: 'fixture-tomcat', webapp: 'WebContent', vmArgs: '-Xmx512m', prepare: { tool: 'ant', target: 'pack' } })
    await expect(f.agent('start', 'Tomcat')).rejects.toThrow('사용자가')
    expect(await f.invoke('run-preset-start', saved.id, { confirmCustom: true })).toEqual({ needsConfirm: {
      command: expect.stringContaining('기동 전 빌드\nant pack\n\nTomcat VM 인자\n-Xmx512m') } })
    expect(await f.invoke('run-preset-start', saved.id, { confirmCustom: true })).toEqual({ ok: true })
    const { shellId } = f.list().states[saved.id]
    f.emit(shellId, { type: 'data', phase: 'prepare', data: 'Server startup in 50 seconds http://localhost:8080/\n' })
    expect(f.list().states[saved.id]).toMatchObject({ status: 'preparing', address: undefined })
    f.emit(shellId, { type: 'data', phase: 'prepare', data: 'ERROR missing output\n' })
    f.emit(shellId, { type: 'exit', phase: 'prepare', exitCode: 7 })
    expect(f.list().states[saved.id]).toMatchObject({ status: 'crashed', failedAt: 'prepare', exitCode: 7 })
    expect(await f.agent('log', 'Tomcat', { errors: true })).toMatchObject({ groups: expect.arrayContaining([expect.objectContaining({ lines: ['ERROR 빌드 실패', 'ERROR missing output'] })]) })
    await expect(f.agent('start', 'Tomcat')).resolves.toEqual({ ok: true })
    const task = f.shellTasks.get(shellId)
    const runtime = await task.preparation.finish(new AbortController().signal)
    f.emit(shellId, { type: 'prepared' })
    f.emit(shellId, { type: 'data', phase: 'server', data: 'INFO Server startup in 108 milliseconds\n' })
    expect(f.list().states[saved.id].address).toBeUndefined()
    runtime.onEvent({ type: 'launched', shellId, pid: 17, env: runtime.env })
    expect((await f.agent('list')).presets[0]).toMatchObject({ status: 'running', port: 8080 })
    expect(f.list().states[saved.id].address).toBe('http://127.0.0.1:8080/')
    await runtime.cleanup()
    await f.invoke('run-preset-stop', saved.id)
    await f.save('Tomcat', { ...saved, prepare: { tool: 'ant', target: 'compile' } })
    expect(await f.invoke('run-preset-start', saved.id)).toMatchObject({ needsConfirm: { command: expect.stringContaining('ant compile') } })
  })

  it('pauses dependent starts when the Tomcat webapp fails and can open the diagnosed source before retrying', async () => {
    let home
    const f = await fixture({ toolHomeOf: () => home, toolVersionOf: () => '8.5.100' })
    home = f.outside
    const resource = 'app/sql-map-config.xml'
    const source = `src/main/resources/${resource}`
    const beanSource = 'src/main/resources/app/context-sqlMap.xml'
    const systemId = '/Svc/webroot/mybatis-3-config.dtd'
    const deployment = path.join(f.folder, 'WebContent/WEB-INF')
    await Promise.all([mkdir(path.join(home, 'bin')), mkdir(path.join(home, 'conf')),
      mkdir(path.join(deployment, 'classes/app'), { recursive: true }), mkdir(path.join(deployment, 'lib'), { recursive: true }),
      mkdir(path.join(f.folder, 'src/main/resources/app'), { recursive: true })])
    await Promise.all([
      writeFile(path.join(home, 'bin', process.platform === 'win32' ? 'catalina.bat' : 'catalina.sh'), 'fixture'),
      writeFile(path.join(home, 'conf', 'server.xml'), '<Server><Service><Connector/><Engine><Host/></Engine></Service></Server>'),
      writeFile(path.join(f.folder, source), '<configuration/>'),
      writeFile(path.join(f.folder, beanSource), '<beans/>'),
      writeFile(path.join(deployment, 'classes', resource), `<!DOCTYPE configuration PUBLIC "-//mybatis.org//DTD Config 3.0//EN" "${systemId}"><configuration/>`),
      writeFile(path.join(deployment, 'lib', 'mybatis-3.2.7.jar'), zipOf({ 'org/apache/ibatis/builder/xml/mybatis-3-config.dtd': '<!ELEMENT configuration EMPTY>' }))
    ])
    const tomcat = await f.save('Tomcat', { kind: 'tomcat', tomcat: 'fixture', webapp: 'WebContent' })
    const dependent = await f.save('Dependent')
    await f.invoke('run-start-order-save', { ...f.list().startOrder, stages: [
      { ids: [tomcat.id], gate: { kind: 'ready' } }, { ids: [dependent.id], gate: { kind: 'none' } }
    ] })
    const batch = f.controller.startAll(f.project, f.allowed, () => true)
    await vi.waitFor(() => expect(f.list().batch?.status).toBe('waiting'))
    const { shellId } = f.list().states[tomcat.id]
    const waiting = f.agent('wait', 'Tomcat')
    const dtd = String.raw`\Svc\webroot\mybatis-3-config.dtd`
    f.emit(shellId, { type: 'data', phase: 'server', data: 'ERROR org.springframework.web.context.ContextLoader - Context initialization failed\n' })
    f.emit(shellId, { type: 'data', phase: 'server', data: `org.springframework.beans.factory.BeanCreationException: Error creating bean with name 'sqlMapClient' defined in file [${path.join(f.folder, 'WebContent/WEB-INF/classes/app/context-sqlMap.xml')}]:\nCaused by: com.ibatis.common.xml.NodeletException: Failed to parse config resource: class path resource [${resource}]; java.io.FileNotFoundException: ${dtd} (missing)\nINFO Server startup in 50 milliseconds\n` })
    expect(await waiting).toMatchObject({ result: 'startup-failed' })
    expect(await batch).toMatchObject({ paused: true, reason: 'startupFailed' })
    expect(f.list().states[tomcat.id]).toMatchObject({ status: 'starting', failedAt: 'startup', readyAt: undefined, address: undefined,
      failureReason: '웹앱 초기화 실패 · mybatis-3-config.dtd 읽기 실패' })
    expect(f.operations).toEqual([['start', 'Tomcat', shellId]])
    const diagnosis = await f.invoke('run-preset-diagnosis', tomcat.id)
    expect(diagnosis).toMatchObject({ suggestions: [{ kind: 'xmlExternalDtd', apply: 'tomcatBundledDtd',
      xmlDtd: { path: dtd, source, beanSource, ibatisMismatch: true, bundledJar: 'mybatis-3.2.7.jar' } }] })
    const openFile = vi.fn()
    await expect(f.controller.openDiagnosticSource(f.project, tomcat.id, diagnosis.suggestions[0].id, 'bean', f.allowed, openFile)).resolves.toEqual({ ok: true })
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ path: path.join(f.folder, beanSource) }))
    await expect(f.controller.openDiagnosticSource(f.project, tomcat.id, dtd, 'config', f.allowed, openFile)).rejects.toThrow('설정 XML을 찾을 수 없습니다')
    expect(openFile).toHaveBeenCalledTimes(1)

    const setting = { resource, systemId }
    expect(await f.invoke('run-presets-save', { ...tomcat, bundledDtd: setting })).toMatchObject({ ok: false })
    expect(await f.invoke('run-preset-apply-suggestion', tomcat.id, { id: diagnosis.suggestions[0].id }))
      .toMatchObject({ ok: true, preset: { bundledDtd: setting } })
    expect(f.makeController().list(f.project).presets.find(preset => preset.id === tomcat.id).bundledDtd).toEqual(setting)
    expect(await f.invoke('run-start-order-resume', 'retry')).toMatchObject({ needsConfirm: { command: expect.stringContaining('MyBatis JAR의 DTD 사용') } })
    const retry = f.invoke('run-start-order-resume', 'retry', { confirmCustom: true })
    await vi.waitFor(() => expect(f.operations.at(-1)).toEqual(['restart', 'Tomcat', shellId]))
    await vi.waitFor(() => expect(f.list().batch?.status).toBe('waiting'))
    expect(f.list().states[tomcat.id].failedAt).toBeUndefined()
    f.emit(shellId, { type: 'data', phase: 'server', data: 'INFO Server startup in 12 milliseconds\n' })
    expect(await retry).toEqual({ ok: true })
    expect(f.operations.at(-1)?.slice(0, 2)).toEqual(['start', 'Dependent'])
    await f.invoke('run-preset-stop', tomcat.id)
  })

  it('runs an imported Maven WAR build before deploying its assembled webapp', async () => {
    let home
    const f = await fixture({ toolHomeOf: () => home, toolVersionOf: () => '8.5.100' })
    home = f.outside
    await Promise.all([mkdir(path.join(home, 'bin')), mkdir(path.join(home, 'conf')),
      mkdir(path.join(f.folder, '.run')), mkdir(path.join(f.folder, 'src/main/webapp/WEB-INF'), { recursive: true })])
    await Promise.all([
      writeFile(path.join(home, 'bin', process.platform === 'win32' ? 'catalina.bat' : 'catalina.sh'), 'fixture'),
      writeFile(path.join(home, 'conf', 'server.xml'), '<Server><Service><Connector/><Engine><Host/></Engine></Service></Server>'),
      writeFile(path.join(f.folder, 'pom.xml'), '<project><artifactId>shop</artifactId><version>1.0</version><packaging>war</packaging></project>'),
      writeFile(path.join(f.folder, '.run', 'shop.run.xml'), '<configuration name="Local" type="TomcatRunConfiguration"><deployment><artifact name="shop:war exploded"/></deployment></configuration>')
    ])
    const imported = await f.invoke('run-preset-ide-servers', '.')
    expect(imported).toMatchObject({ ok: true, servers: [{ webapp: 'target/shop-1.0', prepare: { tool: 'maven', goals: 'package' } }] })
    const { webapp, prepare } = imported.servers[0]
    const preset = await f.save('IDE WAR', { kind: 'tomcat', tomcat: 'fixture', webapp, prepare })
    await f.start(preset.id, '기동 전 빌드\nmaven package')
    const { shellId } = f.list().states[preset.id]
    const { preparation } = f.shellTasks.get(shellId)
    expect(f.list().states[preset.id].status).toBe('preparing')
    expect(preparation.command).toContain('package')
    const output = path.join(f.folder, webapp)
    await mkdir(path.join(output, 'WEB-INF/lib'), { recursive: true })
    await writeFile(path.join(output, 'WEB-INF/lib', 'app.jar'), 'fixture')
    const runtime = await preparation.finish(new AbortController().signal)
    try {
      const config = await readFile(path.join(runtime.env.CATALINA_BASE, 'conf/server.xml'), 'utf8')
      expect(config).toContain(`docBase="${output}"`)
      expect(config).not.toContain('src/main/webapp')
    } finally {
      await runtime.cleanup()
    }
  })

  it('takes workspace trust from the main-frame dialog and approves context paths without copying settings to the store', async () => {
    const f = await fixture()
    const workspace = f.outside
    const server = path.join(workspace, 'Servers', 'Tomcat-config')
    await mkdir(server, { recursive: true })
    await mkdir(path.join(f.folder, 'WebContent', 'WEB-INF'), { recursive: true })
    const reference = path.join(server, 'context.xml')
    await writeFile(reference, '<Context><Resource name="jdbc/Test" password="fixture-password"/></Context>')
    await writeFile(path.join(server, 'server.xml'), '<Server><Service><Connector port="8180"/></Service></Server>')
    const handlers = new Map()
    const pickWorkspace = vi.fn(async () => workspace)
    const pickContext = vi.fn(async () => reference)
    registerRunPresetIpc({ ipcMain: { handle: (key, handle) => handlers.set(key, handle) }, controller: f.controller,
      fromMainWindow: event => event.sender === f.event.sender, isLocked: () => f.state.locked,
      chooseWorkspaceFolder: pickWorkspace, chooseContextFile: pickContext })
    const input = { name: 'Tomcat', kind: 'tomcat', tomcat: 'tomcat-9.0.124', webapp: 'WebContent', contextXml: reference, logEncoding: 'ms949' }
    expect(await f.invoke('run-presets-save', input)).toMatchObject({ ok: false })
    expect(await handlers.get('run-preset-workspace-servers')({ ...f.event, senderFrame: {} }, f.folder)).toMatchObject({ ok: false })
    expect(pickWorkspace).not.toHaveBeenCalled()
    expect(await handlers.get('run-preset-workspace-servers')(f.event, f.folder, 'renderer-overridden path'))
      .toMatchObject({ ok: true, workspace: 'second-project', servers: [{ contextXml: reference, name: 'Tomcat', port: 8180 }] })
    expect(pickWorkspace).toHaveBeenCalledExactlyOnceWith(f.folder)
    expect(await handlers.get('run-preset-choose-context-xml')(f.event, f.folder))
      .toMatchObject({ ok: true, contextXml: reference, label: 'context.xml' })
    const { preset } = await f.invoke('run-presets-save', input)
    expect(preset).toMatchObject({ contextXml: reference, logEncoding: 'ms949' })
    expect(await readFile(f.file, 'utf8')).not.toContain('fixture-password')
    const approval = await f.invoke('run-preset-start', preset.id)
    expect(approval).toEqual({ needsConfirm: { command: expect.stringContaining(`Tomcat 컨텍스트 설정 파일\n${reference}`) } })
  })

  it('reads a Tomcat IDE file only from the main-frame file picker and leaves the preset store untouched', async () => {
    const f = await fixture()
    const config = path.join(f.outside, 'Tomcat profile.json')
    await writeFile(config, JSON.stringify({
      id: 'Workspace Tomcat', 'org.jboss.tools.rsp.server.typeId': 'org.jboss.ide.eclipse.as.server.tomcat.90',
      'server.http.port': '8180'
    }))
    const handlers = new Map()
    const chooseIdeFile = vi.fn(async () => config)
    registerRunPresetIpc({ ipcMain: { handle: (key, handle) => handlers.set(key, handle) }, controller: f.controller,
      fromMainWindow: event => event.sender === f.event.sender, isLocked: () => f.state.locked, chooseIdeFile })
    const importServers = (event, pick) => handlers.get('run-preset-ide-servers')(event, f.folder, '.', pick, config)
    expect(await importServers({ ...f.event, senderFrame: {} }, true)).toMatchObject({ ok: false })
    expect(await importServers(f.event, config)).toMatchObject({ ok: true, servers: [] })
    expect(chooseIdeFile).not.toHaveBeenCalled()
    expect(await importServers(f.event, true)).toMatchObject({ ok: true, servers: [{ name: 'Workspace Tomcat', port: 8180 }] })
    expect(chooseIdeFile).toHaveBeenCalledExactlyOnceWith(f.folder)
    expect((await f.invoke('run-presets-list')).presets).toEqual([])
  })

  it('fills the folder from the main-frame folder dialog, only with a folder inside the worktree', async () => {
    const f = await fixture()
    const api = path.join(f.folder, 'backend', 'api')
    await mkdir(api, { recursive: true })
    await mkdir(path.join(f.folder, '.git', 'hooks'), { recursive: true })
    await symlink(f.outside, path.join(f.folder, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
    const handlers = new Map()
    let chosen = null
    const pickFolder = vi.fn(async () => chosen)
    registerRunPresetIpc({ ipcMain: { handle: (key, handle) => handlers.set(key, handle) }, controller: f.controller,
      fromMainWindow: event => event.sender === f.event.sender, isLocked: () => f.state.locked, chooseProjectFolder: pickFolder })
    const choose = (relative, event = f.event) => handlers.get('run-preset-choose-folder')(event, f.folder, relative)

    expect(await choose('.', { ...f.event, senderFrame: {} })).toMatchObject({ ok: false })
    expect(pickFolder).not.toHaveBeenCalled()
    expect(await choose('backend')).toEqual({ ok: false, cancelled: true })
    // The dialog opens at the folder already typed, or at the worktree when that is not a folder inside it
    expect(pickFolder).toHaveBeenLastCalledWith(path.join(f.folder, 'backend'))
    await choose('../second-project')
    expect(pickFolder).toHaveBeenLastCalledWith(f.folder)

    chosen = api
    expect(await choose('.')).toEqual({ ok: true, relative: 'backend/api' })
    chosen = f.folder
    expect(await choose('.')).toEqual({ ok: true, relative: '.' })
    for (const outside of [f.outside, path.join(f.folder, 'linked'), path.join(f.folder, '.git', 'hooks'), path.join(f.folder, 'missing')]) {
      chosen = outside
      expect(await choose('.')).toMatchObject({ ok: false, error: expect.any(String) })
    }
  })

  it('checks names, env, relative paths and stored data', async () => {
    const f = await fixture()
    await symlink(f.outside, path.join(f.folder, 'outside'), process.platform === 'win32' ? 'junction' : 'dir')
    for (const input of [{ name: 'a'.repeat(21) }, { relative: '../second-project' }, { relative: 'outside' },
      { env: { a: 'no' } }, { env: { A: 'many\nlines' } }, { env: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`A${i}`, 'x'])) }]) {
      expect(await f.invoke('run-presets-save', { name: 'ok', kind: 'custom', command: 'node dev', ...input })).toMatchObject({ ok: false })
    }
    const preset = await f.save('web', { env: { PORT: '5431' }, confirmedHash: commandHash('npm run dev') })
    expect(preset).toMatchObject({ env: { PORT: '5431' } })
    expect(preset.hotReload).toBe('off')
    expect(preset).not.toHaveProperty('confirmedHash')
    const data = JSON.parse(await readFile(f.file, 'utf8'))
    expect(data.projects[0].presets[0]).not.toHaveProperty('confirmedHash')
    data.projects[0].presets.push({ ...preset, name: 'x'.repeat(21) })
    data.projects[0].presets[0].confirmedHash = commandHash('a different command')
    delete data.projects[0].presets[0].hotReload
    await writeFile(f.file, JSON.stringify(data))
    expect(createRunPresetStore(f.file).list(projectKey(f.folder))).toEqual([preset])
  })

  it.each(['temurin-21.0.5+11-x64', 'jbr-21.0.11+1163.125-x64', 'zulu-17.0.15-x64'])(
    'saves and reloads the managed JDK ID %s', async jdk => {
      const f = await fixture()
      const preset = await f.save('Server', { jdk })
      expect(preset).toMatchObject({ jdk })
      expect(createRunPresetStore(f.file).list(projectKey(f.folder))).toEqual([preset])
    })

  it('allows hot reload only for Spring Boot candidates and checks enhanced JDK support at launch', async () => {
    const f = await fixture()
    for (const input of [{ kind: 'custom', command: 'node dev' }, { kind: 'task', taskId: '.:node' }]) {
      expect(await f.invoke('run-presets-save', { name: 'try', hotReload: 'standard', ...input })).toMatchObject({ ok: false, error: expect.stringContaining('Spring Boot') })
    }
    await writeFile(path.join(f.folder, 'pom.xml'), '<artifactId>spring-boot-starter</artifactId>')
    const saved = await f.save('Spring', { kind: 'task', taskId: '.:maven', hotReload: 'enhanced', jdk: 'jdk-21' })
    expect(saved).toMatchObject({ hotReload: 'enhanced' })
    expect(await f.invoke('run-preset-start', saved.id)).toHaveProperty('needsConfirm')
    expect(await f.invoke('run-preset-start', saved.id, { confirmCustom: true })).toMatchObject({ ok: false, error: expect.stringContaining('HotswapAgent') })
    expect(f.operations).toEqual([])
  })

  it('reports hot reload in run_list, prepends results and lets run_wait observe the first new result', async () => {
    const f = await fixture()
    await writeFile(path.join(f.folder, 'pom.xml'), '<artifactId>spring-boot-starter</artifactId>')
    const close = vi.fn()
    const suspend = vi.fn()
    const resume = vi.fn()
    let callbacks
    const controller = f.makeController({ prepareReload: async task => ({ ...task, hotReload: { port: 57334 } }),
      startReload(config, options) { callbacks = options; expect(config.port).toBe(57334); return { close, suspend, resume } } })
    const { preset } = await controller.save(f.project, { name: 'Spring', kind: 'task', taskId: '.:maven', hotReload: 'standard' }, f.allowed)
    await controller.act(f.project, preset.id, 'start', { allowed: f.allowed, approve: () => true })
    expect(callbacks).toBeUndefined()
    f.emit('local:1', { type: 'launched', pid: 13, env: { Path: 'JDK' } })
    expect(callbacks).toMatchObject({ pid: 13, env: { Path: 'JDK' } })
    expect(callbacks.running()).toBe(false)
    f.emit('local:1', { type: 'data', data: 'INFO Started Spring in 1.2 seconds\r\n' })
    expect(callbacks.running()).toBe(true)
    const read = (operation, fields) => controller.agentTool('agent-1', { method: `run-${operation}`, name: 'Spring', ...fields }, f.allowed)
    callbacks.onState({ status: 'applied', classes: 1, at: 101 })
    const wait = read('wait', { seconds: 2, until: 'reload' })
    const failure = { status: 'compileError', at: 102, reason: 'javac 컴파일에 실패했습니다. token=fixture-reload-marker' }
    callbacks.onState({ status: 'compiling', at: 102 })
    callbacks.onState(failure, ['Example.java:1: error: Missing symbol'])
    callbacks.onState({ status: 'applied', classes: 2, at: 103 })
    expect(await wait).toMatchObject({ result: 'compileError', status: 'running',
      reload: { ...failure, reason: 'javac 컴파일에 실패했습니다. token=****' } })
    const listed = await read('list')
    expect(listed.presets[0]).toMatchObject({ status: 'running', port: null, errors: 1, reload: { status: 'applied', classes: 2 } })
    expect(JSON.stringify(listed)).not.toContain('57334')
    const recent = await read('log', { lines: 2 })
    expect(recent.lines).toEqual([expect.stringContaining('바로 반영됨 · 클래스 2개'), expect.stringContaining('token=****')])
    const { groups } = await read('log', { errors: true })
    expect(groups.at(-1).lines).toEqual(['ERROR javac 컴파일에 실패했습니다. token=****', 'Example.java:1: error: Missing symbol'])
    expect(JSON.stringify(f.sendState.mock.calls)).not.toContain('57334')
    f.state.locked = true
    controller.suspendReloads()
    expect(suspend).toHaveBeenCalledTimes(1)
    expect(close).not.toHaveBeenCalled()
    f.state.locked = false
    controller.resumeReloads()
    expect(resume).toHaveBeenCalledTimes(1)
    await controller.act(f.project, preset.id, 'stop', { allowed: f.allowed })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('confirms the exact command from the main frame and restarts in one shell', async () => {
    const f = await fixture()
    const saved = await f.save('web', { jdk: 'jdk-21', env: { PORT: '26789' } })
    const { id } = saved
    const unauthorized = await f.handlers.get('run-preset-start')({ ...f.event, senderFrame: {} }, f.folder, id)
    expect(unauthorized.ok).toBe(false)
    const options = '\n\nJDK\njdk-21\n\n환경 변수 이름\nPORT'
    expect(await f.invoke('run-preset-start', id, { confirmCustom: true })).toEqual({ needsConfirm: { command: 'npm run dev' + options } })
    const changed = await f.save('web', { ...saved, command: 'node dev.js' })
    expect(await f.invoke('run-preset-start', id, { confirmCustom: true })).toEqual({ needsConfirm: { command: 'node dev.js' + options } })
    expect(f.operations).toEqual([])
    expect(await f.invoke('run-preset-start', id, { confirmCustom: true })).toEqual({ ok: true })
    const shellId = f.list().states[id].shellId
    expect(f.shellTasks.get(shellId)).toMatchObject({ env: { PORT: '26789' }, javaHome: f.outside })
    expect(await f.invoke('run-preset-restart', id)).toEqual({ ok: true })
    expect(f.operations).toEqual([['start', 'web', shellId], ['restart', 'web', shellId]])
    expect(f.notifyCrash).not.toHaveBeenCalled()
    expect(f.sendState).toHaveBeenLastCalledWith(expect.objectContaining({ id, state: expect.objectContaining({ shellId, status: 'starting' }) }))
    expect(createRunPresetStore(f.file).list(projectKey(f.folder))[0].confirmedHash).toBe(presetApproval(changed).hash)
  })

  it('checks shell binding, project, lock, per-preset control and the user stop window', async () => {
    const f = await fixture()
    const web = await f.save('web')
    const privatePreset = await f.save('private', { agentControl: false })
    expect(await f.agent('list')).toMatchObject({ presets: [{ name: 'web' }, { name: 'private', agentControl: false }] })
    await expect(f.agent('start', 'private')).rejects.toThrow('꺼져')
    await expect(f.agent('restart', 'private')).rejects.toThrow('꺼져')
    await expect(f.agent('stop', 'private')).rejects.toThrow('꺼져')
    expect(await f.agent('wait', 'private')).toEqual({ result: 'idle', status: 'idle' })
    await f.start(privatePreset.id)
    const privateShell = f.list().states[privatePreset.id].shellId
    f.emit(privateShell, { type: 'data', data: 'VITE v5 ready in 11 ms\nERROR compile failed\n' })
    expect(await f.agent('wait', 'private')).toEqual({ result: 'ready', status: 'running' })
    expect(await f.agent('log', 'private', { errors: true })).toEqual({ groups: [{ at: 100, lines: ['ERROR compile failed'] }], suggestions: [], proposals: [] })
    await expect(f.agent('start', 'web')).rejects.toThrow('사용자가')
    await expect(f.agent('wait', 'web', { until: 'reload' })).rejects.toThrow('바로 반영이 꺼져')
    f.state.bound = false
    await expect(f.agent('list')).rejects.toThrow('작업 폴더')
    f.state.bound = true
    f.state.cwd = f.outside
    await expect(f.agent('start', 'web')).rejects.toThrow('찾을 수 없습니다')
    f.state.cwd = f.subfolder
    await f.start(web.id)
    const shellId = f.list().states[web.id].shellId
    const waiting = f.agent('wait', 'web', { seconds: 2 })
    f.emit(shellId, { type: 'data', data: 'VITE v5 ready in 11 ms\r\n  Local: http://localhost:26789/\r\n' })
    expect(await waiting).toMatchObject({ result: 'ready', status: 'running' })
    await f.invoke('run-preset-stop', web.id)
    await expect(f.agent('restart', 'web')).rejects.toThrow('방금 중지')
    f.state.now += 30_000
    expect(await f.agent('start', 'web')).toEqual({ ok: true })
    expect(f.list().states[web.id].lastAction).toMatchObject({ by: 'agent-1', action: 'start' })
    f.state.locked = true
    await expect(f.agent('log', 'web')).rejects.toThrow('잠금')
    expect(await f.invoke('run-preset-stop', web.id)).toMatchObject({ ok: false })
  })

  it('keeps every agent run operation inside the verified project when the displayed folder differs', async () => {
    const f = await fixture()
    await f.save('accessible')
    const inOtherProject = (channel, ...args) => f.handlers.get(channel)(f.event, f.outside, ...args)
    const { preset: privatePreset } = await inOtherProject('run-presets-save', { name: 'other', kind: 'custom', command: 'npm run dev' })
    expect(await inOtherProject('run-preset-start', privatePreset.id)).toHaveProperty('needsConfirm')
    expect(await inOtherProject('run-preset-start', privatePreset.id, { confirmCustom: true })).toEqual({ ok: true })
    const shellId = f.operations[0][2]
    f.emit(shellId, { type: 'data', data: 'ERROR private worktree output\n' })
    f.state.displayCwd = f.outside

    const list = await f.agent('list')
    expect(list.presets.map(item => item.name)).toEqual(['accessible'])
    for (const operation of ['log', 'start', 'restart', 'stop', 'wait', 'propose']) {
      await expect(f.agent(operation, 'other', { errors: true, suggestion: 'a'.repeat(64), note: 'Fixture' }))
        .rejects.toThrow('실행 구성을 찾을 수 없습니다')
    }
    expect(f.operations).toHaveLength(1)
    f.state.cwd = null
    await expect(f.agent('list')).rejects.toThrow('작업 폴더')
    if (process.platform === 'win32') {
      f.state.cwd = path.join(path.dirname(f.file), 'no-preset')
      await mkdir(f.state.cwd)
      expect(await f.agent('list')).toEqual({ presets: [], message: expect.stringContaining('no-preset에서 열렸습니다') })
      await expect(f.agent('log', 'other')).rejects.toThrow('새 로컬 셸을 열어 주세요')
    }
  })

  it('hashes execution scope and options while keeping log encoding and environment order outside the approval', () => {
    const id = 'a1a729f9-0e10-4f7e-b510-8affbe1b2655'
    const common = { name: '시험', kind: 'task', taskId: '.:maven', env: { PORT: '5000', TOKEN: 'fixture-secret' } }
    const approval = input => presetApproval(validatePreset(input, id))
    const original = approval(common)
    expect(original.command).toContain('TOKEN')
    expect(original.command).not.toContain('fixture-secret')
    expect(approval({ ...common, logEncoding: 'ms949', env: { TOKEN: 'fixture-secret', PORT: '5000' } }).hash).toBe(original.hash)
    for (const change of [{ relative: 'backend' }, { jdk: 'jdk-21' }, { hotReload: 'standard' }, { env: { ...common.env, TOKEN: 'changed' } }]) {
      expect(approval({ ...common, ...change }).hash).not.toBe(original.hash)
    }
    const tomcat = { ...common, kind: 'tomcat', tomcat: 'tomcat-9.0.99', webapp: 'WebContent', contextPath: '/app', port: 8080 }
    for (const change of [{ tomcat: 'tomcat-10.1.2' }, { webapp: 'other' }, { contextPath: '/other' }, { port: 8081 }]) {
      expect(approval({ ...tomcat, ...change }).hash).not.toBe(approval(tomcat).hash)
    }
  })

  it('requires fresh approval after migration or an environment value change with the same summary', async () => {
    const f = await fixture()
    const saved = await f.save('web', { env: { TOKEN: 'first-fixture' } })
    const data = JSON.parse(await readFile(f.file, 'utf8'))
    data.projects[0].presets[0].confirmedHash = commandHash(saved.command)
    await writeFile(f.file, JSON.stringify(data))
    expect(createRunPresetStore(f.file).list(f.project.key)[0].confirmedHash).toBeUndefined()

    const question = await f.invoke('run-preset-start', saved.id)
    expect(question.needsConfirm.command).toContain('TOKEN')
    expect(question.needsConfirm.command).not.toContain('first-fixture')
    await f.save('web', { ...saved, env: { TOKEN: 'second-fixture' } })
    expect(await f.invoke('run-preset-start', saved.id, { confirmCustom: true })).toEqual(question)
    expect(f.operations).toHaveLength(0)
    expect(await f.invoke('run-preset-start', saved.id, { confirmCustom: true })).toEqual({ ok: true })
  })

  it('confirms a batch before starting, follows its order and waits for the previous preset', async () => {
    const f = await fixture()
    const front = await f.save('front', { command: 'node front.js', waitReady: true })
    const back = await f.save('back', { command: 'node back.js' })
    await f.save('manual', { inAll: false })
    expect(await f.invoke('run-presets-reorder', [back.id, front.id, f.list().presets[2].id])).toEqual({ ok: true })
    expect(await f.invoke('run-preset-start-all')).toEqual({ needsConfirm: { command: 'node back.js' } })
    expect(await f.invoke('run-preset-start-all', { confirmCustom: true })).toEqual({ needsConfirm: { command: 'node front.js' } })
    expect(f.operations).toEqual([])
    const batch = f.invoke('run-preset-start-all', { confirmCustom: true })
    await vi.waitFor(() => expect(f.operations).toEqual([['start', 'back', 'local:1']]))
    f.emit('local:1', { type: 'data', data: 'VITE v5 ready in 10 ms\n' })
    expect(await batch).toEqual({ ok: true })
    expect(f.operations.map(([, name]) => name)).toEqual(['back', 'front'])
  })

  it('requires a fresh install confirmation and denies dependency installation to an agent', async () => {
    const f = await fixture()
    await writeFile(path.join(f.folder, 'package.json'), JSON.stringify({ scripts: { dev: 'node server.js' } }))
    const { candidates } = await f.invoke('run-presets-candidates', '.')
    const saved = await f.save('web', { kind: 'task', taskId: candidates[0].taskId })
    const install = process.platform === 'win32' ? 'npm.cmd install' : 'npm install'
    await expect(f.agent('start', 'web')).rejects.toThrow('사용자가')
    expect(await f.invoke('run-preset-start', saved.id, { confirmInstall: true })).toHaveProperty('needsConfirm')
    expect(await f.invoke('run-preset-start', saved.id, { confirmCustom: true })).toEqual({ needsInstall: { command: install } })
    await expect(f.agent('start', 'web')).rejects.toThrow('의존성 설치가 필요합니다')
    expect(await f.invoke('run-preset-start', saved.id, { confirmInstall: true })).toEqual({ ok: true })
    expect(f.shellTasks.get('local:1').installCommand).toBe(install)
    expect(await f.invoke('run-preset-restart', saved.id, { confirmInstall: true })).toEqual({ needsInstall: { command: install } })
    expect(f.operations).toHaveLength(1)
    await mkdir(path.join(f.folder, 'node_modules'))
    expect(await f.invoke('run-preset-restart', saved.id)).toEqual({ ok: true })
    expect(f.shellTasks.get('local:1').installCommand).toBeUndefined()
  })

  it('delivers clean crash details only to a same-project agent and honors notify', async () => {
    const f = await fixture()
    const { id } = await f.save('web')
    await f.start(id)
    f.emit('local:1', { type: 'data', data: '\x1b[31mERROR failed password=fixture-log-marker\x1b[0m\r\n    at fixture (main.js:1:2)\r\n' })
    f.emit('local:1', { type: 'exit', exitCode: 1 })
    f.emit('local:1', { type: 'exit', exitCode: 1 })
    expect(f.notifyCrash).toHaveBeenCalledExactlyOnceWith('project', 'web')
    expect(f.list().states[id]).toMatchObject({ status: 'crashed', exitCode: 1, errors: 1, failureReason: 'failed password=****' })
    const lines = ['ERROR failed password=****', '    at fixture (main.js:1:2)']
    expect(await f.agent('log', 'web', { lines: 2 })).toEqual({ lines })
    expect(await f.invoke('run-preset-errors', id)).toEqual({ groups: [{ at: 100, lines }] })
    const { text, token } = await f.invoke('run-preset-send-preview', id, '확인 부탁합니다 secret=fixture-note-marker')
    expect(text).toContain(`${lines.join('\n')}\n\n확인 부탁합니다 secret=****`)
    expect(await f.invoke('run-preset-send', id, 'agent-1', token)).toEqual({ ok: true })
    expect(f.sendAsUser.mock.calls[0][0]).toEqual({ to: 'agent-1', text })
    f.state.cwd = f.outside
    const outsider = await f.invoke('run-preset-send-preview', id)
    expect(await f.invoke('run-preset-send', id, 'agent-1', outsider.token)).toMatchObject({ ok: false })
    expect(f.sendAsUser).toHaveBeenCalledTimes(1)
    const silent = await f.save('quiet', { notify: false })
    await f.start(silent.id)
    f.emit('local:2', { type: 'exit', exitCode: 1 })
    expect(f.notifyCrash).toHaveBeenCalledTimes(1)
    expect(f.list().states[silent.id].failureReason).toBe('종료 코드 1만 확인됩니다. 로그를 확인해 주세요.')
    expect(await f.invoke('run-preset-restart', silent.id)).toEqual({ ok: true })
    expect(f.list().states[silent.id].failureReason).toBeUndefined()
  })

  it('previews the exact body from the main frame and keeps it when the run changes before sending', async () => {
    const f = await fixture()
    const { id } = await f.save('web', { relative: 'sub' })
    await f.start(id)
    f.emit('local:1', { type: 'data', data: `ERROR failure ${'x'.repeat(1500)}\n${'    at fixture (src/very-long-fixture-name/main.js:1:2)\n'.repeat(80)}` })
    f.emit('local:1', { type: 'exit', exitCode: 2 })
    const preview = (event = f.event, note) => f.handlers.get('run-preset-send-preview')(event, f.folder, id, note)
    await expect(preview({ ...f.event, senderFrame: {} })).resolves.toMatchObject({ ok: false })
    f.state.locked = true
    await expect(preview()).resolves.toMatchObject({ ok: false })
    f.state.locked = false
    const note = 'n'.repeat(4000)
    const { text, token } = await preview(f.event, note)
    expect(text).toMatch(/^web\n폴더 sub\/\n실행 방식 직접 입력\n종료 코드 2\n\nERROR failure/)
    expect(text).not.toContain(f.folder)
    expect(text).toHaveLength(8000)
    expect(text.endsWith(`\n\n${note}`)).toBe(true)
    expect(await f.invoke('run-preset-send', id, 'agent-1')).toMatchObject({ ok: false })
    expect(await f.invoke('run-preset-send', id, 'agent-1', 'other-token')).toMatchObject({ ok: false })
    expect(await f.invokeCheckout('run-preset-send', id, 'agent-1', token)).toMatchObject({ ok: false })
    const other = await f.save('other')
    expect(await f.invoke('run-preset-send', other.id, 'agent-1', token)).toMatchObject({ ok: false })
    const previousFrame = f.event.sender.mainFrame
    const newFrame = {}
    f.event.sender.mainFrame = newFrame
    const send = f.handlers.get('run-preset-send')
    expect(await send({ ...f.event, senderFrame: newFrame }, f.folder, id, 'agent-1', token)).toMatchObject({ ok: false })
    f.event.sender.mainFrame = previousFrame
    expect(f.sendAsUser).not.toHaveBeenCalled()
    expect(await f.invoke('run-preset-restart', id)).toEqual({ ok: true })
    const sends = await Promise.all([1, 2].map(() => f.invoke('run-preset-send', id, 'agent-1', token)))
    expect(sends.filter(result => result.ok)).toEqual([{ ok: true }])
    expect(f.sendAsUser).toHaveBeenCalledExactlyOnceWith({ to: 'agent-1', text })
    const fresh = await preview(f.event, '  ')
    expect(fresh.text).not.toContain('ERROR failure')
    f.ipc.clearConfirmations()
    expect(await f.invoke('run-preset-send', id, 'agent-1', fresh.token)).toMatchObject({ ok: false })
  })

  it('resolves the primary project and current worktree separately in a real Git repository', async () => {
    const f = await fixture()
    const linked = path.join(base, 'linked-checkout')
    const git = (...args) => execFileSync('git', args, { cwd: f.folder, stdio: 'pipe', windowsHide: true })
    git('init')
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'Fixture')
    git('worktree', 'add', '--detach', linked)
    const nested = path.join(linked, 'nested')
    await mkdir(nested)
    expect(await resolveProject(nested)).toMatchObject({ root: f.folder, key: pathKey(f.folder), worktree: await realDirectory(linked), worktreeKey: pathKey(await realDirectory(linked)) })
  })

  it('shares presets across worktrees and keeps user and agent actions within their worktree', async () => {
    const f = await fixture()
    const preset = await f.save('web', { relative: 'sub' })
    const { id } = preset
    await f.start(id)
    const other = await f.invokeCheckout('run-presets-list')
    expect(other).toMatchObject({ projectKey: pathKey(f.folder), worktreeKey: pathKey(f.checkout), presets: [preset],
      states: { [id]: { status: 'idle', errors: 0 } } })
    expect(f.shellTasks.get('local:1').cwd).toBe(f.subfolder)
    f.state.cwd = f.checkoutSubfolder
    expect((await f.agent('list')).presets[0].status).toBe('idle')
    expect(await f.agent('start', 'web')).toEqual({ ok: true })
    expect(f.shellTasks.get('local:2').cwd).toBe(f.checkoutSubfolder)
    expect(f.sendState).toHaveBeenLastCalledWith({ projectKey: pathKey(f.folder), worktreeKey: pathKey(f.checkout), id,
      state: expect.objectContaining({ shellId: 'local:2', lastAction: { by: 'agent-1', action: 'start', at: 100 } }), firstAgentAction: true })
    f.emit('local:2', { type: 'data', data: 'ERROR in other checkout\n' })
    expect(await f.invoke('run-preset-errors', id)).toEqual({ groups: [] })
    expect(await f.agent('log', 'web', { lines: 1 })).toEqual({ lines: ['ERROR in other checkout'] })
    expect(await f.invoke('run-preset-stop-all')).toEqual({ ok: true })
    expect(f.list().states[id].status).toBe('stopped')
    expect((await f.invokeCheckout('run-presets-list')).states[id]).toMatchObject({ status: 'starting', shellId: 'local:2' })
    await expect(f.agent('restart', 'web')).resolves.toEqual({ ok: true })
    expect(f.operations.at(-1)).toEqual(['restart', 'web', 'local:2'])
    expect(await f.invoke('run-presets-delete', id)).toMatchObject({ ok: false })
  })

  it('persists the first agent start or restart notice once per preset across worktrees and app reloads', async () => {
    const f = await fixture()
    const preset = await f.save('web', { agentActionNotified: true })
    await f.start(preset.id)
    expect(f.sendState.mock.calls.some(([event]) => event.firstAgentAction)).toBe(false)
    await f.agent('restart', 'web')
    f.state.cwd = f.checkoutSubfolder
    await f.agent('start', 'web')
    const notices = () => f.sendState.mock.calls.map(([event]) => event).filter(event => event.firstAgentAction)
    expect(notices()).toEqual([expect.objectContaining({ worktreeKey: pathKey(f.folder), state: expect.objectContaining({ lastAction: expect.objectContaining({ action: 'restart' }) }) })])
    await f.save('web', preset)
    expect(createRunPresetStore(f.file).list(projectKey(f.folder))[0].agentActionNotified).toBe(true)
    expect(f.list().presets[0]).not.toHaveProperty('agentActionNotified')
    await f.makeController().agentTool('agent-1', { method: 'run-start', name: 'web' }, f.allowed)
    expect(notices()).toHaveLength(1)
  })

  it('resolves each task against the package manifest in the selected checkout', async () => {
    const f = await fixture()
    await Promise.all([writeFile(path.join(f.folder, 'package.json'), JSON.stringify({ scripts: { dev: 'node dev.js' } })),
      writeFile(path.join(f.checkout, 'package.json'), JSON.stringify({ scripts: { serve: 'node serve.js' } })),
      mkdir(path.join(f.folder, 'node_modules')), mkdir(path.join(f.checkout, 'node_modules'))])
    const { candidates } = await f.invoke('run-presets-candidates', '.')
    const saved = await f.save('web', { kind: 'task', taskId: candidates[0].taskId })
    await f.start(saved.id, '기동 후보\n.:node')
    expect(await f.invokeCheckout('run-preset-start', saved.id)).toEqual({ ok: true })
    expect(f.shellTasks.get('local:1')).toMatchObject({ cwd: f.folder, command: expect.stringMatching(/ run dev$/) })
    expect(f.shellTasks.get('local:2')).toMatchObject({ cwd: f.checkout, command: expect.stringMatching(/ run serve$/) })
  })

  it('waits for a launch already in progress before stopping it', async () => {
    const f = await fixture()
    const preset = await f.save('web')
    const entered = Promise.withResolvers()
    const resume = Promise.withResolvers()
    f.state.beforeOpen = () => { entered.resolve(); return resume.promise }
    await f.invoke('run-preset-start', preset.id)
    const starting = f.invoke('run-preset-start', preset.id, { confirmCustom: true })
    await entered.promise
    const stopping = f.controller.stopAll(f.project, f.allowed)
    expect(f.operations).toEqual([])
    resume.resolve()
    expect(await starting).toEqual({ ok: true })
    expect(await stopping).toEqual({ ok: true })
    expect(f.operations.map(([action]) => action)).toEqual(['start', 'stop'])
    expect(f.list().states[preset.id]).toMatchObject({ status: 'stopped', lastAction: { action: 'stop', by: 'user' } })
  })

  it('reports a transition still busy after the 10 second stop-all budget', async () => {
    const f = await fixture()
    const preset = await f.save('web')
    const entered = Promise.withResolvers()
    const resume = Promise.withResolvers()
    f.state.beforeOpen = () => { entered.resolve(); return resume.promise }
    await f.invoke('run-preset-start', preset.id)
    const starting = f.invoke('run-preset-start', preset.id, { confirmCustom: true })
    await entered.promise
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let settled = false
    const stopping = f.controller.stopAll(f.project, f.allowed).catch(error => { settled = true; return error.message })
    await vi.advanceTimersByTimeAsync(9999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await stopping).toContain('10초')
    resume.resolve()
    await starting
    await vi.waitFor(() => expect(f.list().states[preset.id]).toMatchObject({ status: 'stopped' }))
  })

  it.each(['백엔드', '웹앱', 'Vite', '서버2', '서버3'])('matches the renderer subject particle for %s', name => {
    expect(withSubject(name)).toBe(rendererSubject(name))
  })
})
