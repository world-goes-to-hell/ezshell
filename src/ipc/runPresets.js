const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { stat } = require('node:fs/promises')
const { inspectLocalProject } = require('./localProjects.js')
const { inspectDevelopmentTasks, prepareDevelopmentTask } = require('./localDevelopmentTasks.js')
const { sameOrInside, resolveInsideRoot } = require('../localFiles/roots.js')
const { createDevelopmentErrors, MAX_LOG_LINES } = require('./developmentErrors.js')
const { describeRunFailure } = require('./runDiagnosis.js')
const { redactRunSecrets, redactRunOutput } = require('./runSecrets.js')
const { usesMaven, mavenFields, diagnosisContext, presetSuggestions, suggestedMavenFields, wrapperMavenVersion } = require('./runSuggestions.js')
const { prepareMavenRun } = require('./runMaven.js')
const { removeMavenSettings } = require('../runtimes/mavenSettings.js')
const { inspectMavenPin, exportMavenPin, mavenExportDestination, deleteMavenPin, cleanMavenPinRuns } = require('../runtimes/mavenPin.js')
const { selectMavenJdk } = require('../runtimes/mavenJdk.js')
const { allowedJar, searchMavenJarFiles } = require('../runtimes/jarSearch.js')
const { tomcatInvocation, findJarCandidates, jarSuggestion, mcpJarSuggestion, selectedJarReferences, STALE_JAR } = require('./runJarSuggestions.js')
const { MAX_PROPOSALS, STALE_PROPOSAL, prepareProposal, proposalStillCurrent, approvedProposalStatus, pendingProposals, agentProposals } = require('./runProposals.js')
const { prepareHotReload, prepareTomcatReload, javaRunWithOptions, startHotReload, reloadLog, RESULTS: RELOAD_RESULTS } = require('./hotReload.js')
const { planTomcat, stageTomcat, webDirectory, antTargets, webappCandidates, validContextPath, vmOptionTokens, workspaceVmArguments, tomcatJars, bundledTomcatDtd } = require('./tomcatRun.js')
const { createWorkspaceAccess, workspaceServers } = require('./workspaceServers.js')
const { importTomcatIde, inspectMavenRepository } = require('./tomcatIdeImport.js')
const { importSpringLaunches } = require('./springIdeImport.js')
const { javaVersionProbe, javaLogOptions } = require('./developmentEncoding.js')
const { loadEclipseProject } = require('./eclipseProject.js')
const { buildEclipse } = require('./eclipseBuild.js')
const { makeTomcatSetup, chooseTomcatSetupJdk, tomcatSetupFolder } = require('./runTomcatSetup.js')
const { createRunPresetStore, validatePreset, presetName, presetRelative, publicPreset, presetApproval, projectKey, realDirectory, directoryInProject, isSpringBootTask } = require('./runPresetStore.js')
const { createRunBundleStore } = require('./runBundleStore.js')
const { protectScratchOwner, reapRunScratch } = require('./runScratch.js')
const { describeHandover, handedRun, adoptedTask } = require('./runHandover.js')
const { validateStartOrder, selectStartStages, stopStages, runStartStages, legacyStartOrder,
  runHealthTarget, createRunHealthMonitor } = require('./runStartOrder.js')

const USER = 'user'
const USER_STOP_MS = 30_000
const STOP_ALL_TRANSITION_MS = 10_000
const MAX_ACTIONS = 20
const MAX_RELOAD_RESULTS = 10
const MAX_SEND_NOTE = 4000
const MAX_SEND_BODY = 8000 - MAX_SEND_NOTE - '\n\n'.length
const MAX_SEND_PREVIEWS = 20
const MAX_SETUP_PROPOSALS = 50
const STALE_SETUP = 'Tomcat 실행 구성 제안을 다시 확인해 주세요.'
const MISSING_PREVIEW = '보낼 내용의 미리보기를 다시 열어 주세요.'
const ACTIVE = new Set(['preparing', 'starting', 'running'])
const NOT_ALLOWED = '잠금 해제 후 본창에서 이용할 수 있습니다.'
const MISSING = '실행 구성을 찾을 수 없습니다.'
const MOVED = '실행 구성이 바뀌었습니다. 다시 선택해 주세요.'
const idle = () => ({ status: 'idle', errors: 0 })
const optionsForTask = { includeSource: false, rootOnly: true, allowPendingInstall: true }
const failure = error => ({ ok: false, error: error?.code || typeof error?.message !== 'string'
  ? '실행 구성을 처리하지 못했습니다.' : redactRunSecrets(error.message) })
const noApproval = () => false
const runKey = (project, id) => `${project.worktreeKey}\0${id}`

function hudRunKind(state) {
  if (state.status === 'stopped' || state.status === 'idle') return null
  if (state.status === 'crashed' || state.failedAt) return 'failed'
  if (state.status === 'running') return state.unresponsive ? 'unresponsive' : 'running'
  return 'starting'
}
const WINDOWS_RUN_FOLDER = 'run_*는 셸을 연 폴더 기준입니다. 다른 워크트리는 해당 폴더에서 새 로컬 셸을 열어 주세요.'
const runFolderHint = cwd => `이 셸은 ${path.basename(cwd) || path.parse(cwd).root}에서 열렸습니다. ${WINDOWS_RUN_FOLDER}`

// Same rule as the window's hasFinalConsonant (lib/runPresets.ts): a Hangul syllable by its own final
// consonant, a digit as it is read (영·일·삼·육·칠·팔 have one), anything else shows both particles
function withSubject(name) {
  const last = name.trim().slice(-1)
  const code = last.charCodeAt(0) - 0xac00
  const final = code >= 0 && code <= 11171 ? code % 28 !== 0 : /[0-9]/.test(last) ? '013678'.includes(last) : null
  return name + (final === null ? '이(가)' : final ? '이' : '가')
}

function portOf(address) {
  if (!address) return null
  const url = new URL(address)
  return url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80
}

function recentErrorGroups(logs, limit = MAX_LOG_LINES) {
  const groups = logs.groups()
  let count = 0
  let i = groups.length
  while (i > 0 && count + groups[i - 1].lines.length <= limit) count += groups[--i].lines.length
  return groups.slice(i)
}

class RunConfirmation extends Error {
  constructor(type, id, command, cwd, binding) {
    super('실행 카드에서 확인한 뒤 실행해 주세요.')
    this.type = type
    this.command = command
    this.key = JSON.stringify([id, command, cwd, binding])
  }
}

// Nothing at the chosen folder: the ways found one folder down, each with the folder to pick
async function nestedCandidates(worktree, cwd) {
  const found = await inspectDevelopmentTasks(cwd).catch(() => null)
  const base = path.relative(worktree, cwd)
  return (found?.tasks ?? []).flatMap(({ id, name, command, relative, includeSource }) => {
    // A folder sparse checkout left out is not on disk, so a saved preset could not use it
    if (includeSource || relative === '.') return []
    try { return [{ relative: presetRelative(path.join(base, relative)), taskId: `.${id.slice(relative.length)}`, name, command }] }
    catch { return [] }
  })
}

async function resolveProject(folder) {
  const cwd = await realDirectory(folder)
  if (cwd.split(/[\\/]/).some(part => part.toLowerCase() === '.git')) throw new Error('프로젝트 폴더를 선택해 주세요.')
  const { repo } = await inspectLocalProject(cwd)
  const checkout = repo?.worktrees.some(tree => projectKey(tree.path) === projectKey(repo.root)) && await realDirectory(repo.root)
  const gitWorktree = Boolean(checkout && sameOrInside(checkout, cwd))
  const worktree = gitWorktree ? checkout : cwd
  const root = gitWorktree ? await realDirectory(repo.worktrees[0].path) : worktree
  return { root, key: projectKey(root), worktree, worktreeKey: projectKey(worktree), cwd, gitWorktree }
}

function createRunPresets({ store, file, getShells, getAgent, isLocked, javaHomeOf = () => null, listJdks = () => [], listTools = () => [],
  toolHomeOf = () => null, toolHomeFor = () => null, toolVersionOf = () => null,
  enhancedJvmArgs = () => null, userData = file && path.dirname(file), prepareReload = prepareHotReload, startReload = startHotReload,
  sendState = () => {}, onHudRunsChanged = () => {}, notifyCrash = () => {}, sendAsUser, now = Date.now, projectOf = resolveProject,
  prepareTask = prepareDevelopmentTask, jarHome, bundleStore, probeHealth,
  // Scratch of runs handed over by the app before an update (runScratch.js)
  protectScratch = protectScratchOwner, reapScratch = () => reapRunScratch(userData) }) {
  store ??= createRunPresetStore(file)
  // Run bundles (part 3) are kept apart from the presets: saving a preset or the start order never drops them
  bundleStore ??= createRunBundleStore(userData && path.join(userData, 'run-bundles.json'))
  const workspaceAccess = createWorkspaceAccess(userData && path.join(userData, 'run-workspace-folders.json'))
  const javaVersion = javaVersionProbe()
  const mavenOptions = { userData, listJdks, javaHomeOf, javaVersion }
  const setupOptions = { listJdks, javaHomeOf, listTools, toolHomeOf, toolHomeFor, toolVersionOf }
  const setups = new Map()
  const runs = new Map()
  const byShell = new Map()
  const batches = new Map()
  const stoppingAll = new Map()
  let reloadSequence = 0
  const getRun = (project, id) => runs.get(runKey(project, id))
  const orderOf = project => store.startOrder?.(project.key) ?? legacyStartOrder(store.list(project.key))
  const health = createRunHealthMonitor({ now, probe: probeHealth,
    onChange: (run, unresponsive) => update(run, { unresponsive }) })
  const startupFailed = run => run?.state.failedAt === 'startup' && ACTIVE.has(run.state.status)
  const failedRun = run => startupFailed(run) || run?.state.status === 'crashed' ||
    (!run?.intentionalExit && Number.isInteger(run?.state.exitCode) && run.state.exitCode !== 0)

  function find(project, id) {
    const preset = store.list(project.key).find(item => item.id === id)
    if (!preset) throw new Error(MISSING)
    return preset
  }

  function runFor(project, id) {
    let run = getRun(project, id)
    if (!run) {
      run = { id, project, state: idle(), actions: [], reloadResults: [], waiters: new Set(), logs: createDevelopmentErrors(now) }
      runs.set(runKey(project, id), run)
    }
    return run
  }

  function refreshHealthTarget(run, next, order) {
    const gate = next.status === 'running'
      ? (order ?? orderOf(run.project)).stages.find(stage => stage.ids.includes(run.id))?.gate : undefined
    return health.setTarget(run, runHealthTarget(gate, next.address))
  }

  function refreshProjectHealth(project) {
    const order = orderOf(project)
    for (const run of runs.values()) {
      if (run.project.key === project.key && refreshHealthTarget(run, run.state, order)) update(run, { unresponsive: undefined })
    }
  }

  function update(run, patch, firstAgentAction = false) {
    if (Object.entries(patch).every(([key, value]) => run.state[key] === value)) return
    const next = { ...run.state, ...patch }
    if ((next.status !== run.state.status || next.address !== run.state.address) && refreshHealthTarget(run, next)) {
      next.unresponsive = undefined
    }
    const hudChanged = hudRunKind(run.state) !== hudRunKind(next)
    run.state = next
    for (const settle of run.waiters) settle()
    if (!isLocked()) sendState({ projectKey: run.project.key, worktreeKey: run.project.worktreeKey,
      id: run.id, state: run.state, ...(firstAgentAction && { firstAgentAction: true }) })
    if (hudChanged && !isLocked()) onHudRunsChanged()
  }

  function publishProposals(run, proposals) {
    run.proposals = proposals
    update(run, { proposals: pendingProposals(proposals) })
  }

  function changeProposalStatuses(run, statusOf) {
    if (!run?.proposals?.some(item => item.status === 'pending')) return
    const updated = run.proposals.map(item => {
      const status = item.status === 'pending' ? statusOf(item) : item.status
      return status === item.status ? item : { ...item, status }
    })
    if (updated.some((item, index) => item !== run.proposals[index])) publishProposals(run, updated)
  }

  function expireProposals(run, preset, suggestions) {
    if (run?.proposals?.some(item => item.status === 'pending')) {
      const current = suggestions ?? presetSuggestions(preset, run)
      changeProposalStatuses(run, item => proposalStillCurrent(item, preset, run, current) ? 'pending' : 'dismissed')
    }
  }

  function record(run, by, action) {
    const lastAction = { by, action, at: now() }
    if (by === USER && action === 'stop') run.userStoppedAt = lastAction.at
    run.actions.push(lastAction)
    if (run.actions.length > MAX_ACTIONS) run.actions.shift()
    let firstAgentAction = false
    if (by !== USER && action !== 'stop' && !isLocked()) {
      try { firstAgentAction = store.markAgentAction(run.project.root, run.id) }
      catch { console.warn('[run presets] 첫 에이전트 조작을 저장하지 못했습니다.') }
    }
    update(run, { lastAction }, firstAgentAction)
  }

  function updateLogs(run) {
    const { address, readyAt, errors, startupFailed } = run.logs.state()
    if (startupFailed) {
      const failureReason = describeRunFailure({ groups: run.logs.groups(), lines: run.logs.lines(), maven: false, tomcatStartup: true })
      update(run, { failedAt: 'startup', failureReason, address: undefined, readyAt: undefined, errors })
      return
    }
    update(run, { address: readyAt === undefined ? undefined : run.expectedUrl ?? address, readyAt, errors,
      ...(readyAt !== undefined && run.state.status === 'starting' ? { status: 'running' } : {}) })
  }

  function suspendReload(run) {
    run.reloadWorker?.suspend()
  }

  function recordReload(run, reload, diagnostics) {
    if (reload.status === 'compileError') run.logs.addError(`ERROR ${reload.reason}`, diagnostics)
    if (RELOAD_RESULTS.has(reload.status)) {
      run.reloadResults.unshift({ sequence: ++reloadSequence, reload })
      if (run.reloadResults.length > MAX_RELOAD_RESULTS) run.reloadResults.pop()
    }
    update(run, { reload: redactRunOutput(reload), errors: run.logs.state().errors })
  }

  function openReload(run) {
    if (!run.reloadLaunch || !ACTIVE.has(run.state.status)) return
    const paused = isLocked()
    if (run.reloadWorker) { if (!paused) run.reloadWorker.resume(); return }
    const { config, pid, env } = run.reloadLaunch
    run.reloadWorker = startReload(config, { pid, env, paused, running: () => run.state.status === 'running' && !isLocked(),
      onState: (reload, diagnostics) => recordReload(run, reload, diagnostics) })
  }

  function closeReload(run) {
    run.reloadWorker?.close()
    run.reloadWorker = undefined
    run.reloadLaunch = undefined
  }

  function onEvent(run, event, task, preset) {
    const { type, shellId } = event
    if (type === 'start') {
      closeReload(run)
      run.expectedUrl = undefined
      byShell.set(shellId, run)
      run.orderLogMatched = false
      run.intentionalExit = false
      run.logs = createDevelopmentErrors(now, { tomcat: task.tomcat === true, onOutputLine: line => {
        if (run.orderLog && line.includes(run.orderLog)) run.orderLogMatched = true
      } })
      run.jarDiagnosis?.search?.controller.abort(new Error(STALE_JAR))
      run.diagnosis = diagnosisContext(preset, task.mavenFeature)
      run.jarDiagnosis = { invocation: tomcatInvocation(preset), major: task.tomcatMajor }
      run.jarOffered = undefined
      run.proposals = []
      update(run, { status: event.phase === 'prepare' ? 'preparing' : 'starting', startedAt: now(), shellId,
        exitCode: null, failedAt: undefined, failureReason: undefined, address: undefined, readyAt: undefined, reload: undefined, proposals: undefined, errors: 0 })
      return
    }
    if (run.state.shellId !== shellId) return
    if (type === 'prepared' && run.state.status === 'preparing') {
      run.logs.finish(false)
      update(run, { status: 'starting', errors: run.logs.state().errors })
    } else if (type === 'launched' && ACTIVE.has(run.state.status)) {
      run.expectedUrl = task.expectedUrl
      for (const driver of task.missingJdbcDrivers ?? []) {
        run.logs.addError('ERROR Tomcat JNDI JDBC 드라이버를 찾을 수 없습니다.', [`java.lang.ClassNotFoundException: ${driver}`])
      }
      if (task.missingJdbcDrivers?.length || (run.expectedUrl && run.state.status === 'running')) updateLogs(run)
      if (task.hotReload) {
        const env = task.projectJavaHome ? { ...event.env, JAVA_HOME: task.projectJavaHome } : event.env
        run.reloadLaunch = { config: task.hotReload, pid: event.pid, env }
        openReload(run)
      } else if (task.hotReloadFailure) recordReload(run, { status: 'failed', reason: task.hotReloadFailure, at: now() })
    } else if (type === 'data' && ACTIVE.has(run.state.status)) {
      run.logs.feed(event.data, event.phase !== 'prepare' && event.phase !== 'launch')
      updateLogs(run)
    } else if (type === 'interrupt') {
      record(run, USER, 'stop')
    } else if (type === 'closed') {
      closeReload(run)
      byShell.delete(shellId)
      if (event.wasRunning && !run.deleting) record(run, USER, 'stop')
      update(run, { shellId: undefined, ...(ACTIVE.has(run.state.status) && { status: 'stopped', failedAt: undefined, failureReason: undefined }) })
    } else if (type === 'exit' && ACTIVE.has(run.state.status)) {
      closeReload(run)
      run.logs.finish(event.phase !== 'prepare' && event.phase !== 'launch')
      run.intentionalExit = Boolean(event.action)
      const crashed = !event.action && (event.failed || (typeof event.exitCode === 'number' && event.exitCode !== 0))
      const buildFailed = crashed && event.phase === 'prepare'
      const { startupFailed } = run.logs.state()
      const failureReason = crashed
        ? describeRunFailure({ groups: startupFailed ? run.logs.groups() : [], lines: run.logs.lines(), exitCode: event.exitCode,
          maven: Boolean(run.diagnosis?.invocation), tomcatStartup: startupFailed })
        : undefined
      if (buildFailed) run.logs.addError('ERROR 빌드 실패', run.logs.groups().at(-1)?.lines)
      const { readyAt, address, errors } = run.logs.state()
      update(run, { readyAt, errors, address: readyAt !== undefined ? run.expectedUrl ?? address : undefined,
        status: crashed ? 'crashed' : 'stopped', exitCode: event.exitCode, failureReason,
        failedAt: buildFailed ? 'prepare' : crashed && startupFailed ? 'startup' : undefined })
      const preset = store.list(run.project.key).find(item => item.id === run.id)
      if (preset) expireProposals(run, preset)
      if (crashed && preset?.notify && !isLocked()) notifyCrash(path.basename(run.project.root) || '로컬 프로젝트', preset.name)
    }
  }

  // Runs handed over by the app before an update (runHandover.js). Their scratch is kept from the first moment
  // (holdKeptScratch, before the start's reap) until the server ends or the run is refused.
  const keptScratch = new Map()

  function holdKeptScratch(records) {
    for (const { id, development } of records) {
      if (typeof id !== 'string' || keptScratch.has(id)) continue
      const owner = development?.run?.scratchOwner
      keptScratch.set(id, protectScratch(Number.isSafeInteger(owner) ? owner : 0))
    }
  }

  function releaseKeptScratch(id) {
    const release = keptScratch.get(id)
    keptScratch.delete(id)
    release?.()
  }

  // The run goes on as after a start: its log from what the server printed, the state the old app had
  function resumeRun(run, task, preset, shellId, handed, buffer) {
    run.expectedUrl = handed.expectedUrl ?? undefined
    byShell.set(shellId, run)
    run.orderLogMatched = false
    run.intentionalExit = false
    // The startup line may be older than the retained buffer. Keep the original readiness time.
    const logs = createDevelopmentErrors(now, {
      tomcat: task.tomcat === true,
      startupFailed: task.tomcat === true && handed.startupFailed,
      readyAt: handed.readyAt,
      onOutputLine: line => { if (run.orderLog && line.includes(run.orderLog)) run.orderLogMatched = true }
    })
    logs.feed(typeof buffer === 'string' ? buffer : '', true)
    run.logs = handed.readyAt === undefined ? logs
      : { ...logs, state: () => { const state = logs.state(); return { ...state, address: state.address ?? handed.address } } }
    run.diagnosis = diagnosisContext(preset, undefined)
    run.jarDiagnosis = { invocation: tomcatInvocation(preset), major: undefined }
    run.jarOffered = undefined
    run.proposals = []
    const state = run.logs.state()
    update(run, { status: state.readyAt !== undefined ? 'running' : 'starting', startedAt: handed.startedAt ?? now(), shellId,
      exitCode: null, failedAt: state.startupFailed ? 'startup' : undefined,
      failureReason: state.startupFailed ? describeRunFailure({ groups: logs.groups(), lines: logs.lines(), maven: false, tomcatStartup: true }) : undefined,
      address: state.readyAt !== undefined ? handed.expectedUrl ?? state.address : undefined,
      readyAt: state.readyAt, reload: undefined, proposals: undefined, errors: state.errors })
  }

  /**
   * A server the app before an update handed over: its preset is checked again (same project, preset and folder)
   * and the task to go on with is returned. Throws when it cannot be taken back; the caller then ends the server.
   */
  async function adoptRun({ id: shellId, development, buffer }) {
    try {
      if (typeof shellId !== 'string') throw new Error('넘겨받은 실행 정보가 올바르지 않습니다.')
      const handed = handedRun(development)
      const project = await projectOf(handed.worktree)
      if (project.key !== projectKey(handed.projectRoot) || project.worktreeKey !== projectKey(handed.worktree)) throw new Error(MOVED)
      const preset = find(project, handed.presetId)
      if (development.taskId !== `preset:${preset.id}`) throw new Error(MOVED)
      const cwd = await directoryInProject(project.worktree, preset.relative)
      if (projectKey(cwd) !== projectKey(development.cwd)) throw new Error(MOVED)
      const run = runFor(project, preset.id)
      if (run.state.shellId || ACTIVE.has(run.state.status)) throw new Error('이 실행 구성은 이미 실행 중입니다.')
      const javaHome = preset.jdk === 'system' ? undefined : (await Promise.resolve(javaHomeOf(preset.jdk)).catch(() => null)) ?? undefined
      const release = keptScratch.get(shellId) ?? protectScratch(handed.scratchOwner)
      keptScratch.delete(shellId)
      let ended = false
      const cleanup = async () => {
        if (ended) return
        ended = true
        release()
        await reapScratch().catch(() => {})
      }
      const task = adoptedTask(handed, { preset, cwd, worktree: project.worktree, javaHome, cleanup })
      resumeRun(run, task, preset, shellId, handed, buffer)
      return { ...task, runPreset: true, onEvent: event => onEvent(run, event, task, preset), handover: () => describeHandover(run, task) }
    } catch (error) {
      releaseKeptScratch(shellId)
      throw error
    }
  }

  function ensureAllowed(allowed) {
    if (isLocked() || !allowed()) throw new Error(NOT_ALLOWED)
  }

  async function freshTask(project, preset, by, approve, allowed) {
    const cwd = await directoryInProject(project.worktree, preset.relative)
    const defined = preset.kind === 'task'
      ? await prepareTask(cwd, preset.taskId, { ...optionsForTask, allowed: () => !isLocked() && allowed() })
      : preset.kind === 'tomcat' ? { cwd, tomcat: true, tomcatPlan: await planTomcat(preset, cwd, { toolHomeOf, toolHomeFor, toolVersionOf }) }
        : { cwd, command: preset.command, custom: true }
    if (defined.cwd !== cwd) throw new Error(MOVED)
    const javaHome = preset.jdk === 'system' ? undefined : await javaHomeOf(preset.jdk)
    if (preset.jdk !== 'system' && (!javaHome || !path.isAbsolute(javaHome))) throw new Error('선택한 JDK를 찾을 수 없습니다.')
    const enhancedArgs = preset.hotReload === 'enhanced' ? await enhancedJvmArgs(preset.jdk) : undefined
    if (preset.hotReload === 'enhanced' && !Array.isArray(enhancedArgs)) throw new Error('확장 바로 반영에는 JetBrains Runtime과 HotswapAgent가 필요합니다.')
    if (await directoryInProject(project.worktree, preset.relative) !== cwd || find(project, preset.id) !== preset) throw new Error(MOVED)
    ensureAllowed(allowed)
    if (defined.installCommand) {
      if (by !== USER) throw new Error('의존성 설치가 필요합니다. 사용자가 카드에서 한 번 실행해 주세요.')
      const question = new RunConfirmation('needsInstall', preset.id, defined.installCommand, cwd)
      if (!approve(question)) throw question
    }
    const env = isSpringBootTask(preset) && preset.port !== undefined
      ? { ...preset.env, SERVER_PORT: String(preset.port) }
      : preset.env
    return { ...defined, id: `preset:${preset.id}`, relative: preset.relative, name: preset.name, label: preset.name,
      javaHome, env, enhancedArgs, logEncoding: preset.logEncoding }
  }

  function guardAgent(preset, run, action) {
    if (!preset.agentControl) throw new Error('이 실행 구성은 에이전트 조작이 꺼져 있습니다.')
    if ((action === 'start' || action === 'restart') && run?.userStoppedAt !== undefined && now() - run.userStoppedAt < USER_STOP_MS) {
      throw new Error('사용자가 방금 중지했습니다.')
    }
  }

  function confirmCommand(project, preset, by, approve) {
    const confirmation = presetApproval(preset)
    if (!confirmation || preset.confirmedHash === confirmation.hash) return preset
    if (by !== USER) throw new Error('먼저 사용자가 화면에서 이 실행 설정을 한 번 확인해야 합니다.')
    const question = new RunConfirmation('needsConfirm', preset.id, confirmation.command, confirmation.hash)
    if (!approve(question)) throw question
    const confirmed = { ...preset, confirmedHash: confirmation.hash }
    store.write(project.root, store.list(project.key).map(item => item.id === preset.id ? confirmed : item))
    return confirmed
  }

  async function buildTomcatTask(task, project, preset, withEvents) {
    const { tomcatPlan, ...base } = task
    base.tomcatMajor = tomcatPlan.major
    const extraLibraries = async () => {
      if (preset.extraLibs?.length && !(tomcatPlan.major >= 7)) throw new Error('JAR 연결에는 버전을 확인할 수 있는 Tomcat 7 이상이 필요합니다.')
      return Promise.all((preset.extraLibs ?? []).map(async reference => {
        const jar = await allowedJar({ projectRoot: project.worktree, home: jarHome, reference })
        if (!jar || jar.reference !== reference) throw new Error('연결한 JAR를 찾을 수 없습니다. 실행 구성이나 JAR 경로를 확인해 주세요.')
        return jar
      }))
    }
    const check = async signal => {
      signal?.throwIfAborted()
      if (await directoryInProject(project.worktree, preset.relative) !== base.cwd || find(project, preset.id) !== preset) throw new Error(MOVED)
      ensureAllowed(() => !signal?.aborted)
    }
    const finish = async (signal, eclipseBuild) => {
      await check(signal)
      const contextEntries = preset.contextXml ? await workspaceAccess.contextEntries(project, preset.contextXml) : undefined
      const javaFeature = tomcatPlan.effectiveEncoding === 'auto' ? undefined : await javaVersion(base.javaHome, base.env, base.cwd)
      await check(signal)
      const runtime = await stageTomcat(tomcatPlan, { preset, task: base, worktree: project.worktree, userData,
        prepareReload: prepareTomcatReload, eclipseBuild, contextEntries, javaFeature, extraLibraries: await extraLibraries(), signal })
      try { await check(signal); return runtime }
      catch (error) { await runtime.cleanup(); throw error }
    }
    if (preset.prepare?.tool === 'eclipse') {
      const run = async ({ signal, log, env }) => {
        await check(signal)
        if (!(tomcatPlan.major >= 7)) throw new Error('이클립스식 빌드를 실행하려면 버전을 확인할 수 있는 Tomcat 7 이상이 필요합니다.')
        const webapp = await webDirectory(project.worktree, preset.webapp)
        const eclipse = await loadEclipseProject(project.worktree, base.cwd)
        const webLibs = await tomcatJars(webapp, path.join('WEB-INF', 'lib'))
        const approved = (await extraLibraries()).map(jar => jar.path)
        const libs = [...new Set([...eclipse.libs, ...webLibs, ...approved, ...await tomcatJars(tomcatPlan.home, 'lib')])]
        const extraJars = eclipse.libs.filter(jar => !webLibs.includes(jar))
        const built = await buildEclipse({ eclipse, libs, webLibs, externalJars: tomcatPlan.major >= 8 ? extraJars : [], userData, id: preset.id, worktreeKey: project.worktreeKey,
          worktree: project.worktree, cwd: base.cwd, env, signal, log })
        return { ...built, major: tomcatPlan.major, extraJars }
      }
      return { ...base, preparation: { run, finish: async (signal, built) => withEvents(await finish(signal, built)) } }
    }
    if (!tomcatPlan.prepareCommand) return finish()
    const preparation = { ...base, command: tomcatPlan.prepareCommand }
    const build = usesMaven(preset) ? await prepareMavenRun(preparation, preset,
      { ...mavenOptions, mavenVersion: tomcatPlan.mavenVersion ?? wrapperMavenVersion(preparation), platform: tomcatPlan.platform }) : { command: preparation.command }
    return { ...base, mavenFeature: build.mavenFeature, cleanup: build.cleanup,
      preparation: { command: build.command, launch: { ...(build.javaHome && { javaHome: build.javaHome }), clearJavaCommand: build.clearJavaCommand },
        finish: async signal => {
          await build.cleanup?.(0, signal)
          return withEvents(await finish(signal))
        } } }
  }

  async function act(project, id, action, { by = USER, allowed, approve = noApproval, verifyActor } = {}) {
    ensureAllowed(allowed)
    if (action !== 'stop' && stoppingAll.has(project.worktreeKey)) throw new Error('이 워크트리의 실행을 중지하는 중입니다.')
    let preset = find(project, id)
    const run = runFor(project, id)
    if (by !== USER) guardAgent(preset, run, action)
    if (run.busy) throw new Error('이 실행 구성을 전환하는 중입니다.')
    if (action === 'start' && ACTIVE.has(run.state.status)) return { ok: true }
    if (action === 'stop' && !ACTIVE.has(run.state.status)) return { ok: true }
    if (action !== 'stop') preset = confirmCommand(project, preset, by, approve)
    let finishTransition
    run.busy = new Promise(resolve => { finishTransition = resolve })
    const canAct = () => {
      if (!allowed() || isLocked() || store.list(project.key).find(item => item.id === id) !== preset) return false
      if (by !== USER) guardAgent(preset, run, action)
      return true
    }
    const makeTask = async () => {
      const withEvents = task => ({ ...task, runPreset: true, onEvent: event => onEvent(run, event, task, preset),
        handover: () => describeHandover(run, task) })
      let task = await freshTask(project, preset, by, approve, canAct)
      try {
        if (preset.kind === 'tomcat') task = await buildTomcatTask(task, project, preset, withEvents)
        else {
          if (usesMaven(preset)) task = await prepareMavenRun(task, preset, { ...mavenOptions, mavenVersion: wrapperMavenVersion(task) })
          const javaTask = isSpringBootTask(preset)
          const logOptions = javaTask && preset.logEncoding !== 'auto' ? javaLogOptions(preset.logEncoding, await javaVersion(task.javaHome, task.env, task.cwd)) : []
          const jvmOptions = javaTask ? [...vmOptionTokens(preset.vmArgs ?? ''), ...logOptions] : []
          if (preset.hotReload && preset.hotReload !== 'off') {
            const { enhancedArgs, ...base } = task
            task = await prepareReload(base, { worktree: project.worktree, kind: preset.taskId, mode: preset.hotReload, args: enhancedArgs, jvmOptions, userData })
          } else if (jvmOptions.length) task = await javaRunWithOptions(task, { kind: preset.taskId, args: jvmOptions, userData })
        }
        if (verifyActor) await verifyActor()
        ensureAllowed(canAct)
        return withEvents(task)
      } catch (error) { await task.cleanup?.(); throw error }
    }
    try {
      if (action === 'stop') {
        if (verifyActor) await verifyActor()
        ensureAllowed(canAct)
        suspendReload(run)
        await getShells().changeDevelopmentTask(run.state.shellId, `preset:${id}`, 'stop', canAct)
        closeReload(run)
        update(run, { status: 'stopped' })
      } else if (run.state.shellId) {
        await freshTask(project, preset, by, approve, canAct)
        if (verifyActor) await verifyActor()
        ensureAllowed(canAct)
        suspendReload(run)
        await getShells().changeDevelopmentTask(run.state.shellId, `preset:${id}`, 'restart', canAct, makeTask)
      } else {
        const task = await makeTask()
        await getShells().openDevelopmentTask(task, { cols: 80, rows: 24 }, canAct)
      }
      record(run, by, action)
      return { ok: true }
    } catch (error) {
      openReload(run)
      throw error
    } finally {
      run.busy = null
      finishTransition()
    }
  }

  function wait(run, milliseconds, signal, until = 'ready', after = reloadSequence) {
    // Signals are tied to the request socket or the lifetime of the current batch.
    return new Promise(resolve => {
      let timer
      function finish(result, reload) {
        signal?.removeEventListener('abort', abort)
        run.waiters.delete(check)
        clearTimeout(timer)
        resolve({ result, status: run.state.status, ...(reload && { reload }) })
      }
      const abort = () => finish('cancelled')
      const check = () => {
        const next = until === 'reload' ? run.reloadResults.findLast(entry => entry.sequence > after) : null
        if (isLocked()) finish('cancelled')
        else if (next) finish(next.reload.status, next.reload)
        else if (startupFailed(run)) finish('startup-failed')
        else if (until === 'ready' && run.state.status === 'running') finish('ready')
        else if (!ACTIVE.has(run.state.status)) finish(run.state.status)
      }
      if (signal?.aborted) return abort()
      signal?.addEventListener('abort', abort, { once: true })
      timer = setTimeout(() => finish('timeout'), milliseconds)
      timer.unref?.()
      run.waiters.add(check)
      check()
    })
  }

  async function agentProject(agent) {
    if (!agent?.active || agent.sleeping || !agent.shellId) throw new Error('프로젝트의 로컬 셸에 묶인 에이전트만 이용할 수 있습니다.')
    const cwd = await getShells().runAuthorityDirectory(agent.shellId)
    if (!cwd || getShells().chatAgentId(agent.shellId) !== agent.id) {
      throw new Error('에이전트의 로컬 작업 폴더를 확인하지 못했습니다.' + (process.platform === 'win32' ? ` ${WINDOWS_RUN_FOLDER}` : ''))
    }
    let project
    try { project = await projectOf(cwd) } catch (error) {
      if (process.platform === 'win32') throw new Error(runFolderHint(cwd))
      throw error
    }
    if (getShells().chatAgentId(agent.shellId) !== agent.id) throw new Error('에이전트의 로컬 작업 폴더를 확인하지 못했습니다.')
    if (project.gitWorktree || store.list(project.key).length) return project
    // A non-Git project can be the containing folder of a shell opened in one of its modules.
    const root = store.roots().filter(candidate => sameOrInside(candidate, project.cwd)).sort((a, b) => b.length - a.length)[0]
    if (!root) return project
    const key = projectKey(root)
    return { ...project, root, key, worktree: root, worktreeKey: key }
  }

  async function agentTool(by, request, allowed, signal) {
    const afterReload = reloadSequence
    ensureAllowed(allowed)
    const project = await agentProject(getAgent(by))
    ensureAllowed(allowed)
    if (request.method === 'run-prepare-tomcat') {
      const canPrepare = () => allowed() && !signal?.aborted
      const entry = { id: randomUUID(), by, projectKey: project.key, relative: tomcatSetupFolder(project) }
      const plan = await prepareSetup(project, entry, canPrepare)
      const current = await agentProject(getAgent(by))
      if (current.key !== project.key || current.worktreeKey !== project.worktreeKey || tomcatSetupFolder(current) !== entry.relative) throw new Error(MOVED)
      ensureAllowed(canPrepare)
      if (plan.existing) return { status: 'existing', name: plan.existing }
      publishSetup(project, { ...entry, proposal: plan.proposal })
      const { id, name, webapp, contextPath, java, missing } = plan.proposal
      return { id, status: 'pending', name, webapp, contextPath, java, missing, message: 'ezShell 실행 구성 제안에서 적용하고 실행을 눌러 주세요.' }
    }
    if (request.method === 'run-list') {
      const presets = store.list(project.key).map(preset => {
        const state = getRun(project, preset.id)?.state ?? idle()
        return { name: preset.name, status: state.status, port: portOf(state.address),
          errors: state.errors, agentControl: preset.agentControl, ...(state.unresponsive && { unresponsive: state.unresponsive }),
          ...(state.failedAt && { failedAt: state.failedAt }), ...(state.reload && { reload: state.reload }) }
      })
      const batch = batches.get(project.worktreeKey)?.state
      const bundles = bundleStore.list(project.key, store.list(project.key).map(preset => preset.id))
      const setup = setups.get(project.worktreeKey)
      return { presets, ...(setup?.projectKey === project.key && { setup: { id: setup.id, name: setup.proposal.name, status: 'pending' } }),
        ...(bundles.length && { bundles: bundles.map(bundle => bundle.name) }), ...(batch && { startup: { status: batch.status, step: batch.index + 1, total: batch.total, reason: batch.reason } }),
        ...(process.platform === 'win32' && !presets.length && { message: runFolderHint(project.cwd) }) }
    }
    if (request.method === 'run-start-all' || request.method === 'run-stop-all') {
      const verifyActor = async () => {
        ensureAllowed(allowed)
        const current = await agentProject(getAgent(by))
        if (current.key !== project.key || current.worktreeKey !== project.worktreeKey) throw new Error(MOVED)
        ensureAllowed(allowed)
      }
      // A bundle by name: only its presets, in the project's start order
      const scope = request.bundle === undefined ? {} : { selected: bundleSelection(project, { name: request.bundle }) }
      return request.method === 'run-start-all'
        ? startAll(project, allowed, noApproval, { by, verifyActor, signal, detached: true, ...scope })
        : stopAll(project, () => allowed() && !signal?.aborted, { by, verifyActor, ...scope })
    }
    const preset = store.list(project.key).find(item => item.name === presetName(request.name))
    if (!preset) throw new Error(process.platform === 'win32' ? `${MISSING} ${runFolderHint(project.cwd)}` : MISSING)
    const operation = request.method.slice(4)
    const verifyActor = async () => {
      ensureAllowed(allowed)
      const current = await agentProject(getAgent(by))
      if (current.key !== project.key || current.worktreeKey !== project.worktreeKey || find(project, preset.id) !== preset) throw new Error(MOVED)
      ensureAllowed(allowed)
    }
    const run = runFor(project, preset.id)
    if (operation === 'propose') {
      if (typeof request.suggestion !== 'string' || !/^[a-f0-9]{64}$/.test(request.suggestion) || run.busy) throw new Error(STALE_PROPOSAL)
      const generation = run.diagnosis
      const current = presetSuggestions(preset, run).find(item => item.id === request.suggestion)
      if (!current) throw new Error(STALE_PROPOSAL)
      const candidates = current.kind === 'missingClass' ? await jarCandidates(project, preset, run) : new Map()
      const proposal = await prepareProposal({ by, request, preset, run, candidates, suggestions: presetSuggestions(preset, run),
        projectRoot: project.worktree, home: jarHome, now })
      await verifyActor()
      signal?.throwIfAborted()
      const suggestions = presetSuggestions(preset, run)
      if (getRun(project, preset.id) !== run || run.diagnosis !== generation || run.busy
        || !proposalStillCurrent(proposal, preset, run, suggestions)) throw new Error(STALE_PROPOSAL)
      expireProposals(run, preset, suggestions)
      publishProposals(run, [proposal, ...(run.proposals ?? [])].slice(0, MAX_PROPOSALS))
      return { id: proposal.id, status: proposal.status }
    }
    if (operation === 'wait') {
      const seconds = request.seconds ?? 30
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 300) throw new Error('대기 시간은 1~300초입니다.')
      const until = request.until ?? 'ready'
      if (!['ready', 'reload'].includes(until)) throw new Error('시작 완료 또는 바로 반영 결과를 기다릴 수 있습니다.')
      if (until === 'reload' && preset.hotReload === 'off') throw new Error('이 구성은 바로 반영이 꺼져 있습니다.')
      const result = await wait(run, seconds * 1000, signal, until, afterReload)
      await verifyActor()
      return result
    }
    if (operation === 'log') {
      const count = request.lines ?? MAX_LOG_LINES
      if (!Number.isInteger(count) || count < 1 || count > MAX_LOG_LINES || (request.errors !== undefined && (request.errors !== true || request.lines !== undefined))) {
        throw new Error('로그는 최대 400줄까지 볼 수 있습니다.')
      }
      const history = run.reloadResults.slice(0, count).map(entry => reloadLog(entry.reload))
      if (request.errors) {
        const candidates = await jarCandidates(project, preset, run)
        await verifyActor()
        const suggestions = presetSuggestions(preset, run)
        expireProposals(run, preset, suggestions)
        return { ...(history.length && { reload: history }), groups: recentErrorGroups(run.logs, MAX_LOG_LINES - history.length),
          suggestions: suggestions.map(item => mcpJarSuggestion(item, candidates, preset, run)), proposals: agentProposals(run.proposals, by) }
      }
      return { lines: [...history, ...(count > history.length ? run.logs.lines(count - history.length) : [])] }
    }
    if (!['start', 'restart', 'stop'].includes(operation)) throw new Error('지원하지 않는 조작입니다.')
    return act(project, preset.id, operation, { by, allowed, verifyActor })
  }

  function publishBatch(project, batch, phase) {
    if (batch) batch.state = { total: batch.stages.length, stages: batch.stages.map(stage => stage.ids), ...phase }
    if (!isLocked()) sendState({ projectKey: project.key, worktreeKey: project.worktreeKey, batch: batch?.state ?? null })
  }

  function finishBatch(project, batch, cancelled = false) {
    if (batches.get(project.worktreeKey) !== batch) return
    for (const { ids } of batch.stages) for (const id of ids) {
      const run = getRun(project, id)
      if (run) run.orderLog = undefined
    }
    if (cancelled && batch.state) {
      if (batch.state.status !== 'cancelled') {
        publishBatch(project, batch, { status: 'cancelled', reason: 'cancelled', index: batch.state.index })
      }
    } else {
      batches.delete(project.worktreeKey)
      publishBatch(project, null)
    }
  }

  async function driveBatch(project, batch, allowed, approve, { by = USER, verifyActor, signal } = {}) {
    const abort = () => batch.abort()
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    const mayStart = () => allowed() && !batch.signal.aborted
    try {
      const fail = await runStartStages(batch, {
        signal: batch.signal, now, check: () => ensureAllowed(mayStart),
        start: id => act(project, id, startupFailed(getRun(project, id)) ? 'restart' : 'start', { by, allowed: mayStart, approve, verifyActor }),
        active: id => ACTIVE.has(getRun(project, id)?.state.status),
        failed: id => failedRun(getRun(project, id)),
        startupFailed: id => startupFailed(getRun(project, id)),
        meets(id, gate) {
          const run = getRun(project, id)
          return gate.kind === 'ready' ? run.state.status === 'running' : run.orderLogMatched
        },
        publish: phase => publishBatch(project, batch, phase)
      })
      batch.signal.throwIfAborted()
      if (!fail) {
        finishBatch(project, batch)
        return { ok: true }
      }
      const { index, ids, reason, error } = fail
      batch.failure = { index, ids, reason }
      publishBatch(project, batch, { index, ids, reason, status: 'paused',
        ...(error && { error: failure(error).error }) })
      return { ok: true, paused: true, reason, step: index + 1 }
    } catch (error) {
      const cancelled = batch.signal.aborted || isLocked()
      finishBatch(project, batch, cancelled)
      if (cancelled) return { ok: true, cancelled: true }
      throw error
    } finally { signal?.removeEventListener('abort', abort) }
  }

  async function prepareBatch(project, batch, allowed, approve, { by = USER, verifyActor } = {}) {
    for (const stage of batch.stages.slice(batch.index)) for (const id of stage.ids) {
      ensureAllowed(allowed)
      if (batch.ignored.has(id)) continue
      let preset = find(project, id)
      const run = runFor(project, id)
      if (by !== USER) guardAgent(preset, run, 'start')
      if (startupFailed(run) || (!ACTIVE.has(run.state.status) && (!batch.startedIds.has(id) || failedRun(run)))) {
        preset = confirmCommand(project, preset, by, approve)
        await freshTask(project, preset, by, approve, allowed)
        if (verifyActor) await verifyActor()
      }
      if (stage.gate.kind === 'log' && run.orderLog !== stage.gate.value) {
        run.orderLog = stage.gate.value
        run.orderLogMatched = run.logs.hasOutputLine(run.orderLog)
      }
    }
  }

  async function startAll(project, allowed, approve, { selected, ...actor } = {}) {
    const key = project.worktreeKey
    if (stoppingAll.has(key)) throw new Error('이 워크트리의 실행을 중지하는 중입니다.')
    const previous = batches.get(key)
    if (previous && previous.state?.status !== 'cancelled') throw new Error('이 워크트리의 구성을 시작하는 중입니다.')
    const order = orderOf(project)
    const stages = selectStartStages(order, selected, presetIdsOf(project))
    if (!stages.length) return { ok: true }
    const controller = new AbortController()
    const batch = { ...order, stages, project, index: 0, ignored: new Set(), skippedGates: new Set(), startedIds: new Set(),
      signal: controller.signal, abort: () => controller.abort() }
    batches.set(key, batch)
    try {
      await actor.verifyActor?.()
      await prepareBatch(project, batch, () => allowed() && !batch.signal.aborted && !actor.signal?.aborted, approve, actor)
      actor.signal?.throwIfAborted()
    } catch (error) {
      finishBatch(project, batch)
      throw error
    }
    if (actor.detached) {
      // Authorization and folder are verified up front. The accepted run can outlive the agent's request or wake state.
      void driveBatch(project, batch, () => !isLocked(), approve, { by: actor.by }).catch(() => {})
      return { ok: true, stages: stages.length }
    }
    return driveBatch(project, batch, allowed, approve, actor)
  }

  async function resumeBatch(project, action, allowed, approve) {
    ensureAllowed(allowed)
    if (!['skip', 'retry', 'cancel'].includes(action)) throw new Error('기동 순서 조작을 확인해 주세요.')
    const batch = batches.get(project.worktreeKey)
    if (action === 'cancel' && (batch?.state?.status === 'paused' || batch?.state?.status === 'cancelled')) {
      batch.abort()
      finishBatch(project, batch)
      return { ok: true }
    }
    if (!batch?.failure || batch.resuming || batch.signal.aborted) throw new Error('멈춘 기동 순서를 찾을 수 없습니다.')
    const { index, ids, reason } = batch.failure
    batch.resuming = true
    const previousIndex = batch.index
    const previousIgnored = new Set(batch.ignored)
    const previousGates = new Set(batch.skippedGates)
    if (action === 'retry') batch.index = index
    else if (reason === 'timeout') batch.skippedGates.add(index)
    else ids.forEach(id => batch.ignored.add(id))
    try {
      // Repeat confirmation if a preset changed while the batch was paused.
      await prepareBatch(project, batch, () => allowed() && !batch.signal.aborted, approve)
    } catch (error) {
      batch.index = previousIndex
      batch.ignored = previousIgnored
      batch.skippedGates = previousGates
      throw error
    } finally { batch.resuming = false }
    batch.failure = null
    return driveBatch(project, batch, allowed, approve)
  }

  async function startOne(project, id, choice, allowed, approve) {
    ensureAllowed(allowed)
    find(project, id)
    if (choice !== undefined && !['include', 'only'].includes(choice)) throw new Error('앞 단계 실행 여부를 확인해 주세요.')
    const order = orderOf(project)
    const target = order.stages.findIndex(stage => stage.ids.includes(id))
    const previous = order.stages.slice(0, Math.max(0, target)).flatMap(stage => stage.ids)
    const missing = previous.filter(id => {
      const run = getRun(project, id)
      return !ACTIVE.has(run?.state.status) || startupFailed(run)
    })
    if (order.askDependencies && missing.length && choice === undefined) {
      return { needsDependencies: missing.map(id => find(project, id).name) }
    }
    return choice === 'include' && previous.length
      ? startAll(project, allowed, approve, { selected: [...previous, id] })
      : act(project, id, 'start', { allowed, approve })
  }

  async function waitForTransition(transition) {
    if (!transition) return
    let timer
    try {
      await Promise.race([transition, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('실행 구성의 전환을 10초 안에 마치지 못했습니다.')), STOP_ALL_TRANSITION_MS)
        timer.unref?.()
      })])
    } finally { clearTimeout(timer) }
  }

  async function stopAll(project, allowed, { by = USER, verifyActor, selected } = {}) {
    ensureAllowed(allowed)
    const key = project.worktreeKey
    if (stoppingAll.has(key)) throw new Error('이 워크트리의 실행을 중지하는 중입니다.')
    await verifyActor?.()
    const scope = selected && new Set(selected)
    const presets = store.list(project.key).filter(preset => !scope || scope.has(preset.id))
    const batch = batches.get(key)
    const affectedBatch = batch && (!scope || batch.stages.some(stage => stage.ids.some(id => scope.has(id))))
    if (by !== USER) {
      const affected = new Set(batch?.state?.status !== 'cancelled' && affectedBatch ? batch.stages.flatMap(stage => stage.ids) : [])
      for (const preset of presets) {
        const run = getRun(project, preset.id)
        if (scope || run?.busy || ACTIVE.has(run?.state.status)) affected.add(preset.id)
      }
      for (const id of affected) guardAgent(find(project, id), getRun(project, id), 'stop')
    }
    if (stoppingAll.has(key)) throw new Error('이 워크트리의 실행을 중지하는 중입니다.')
    stoppingAll.set(key, project.key)
    if (affectedBatch) {
      batch.abort()
      finishBatch(project, batch)
    }
    try {
      const stopOne = async id => {
        const run = getRun(project, id)
        if (!run) return
        const transition = run.busy
        const stop = async () => {
          if (ACTIVE.has(run.state.status)) await act(project, id, 'stop', { allowed, by, verifyActor })
        }
        try { await waitForTransition(transition) }
        catch (error) {
          // Keep the stop request for a start that passed the launch check before the timeout.
          void transition.then(stop).catch(() => {})
          throw error
        }
        await stop()
      }
      let firstError
      const order = orderOf(project)
      const steps = scope && order.reverseStop
        ? selectStartStages(order, selected, presets.map(preset => preset.id)).map(stage => stage.ids).reverse()
        : stopStages(order, presets)
      for (const ids of steps) {
        const failed = (await Promise.allSettled(ids.map(stopOne))).find(result => result.status === 'rejected')
        firstError ??= failed?.reason
      }
      if (firstError) throw firstError
      return { ok: true }
    } finally { stoppingAll.delete(key) }
  }

  async function remove(project, id, allowed) {
    const preset = find(project, id)
    const instances = [...runs.values()].filter(run => run.id === id && run.project.key === project.key)
    if (instances.some(run => run.busy || ACTIVE.has(run.state.status))) throw new Error('실행을 중지한 뒤 구성을 삭제해 주세요.')
    ensureAllowed(allowed)
    if (userData) await cleanMavenPinRuns({ userData, presetId: id }).catch(() => {})
    ensureAllowed(allowed)
    if (find(project, id) !== preset || [...runs.values()].some(run => run.id === id && run.project.key === project.key
      && (run.busy || ACTIVE.has(run.state.status)))) throw new Error(MOVED)
    if (userData) removeMavenSettings({ userData, presetId: id })
    store.write(project.root, store.list(project.key).filter(preset => preset.id !== id))
    refreshProjectHealth(project)
    const hadHudRun = instances.some(run => hudRunKind(run.state))
    for (const run of instances) {
      closeReload(run)
      if (run.state.shellId) {
        run.deleting = true
        getShells().close(run.state.shellId)
      }
      runs.delete(runKey(run.project, id))
    }
    if (hadHudRun && !isLocked()) onHudRunsChanged()
    return { ok: true }
  }

  async function mavenPinStatus(project, id) {
    find(project, id)
    const pinned = Boolean(userData && await inspectMavenPin({ userData, presetId: id }))
    return { ok: true, pinned }
  }

  async function changeMavenPin(project, id, action, allowed, approve) {
    const preset = find(project, id)
    const pinned = userData && await inspectMavenPin({ userData, presetId: id })
    const authorize = () => {
      ensureAllowed(allowed)
      if (find(project, id) !== preset) throw new Error(MOVED)
      if (action === 'delete' && [...runs.values()].some(run => run.id === id && run.project.key === project.key
        && (run.busy || ACTIVE.has(run.state.status)))) throw new Error('실행을 중지한 뒤 Maven 보관본을 삭제해 주세요.')
    }
    authorize()
    if (!pinned) throw new Error('이 실행 구성의 Maven 보관본이 없습니다.')
    const destination = action === 'export' ? await mavenExportDestination(project.worktree) : null
    authorize()
    const binding = destination && [destination.stat.dev, destination.stat.ino, destination.stat.birthtimeMs]
    const question = new RunConfirmation('needsConfirm', id, action === 'export'
      ? `${preset.name}의 Maven 보관본을 현재 워크트리의 .mvn-repo/에 내보내기`
      : `${preset.name}의 Maven 보관본 삭제`, project.worktree, binding)
    if (!approve(question)) throw question
    const request = { userData, presetId: id, approved: true, authorize }
    if (action === 'export') await exportMavenPin({ ...request, worktree: project.worktree, expectedWorktree: destination.stat })
    else await deleteMavenPin(request)
    return { ok: true }
  }

  async function save(project, input, allowed, { acceptedSetup, mavenRepositoryUrl } = {}) {
    const id = input?.id ?? randomUUID()
    // Ignore mirrored URLs from the form. A POM selection only identifies the source URL to check again.
    const draft = input && typeof input === 'object' && !Array.isArray(input)
      ? { ...input, mavenMirrors: undefined, mavenUserSettings: undefined } : input
    const next = validatePreset(draft, id)
    const cwd = await directoryInProject(project.worktree, next.relative)
    if (next.kind === 'task') {
      const { tasks } = await inspectDevelopmentTasks(cwd, process.platform, { rootOnly: true })
      if (!tasks.some(task => task.id === next.taskId)) throw new Error('선택한 폴더의 실행 후보를 다시 선택해 주세요.')
    }
    if (next.kind === 'tomcat' && !next.prepare) await webDirectory(project.worktree, next.webapp)
    if (next.contextXml) next.contextXml = (await workspaceAccess.contextFile(project, next.contextXml)).reference
    let repository
    if (mavenRepositoryUrl !== undefined) {
      if (!usesMaven(next) || next.mavenSource === 'pinned') throw new Error('온라인 Maven 실행 구성에서 미러를 선택해 주세요.')
      repository = await inspectMavenRepository(cwd, allowed)
      if (!repository || repository.previousUrl !== mavenRepositoryUrl) throw new Error('pom.xml의 저장소 설정이 바뀌었습니다. 실행 구성을 다시 열어 확인해 주세요.')
    }
    ensureAllowed(allowed)
    const current = store.list(project.key)
    const previous = input?.id === undefined ? null : find(project, id)
    if (next.extraLibs?.some(reference => !previous?.extraLibs?.includes(reference))) throw new Error(STALE_JAR)
    if (next.bundledDtd) {
      if (JSON.stringify(next.bundledDtd) !== JSON.stringify(previous?.bundledDtd)) throw new Error('실행 진단에서 DTD 적용을 선택해 주세요.')
      if (next.webapp !== previous.webapp || next.tomcat !== previous.tomcat || next.prepare?.tool === 'eclipse') delete next.bundledDtd
    }
    if (current.some(item => item.name === next.name && item.id !== id)) throw new Error('같은 이름의 실행 구성이 있습니다.')
    let mirrors = acceptedSetup?.mavenMirrors ?? previous?.mavenMirrors
    if (repository) mirrors = [...(mirrors ?? []).filter(mirror => mirror.repositoryId !== repository.repositoryId),
      { repositoryId: repository.repositoryId, url: repository.url }]
    Object.assign(next, mavenFields({ ...next, mavenMirrors: mirrors,
      mavenUserSettings: previous?.mavenUserSettings }))
    const approval = presetApproval(next)
    if (approval && (acceptedSetup || previous?.confirmedHash === approval.hash)) next.confirmedHash = approval.hash
    if (previous?.agentActionNotified) next.agentActionNotified = true
    store.write(project.root, previous ? current.map(item => item.id === id ? next : item) : [...current, next])
    refreshProjectHealth(project)
    if (previous) for (const run of runs.values()) {
      if (run.id === id && run.project.key === project.key) expireProposals(run, next)
    }
    return { preset: publicPreset(next) }
  }

  async function prepareSetup(project, entry, allowed) {
    ensureAllowed(allowed)
    const plan = await makeTomcatSetup(project, entry, setupOptions, () => !isLocked() && allowed())
    ensureAllowed(allowed)
    const presets = store.list(project.key)
    const existing = presets.find(item => item.kind === 'tomcat' && item.relative === plan.input.relative && item.webapp === plan.input.webapp)
    if (existing) return { existing: existing.name }
    const base = plan.input.name
    for (let suffix = 2; presets.some(item => item.name === plan.input.name); suffix++) plan.input.name = base + ' ' + suffix
    const revision = createHash('sha256').update(JSON.stringify(plan)).digest('hex')
    return { ...plan, proposal: { ...plan.details, name: plan.input.name, id: entry.id, by: entry.by, revision } }
  }

  function publishSetup(project, entry) {
    setups.delete(project.worktreeKey)
    if (entry) {
      setups.set(project.worktreeKey, entry)
      if (setups.size > MAX_SETUP_PROPOSALS) setups.delete(setups.keys().next().value)
    }
    if (!isLocked()) sendState({ projectKey: project.key, worktreeKey: project.worktreeKey, setupChanged: true, folder: project.worktree })
  }

  function currentSetup(project, id, allowed) {
    ensureAllowed(allowed)
    const entry = setups.get(project.worktreeKey)
    if (!entry || entry.id !== id || entry.projectKey !== project.key) throw new Error(STALE_SETUP)
    return entry
  }

  async function refreshSetup(project, id, allowed, chosen) {
    const entry = currentSetup(project, id, allowed)
    const refreshed = chosen ? { ...entry, pickedJdk: await chooseTomcatSetupJdk(chosen, entry.proposal.java) } : entry
    const current = () => allowed() && setups.get(project.worktreeKey) === entry
    const plan = await prepareSetup(project, refreshed, current)
    if (plan.existing) { publishSetup(project, null); throw new Error('이 배포 폴더의 실행 구성이 이미 있습니다.') }
    publishSetup(project, { ...refreshed, proposal: plan.proposal })
    return { ok: true }
  }

  async function applySetup(project, id, revision, allowed) {
    const entry = currentSetup(project, id, allowed)
    if (entry.proposal.revision !== revision) throw new Error(STALE_SETUP)
    const current = () => allowed() && setups.get(project.worktreeKey) === entry
    const plan = await prepareSetup(project, entry, current)
    if (plan.existing) { publishSetup(project, null); throw new Error('이 배포 폴더의 실행 구성이 이미 있습니다.') }
    if (plan.proposal.revision !== revision) {
      publishSetup(project, { ...entry, proposal: plan.proposal })
      throw new Error('프로젝트 또는 개발 도구가 바뀌었습니다. 갱신된 실행 구성을 확인해 주세요.')
    }
    if (plan.proposal.missing.length) throw new Error('제안에 표시된 개발 도구를 준비해 주세요.')
    const result = await save(project, plan.input, current, { acceptedSetup: { mavenMirrors: plan.mavenMirrors } })
    if (setups.get(project.worktreeKey) === entry) publishSetup(project, null)
    return { ok: true, ...result }
  }

  async function jarCandidates(project, preset, run) {
    const diagnosis = run?.jarDiagnosis
    const suggestions = presetSuggestions(preset, run)
    if (!diagnosis || !suggestions.some(item => item.kind === 'missingClass')) return new Map()
    const key = suggestions.filter(item => item.kind === 'missingClass').map(item => item.id).join(':')
    let search = diagnosis.search
    if (search?.key !== key || search.expires <= now()) {
      if (search?.key !== key) search?.controller.abort(new Error(STALE_JAR))
      const controller = new AbortController()
      search = { key, controller, expires: Infinity }
      diagnosis.search = search
      search.result = findJarCandidates(suggestions, project.worktree, jarHome, controller.signal).finally(() => { search.expires = now() + 15_000 })
    }
    return search.result
  }

  async function diagnosticXml(project, preset, resource) {
    if (!resource || resource.split('/').some(part => part === '.' || part === '..')) return undefined
    const relative = path.posix.join(preset.relative, 'src/main/resources', resource.replace(/^\/+/, ''))
    try {
      const source = await resolveInsideRoot(project.worktree, relative)
      if ((await stat(source.path)).isFile()) return source
    } catch { /* nonstandard source layouts still show the classpath resource */ }
  }

  async function openDiagnosticSource(project, id, suggestionId, kind, allowed, openFile) {
    if (!['bean', 'config'].includes(kind)) throw new Error('열 설정 XML을 선택해 주세요.')
    const preset = find(project, id)
    const run = getRun(project, id)
    const logs = run?.logs
    const dtd = presetSuggestions(preset, run).find(item => item.id === suggestionId)?.xmlDtd
    const source = await diagnosticXml(project, preset, kind === 'bean' ? dtd?.beanResource : dtd?.resource)
    ensureAllowed(allowed)
    if (!source || getRun(project, id) !== run || run?.logs !== logs || find(project, id) !== preset) {
      throw new Error('설정 XML을 찾을 수 없습니다. 실행 진단을 다시 열어 주세요.')
    }
    openFile(source)
    return { ok: true }
  }

  async function diagnosis(project, id, allowed) {
    const preset = find(project, id)
    const run = getRun(project, id)
    const currentDiagnosis = run?.jarDiagnosis
    const mavenDiagnosis = run?.diagnosis
    const missingFiles = presetSuggestions(preset, run).flatMap(item => item.systemJar ? [item.systemJar.filename] : [])
    const [candidates, cachedJars] = await Promise.all([
      jarCandidates(project, preset, run), searchMavenJarFiles(missingFiles, jarHome).catch(() => new Map()),
      refreshMavenDiagnosis(preset, mavenDiagnosis)
    ])
    ensureAllowed(allowed)
    if (getRun(project, id) !== run || run?.jarDiagnosis !== currentDiagnosis || run?.diagnosis !== mavenDiagnosis || find(project, id) !== preset) throw new Error(MOVED)
    const suggestions = presetSuggestions(preset, run)
    const sourceOf = async resource => (await diagnosticXml(project, preset, resource))?.relative.replace(/\\/g, '/')
    const shown = await Promise.all(suggestions.map(async item => {
      if (item.xmlDtd) {
        // Only offer a source under this worktree. Never open the external DTD path printed by a log.
        const [source, beanSource, bundled] = await Promise.all([sourceOf(item.xmlDtd.resource), sourceOf(item.xmlDtd.beanResource),
          bundledTomcatDtd(project.worktree, preset, item.xmlDtd, currentDiagnosis?.major).catch(() => null)])
        const applied = bundled && JSON.stringify(preset.bundledDtd) === JSON.stringify(bundled.setting)
        return { ...item, ...(bundled && !applied && { apply: 'tomcatBundledDtd' }), xmlDtd: {
          ...item.xmlDtd, ...(source && { source }), ...(beanSource && { beanSource }),
          ...(bundled && { bundledJar: bundled.jar, ...(applied && { applied: true }) }) } }
      }
      const cachedPaths = cachedJars.get(item.systemJar?.filename)
      return cachedPaths ? { ...item, systemJar: { ...item.systemJar, cachedPaths } } : jarSuggestion(item, candidates, preset, run)
    }))
    ensureAllowed(allowed)
    if (getRun(project, id) !== run || run?.jarDiagnosis !== currentDiagnosis || run?.diagnosis !== mavenDiagnosis || find(project, id) !== preset) throw new Error(MOVED)
    if (run) run.jarOffered = candidates
    expireProposals(run, preset, suggestions)
    return { ok: true, suggestions: redactRunOutput(shown) }
  }

  async function refreshMavenDiagnosis(preset, diagnosis) {
    if (!diagnosis?.invocation) return
    const [pinned, runner] = await Promise.all([
      userData && inspectMavenPin({ userData, presetId: preset.id }).catch(() => false),
      diagnosis.mavenFeature && diagnosis.mavenFeature < 17
        ? Promise.resolve(listJdks()).then(jdks => selectMavenJdk({ jdks: jdks.filter(jdk => jdk.feature === 17), javaHomeOf })).catch(() => null)
        : null
    ])
    diagnosis.pinned = Boolean(pinned)
    diagnosis.mavenRunner17 = runner?.id
  }

  async function applySuggestion(project, id, request, allowed) {
    ensureAllowed(allowed)
    const preset = find(project, id)
    const run = getRun(project, id)
    if (run?.busy) throw new Error('이 실행 구성을 전환하는 중입니다.')
    let fields
    if (request?.jarId !== undefined) {
      const generation = run?.jarDiagnosis
      const offered = run?.jarOffered
      const extraLibs = await selectedJarReferences({ preset, run, suggestions: presetSuggestions(preset, run), request,
        projectRoot: project.worktree, home: jarHome })
      ensureAllowed(allowed)
      if (getRun(project, id) !== run || run.jarDiagnosis !== generation || run.jarOffered !== offered || run.busy || find(project, id) !== preset
        || !presetSuggestions(preset, run).some(item => item.id === request.id)) throw new Error(STALE_JAR)
      fields = { extraLibs }
    } else {
      const context = run?.diagnosis
      const selected = presetSuggestions(preset, run).find(item => item.id === request?.id)
      if (selected?.xmlDtd?.ibatisMismatch) {
        const logs = run.logs
        const bundled = await bundledTomcatDtd(project.worktree, preset, selected.xmlDtd, run.jarDiagnosis?.major)
        ensureAllowed(allowed)
        if (getRun(project, id) !== run || run.logs !== logs || run.busy || find(project, id) !== preset) throw new Error(MOVED)
        if (!bundled) throw new Error('배포본에서 이 XML과 MyBatis DTD를 확인할 수 없습니다. 실행 진단을 다시 열어 주세요.')
        fields = { bundledDtd: bundled.setting }
      } else {
        if (selected?.apply === 'mavenPinned' || selected?.apply === 'mavenRunner') {
          await refreshMavenDiagnosis(preset, context)
          ensureAllowed(allowed)
          if (getRun(project, id) !== run || run.diagnosis !== context || run.busy || find(project, id) !== preset) throw new Error(MOVED)
        }
        fields = suggestedMavenFields(preset, run, request)
      }
    }
    const { confirmedHash: _confirmedHash, ...next } = { ...preset, ...fields }
    store.write(project.root, store.list(project.key).map(item => item.id === id ? next : item))
    changeProposalStatuses(run, item => approvedProposalStatus(item, request, next))
    return { ok: true, preset: publicPreset(next) }
  }

  function dismissProposal(project, id, proposalId, allowed) {
    ensureAllowed(allowed)
    find(project, id)
    const run = getRun(project, id)
    if (!run?.proposals?.some(item => item.id === proposalId && item.status !== 'applied')) throw new Error(STALE_PROPOSAL)
    changeProposalStatuses(run, item => item.id === proposalId ? 'dismissed' : 'pending')
    return { ok: true }
  }

  function sendPreview(project, id, note = '') {
    if (typeof note !== 'string' || note.length > MAX_SEND_NOTE) throw new Error('덧붙일 말을 확인해 주세요.')
    const preset = find(project, id)
    const run = getRun(project, id)
    const kind = preset.kind === 'task' ? { node: 'Node', gradle: 'Spring Boot (Gradle)', maven: 'Spring Boot (Maven)' }[preset.taskId.slice(2)]
      : preset.kind === 'tomcat' ? 'Tomcat' : '직접 입력'
    const folder = preset.relative.length <= 1500 ? `${preset.relative}/` : `${preset.relative.slice(0, 1500)}…`
    const summary = redactRunSecrets([preset.name, `폴더 ${folder}`, `실행 방식 ${kind}`,
      `종료 코드 ${run?.state.exitCode ?? '—'}`].join('\n'))
    // Reserve room for the longest note so the message body stays as shown in the preview.
    const logs = run?.logs.groups().at(-1)?.lines.join('\n') ?? ''
    const detail = redactRunSecrets(logs).slice(0, MAX_SEND_BODY - summary.length - '\n\n'.length).trimEnd()
    const extra = redactRunSecrets(note.trim()).slice(0, MAX_SEND_NOTE)
    return [summary, detail, extra].filter(Boolean).join('\n\n')
  }

  async function send(project, id, agentId, allowed, takePreview) {
    if (typeof agentId !== 'string') throw new Error('받는 에이전트를 확인해 주세요.')
    if ((await agentProject(getAgent(agentId))).key !== project.key) throw new Error('같은 프로젝트의 에이전트만 선택할 수 있습니다.')
    ensureAllowed(allowed)
    find(project, id)
    sendAsUser({ to: agentId, text: takePreview() })
    return { ok: true }
  }

  const presetIdsOf = project => store.list(project.key).map(preset => preset.id)
  /** The presets a bundle starts (by id from the screen, by name from the MCP tools) */
  const bundleSelection = (project, which) => bundleStore.selection(project.key, presetIdsOf(project), which)
  function presetSelection(project, ids) {
    const known = new Set(presetIdsOf(project))
    if (!Array.isArray(ids) || !ids.length || ids.length > known.size || ids.some(id => !known.has(id))) {
      throw new Error('선택한 실행 구성을 다시 확인해 주세요.')
    }
    return [...new Set(ids)].sort()
  }

  /** Names and states of a project's presets, for a linked PC (src/pcLink/peerRuns.js) */
  const summary = project => store.list(project.key)
    .map(preset => ({ id: preset.id, name: preset.name, status: getRun(project, preset.id)?.state.status ?? idle().status }))

  return {
    summary, projectOf, act, save, remove, send, sendPreview, startOne, startAll, resumeBatch, stopAll, applySuggestion, dismissProposal, mavenPinStatus, changeMavenPin,
    bundleSelection, presetSelection, holdKeptScratch, adoptRun, releaseKeptScratch,
    applySetup, refreshSetup,
    discardSetup(project, id, allowed) {
      currentSetup(project, id, allowed)
      publishSetup(project, null)
      return { ok: true }
    },
    checkSetup(project, id, allowed) { currentSetup(project, id, allowed) },
    saveBundle(project, input, allowed) {
      ensureAllowed(allowed)
      return { ok: true, bundles: bundleStore.save(project.key, input, presetIdsOf(project)) }
    },
    removeBundle(project, id, allowed) {
      ensureAllowed(allowed)
      if (typeof id !== 'string') throw new Error('묶음을 찾지 못했습니다.')
      return { ok: true, bundles: bundleStore.remove(project.key, id, presetIdsOf(project)) }
    },
    saveOrder(project, input, allowed, knownIds) {
      ensureAllowed(allowed)
      if ([...stoppingAll.values()].includes(project.key) ||
        [...batches.values()].some(batch => batch.project.key === project.key && batch.state?.status !== 'cancelled')) {
        throw new Error('실행이 끝난 뒤 기동 순서를 저장해 주세요.')
      }
      const presets = store.list(project.key)
      if (knownIds !== undefined && (!Array.isArray(knownIds) || knownIds.length !== presets.length
        || new Set(knownIds).size !== presets.length || presets.some(preset => !knownIds.includes(preset.id)))) {
        throw new Error('실행 구성이 바뀌었습니다. 기동 순서 창을 다시 열어 주세요.')
      }
      const order = validateStartOrder(input, presets)
      const ids = new Set(order.stages.flatMap(stage => stage.ids))
      store.write(project.root, presets.map(preset => preset.inAll === ids.has(preset.id) ? preset : { ...preset, inAll: ids.has(preset.id) }), order)
      refreshProjectHealth(project)
      return { ok: true }
    },
    async agentTool(...args) {
      try { return redactRunOutput(await agentTool(...args)) }
      catch (error) {
        if (typeof error?.message !== 'string') throw error
        const message = redactRunSecrets(error.message)
        if (message !== error.message) throw new Error(message)
        throw error
      }
    },
    listHudRuns() {
      return [...runs.values()].flatMap(({ id, project, state }) => {
        const kind = hudRunKind(state)
        return kind ? [{ kind, projectKey: project.key, worktreeKey: project.worktreeKey, folder: project.worktree, presetId: id }] : []
      })
    },
    list(project) {
      const presets = store.list(project.key)
      const setup = setups.get(project.worktreeKey)
      return { projectKey: project.key, worktreeKey: project.worktreeKey, presets: presets.map(publicPreset),
        ...(setup?.projectKey === project.key && { setup: setup.proposal }),
        bundles: bundleStore.list(project.key, presets.map(preset => preset.id)),
        startOrder: orderOf(project), startOrderConfigured: store.hasStartOrder?.(project.key) ?? false,
        batch: batches.get(project.worktreeKey)?.state ?? null,
        states: Object.fromEntries(presets.map(preset => [preset.id, getRun(project, preset.id)?.state ?? idle()])) }
    },
    async candidates(project, relative, allowed) {
      const cwd = await directoryInProject(project.worktree, relative)
      const [{ tasks }, mavenRepository] = await Promise.all([
        inspectDevelopmentTasks(cwd, process.platform, { rootOnly: true }),
        inspectMavenRepository(cwd, allowed)
      ])
      const nested = tasks.length ? [] : await nestedCandidates(project.worktree, cwd)
      return { candidates: tasks.map(({ id, name, command }) => ({ taskId: id, name, command })),
        ...(nested.length && { nested }), ...(mavenRepository && { mavenRepository }) }
    },
    async antTargets(project, relative) { return { ok: true, targets: await antTargets(await directoryInProject(project.worktree, relative)) } },
    async webapps(project) { return { ok: true, folders: await webappCandidates(project.worktree) } },
    async ideServers(project, relative, file, allowed) {
      ensureAllowed(allowed)
      const cwd = await directoryInProject(project.worktree, relative)
      const result = await importTomcatIde(project.worktree, cwd, file, allowed)
      ensureAllowed(allowed)
      return { ok: true, ...result }
    },
    async springLaunches(project, relative, allowed) {
      ensureAllowed(allowed)
      const cwd = await directoryInProject(project.worktree, relative)
      const result = await importSpringLaunches(project.worktree, cwd, allowed)
      ensureAllowed(allowed)
      return { ok: true, ...result }
    },
    async workspaceServers(project, folder, allowed) {
      ensureAllowed(allowed)
      const root = await workspaceAccess.selectedRoot(folder)
      const result = await workspaceServers(root, { launchArguments: workspaceVmArguments, validContextPath })
      ensureAllowed(allowed)
      workspaceAccess.grant(project, root)
      for (const server of result.servers) {
        if (server.contextXml) server.contextXml = (await workspaceAccess.contextFile(project, server.contextXml)).reference
      }
      return { ok: true, workspace: path.basename(root) || '이클립스 워크스페이스', ...result }
    },
    /** Where the folder dialog opens: the folder already typed when it is inside the worktree, else the worktree */
    folderDialogStart(project, relative) {
      return directoryInProject(project.worktree, relative).catch(() => project.worktree)
    },
    /** The folder the user picked in that dialog, as the preset's relative path; checked like a saved one */
    async chooseFolder(project, chosen, allowed) {
      ensureAllowed(allowed)
      const real = await realDirectory(chosen)
      const relative = path.relative(project.worktree, real)
      if (path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) throw new Error('프로젝트 안의 폴더를 선택해 주세요.')
      const stored = presetRelative(relative || '.')
      if (await directoryInProject(project.worktree, stored) !== real) throw new Error('프로젝트 안의 폴더를 선택해 주세요.')
      ensureAllowed(allowed)
      return { ok: true, relative: stored }
    },
    async chooseContextXml(project, file, allowed) {
      ensureAllowed(allowed)
      const { reference } = await workspaceAccess.contextFile(project, file)
      return { ok: true, contextXml: reference, label: path.basename(file) }
    },
    async eclipseImport(project, relative) {
      const { draft, notes } = await loadEclipseProject(project.worktree, await directoryInProject(project.worktree, relative))
      if (!validContextPath(draft.contextPath)) {
        draft.contextPath = '/'
        notes.push('가져온 컨텍스트 경로를 사용할 수 없어 기본 경로 /를 표시합니다.')
      }
      return { ok: true, draft, notes }
    },
    reorder(project, ids) {
      const current = store.list(project.key)
      if (!Array.isArray(ids) || ids.length !== current.length || new Set(ids).size !== ids.length) throw new Error('구성 순서를 확인해 주세요.')
      store.write(project.root, ids.map(id => find(project, id)))
      refreshProjectHealth(project)
      return { ok: true }
    },
    errors(project, id) { return { groups: redactRunOutput(getRun(project, find(project, id).id)?.logs.groups() ?? []) } },
    diagnosis,
    openDiagnosticSource,
    async changeFromShell(shellId, taskId, action, allowed) {
      const run = byShell.get(shellId)
      if (!run) return getShells().changeDevelopmentTask(shellId, taskId, action, allowed)
      if (taskId !== `preset:${run.id}` || !['restart', 'stop'].includes(action)) throw new Error(MISSING)
      return act(run.project, run.id, action, { allowed })
    },
    cancelBatches() {
      for (const batch of batches.values()) {
        batch.abort()
        finishBatch(batch.project, batch, true)
      }
    },
    suspendReloads() {
      for (const run of runs.values()) {
        suspendReload(run)
        for (const settle of run.waiters) settle()
      }
    },
    resumeReloads() { for (const run of runs.values()) openReload(run) },
    stopHealthChecks() { health.close() },
    stopReloads() {
      for (const run of runs.values()) closeReload(run)
    }
  }
}

function registerRunPresetIpc({ ipcMain, controller, fromMainWindow, isLocked, openDiagnosticFile, chooseWorkspaceFolder = async () => null, chooseContextFile = async () => null, chooseProjectFolder = async () => null, chooseIdeFile = async () => null, chooseSetupJdk = async () => null }) {
  // Accept only the command shown to this frame. Keep earlier install approvals for this batch retry.
  const confirms = new Map()
  // A preview is a snapshot, including the note. Only its originating frame can send it once.
  const previews = new Map()
  const previewKey = (project, id) => JSON.stringify([project.key, project.worktreeKey, id])
  function handle(channel, run) {
    ipcMain.handle(channel, async (event, projectFolder, ...args) => {
      const allowed = () => !isLocked() && fromMainWindow(event) && event.senderFrame && event.senderFrame === event.sender.mainFrame
      try {
        if (!allowed()) throw new Error(NOT_ALLOWED)
        const project = await controller.projectOf(projectFolder)
        if (!allowed()) throw new Error(NOT_ALLOWED)
        const result = await run(project, allowed, event.senderFrame, ...args)
        if (!allowed()) throw new Error(NOT_ALLOWED)
        return result
      } catch (error) { return failure(error) }
    })
  }
  handle('run-presets-list', project => controller.list(project))
  handle('run-setup-refresh', (project, allowed, _frame, id) => controller.refreshSetup(project, id, allowed))
  handle('run-setup-discard', (project, allowed, _frame, id) => controller.discardSetup(project, id, allowed))
  handle('run-setup-apply', (project, allowed, _frame, id, revision) => controller.applySetup(project, id, revision, allowed))
  handle('run-setup-choose-jdk', async (project, allowed, _frame, id) => {
    controller.checkSetup(project, id, allowed)
    const chosen = await chooseSetupJdk(project.worktree)
    return chosen ? controller.refreshSetup(project, id, allowed, chosen) : { ok: false, cancelled: true }
  })
  handle('run-presets-candidates', (project, allowed, _frame, relative) => controller.candidates(project, relative, allowed))
  handle('run-preset-ant-targets', (project, _allowed, _frame, relative) => controller.antTargets(project, relative))
  handle('run-preset-webapps', project => controller.webapps(project))
  handle('run-preset-ide-servers', async (project, allowed, _frame, relative, pickFile) => {
    if (pickFile !== true) return controller.ideServers(project, relative, undefined, allowed)
    const file = await chooseIdeFile(await controller.folderDialogStart(project, relative))
    return file ? controller.ideServers(project, relative, file, allowed) : { ok: false, cancelled: true }
  })
  handle('run-preset-spring-launches', (project, allowed, _frame, relative) => controller.springLaunches(project, relative, allowed))
  handle('run-preset-workspace-servers', async (project, allowed) => {
    const folder = await chooseWorkspaceFolder(project.worktree)
    return folder ? controller.workspaceServers(project, folder, allowed) : { ok: false, cancelled: true }
  })
  handle('run-preset-choose-context-xml', async (project, allowed) => {
    const file = await chooseContextFile(project.worktree)
    return file ? controller.chooseContextXml(project, file, allowed) : { ok: false, cancelled: true }
  })
  handle('run-preset-choose-folder', async (project, allowed, _frame, relative) => {
    const chosen = await chooseProjectFolder(await controller.folderDialogStart(project, relative))
    return chosen ? controller.chooseFolder(project, chosen, allowed) : { ok: false, cancelled: true }
  })
  handle('run-preset-eclipse-import', (project, _allowed, _frame, relative) => controller.eclipseImport(project, relative))
  handle('run-presets-save', (project, allowed, _frame, preset, mavenRepositoryUrl) => controller.save(project, preset, allowed, { mavenRepositoryUrl }))
  handle('run-presets-delete', (project, allowed, _frame, id) => controller.remove(project, id, allowed))
  handle('run-presets-reorder', (project, _allowed, _frame, ids) => controller.reorder(project, ids))
  handle('run-start-order-save', (project, allowed, _frame, input, knownIds) => controller.saveOrder(project, input, allowed, knownIds))
  handle('run-start-order-resume', (project, allowed, frame, action, config) => withConfirmation(project, allowed, frame, 'resume-order', action, config,
    approve => controller.resumeBatch(project, action, allowed, approve)))
  async function withConfirmation(project, allowed, frame, action, id, config, execute) {
    const key = JSON.stringify([project.worktreeKey, action, id])
    const previous = confirms.get(key)
    confirms.delete(key)
    const confirmed = previous?.frame === frame && config?.[previous.question.type === 'needsConfirm' ? 'confirmCustom' : 'confirmInstall'] === true
    const approved = confirmed ? previous.approved : new Set()
    if (confirmed) approved.add(`${previous.question.type}:${previous.question.key}`)
    const approve = question => approved.has(`${question.type}:${question.key}`)
    try { return await execute(approve) }
    catch (error) {
      if (!(error instanceof RunConfirmation) || !allowed()) throw error
      confirms.set(key, { approved, frame, question: error })
      return { [error.type]: { command: error.command } }
    }
  }
  for (const action of ['start', 'restart', 'stop']) handle(`run-preset-${action}`, (project, allowed, frame, id, config) => {
    return withConfirmation(project, allowed, frame, action, id, config, approve => action === 'start'
      ? controller.startOne(project, id, config?.dependencies, allowed, approve)
      : controller.act(project, id, action, { allowed, approve }))
  })
  function batchScope(project, config) {
    if (config?.presetIds !== undefined) {
      if (config.bundleId !== undefined) throw new Error('묶음과 구성을 한 번에 선택할 수 없습니다.')
      return { selected: controller.presetSelection(project, config.presetIds) }
    }
    return config?.bundleId === undefined ? {} : { selected: controller.bundleSelection(project, { id: config.bundleId }) }
  }
  handle('run-preset-start-all', (project, allowed, frame, config) => {
    const scope = batchScope(project, config)
    // Keep confirmations attached to both the bundle and the presets being started.
    const key = [config?.bundleId ?? null, scope.selected ?? null]
    return withConfirmation(project, allowed, frame, 'start-all', key, config,
      approve => controller.startAll(project, allowed, approve, scope))
  })
  handle('run-preset-stop-all', (project, allowed, _frame, config) => controller.stopAll(project, allowed, batchScope(project, config)))
  handle('run-preset-bundle-save', (project, allowed, _frame, bundle) => controller.saveBundle(project, bundle, allowed))
  handle('run-preset-bundle-delete', (project, allowed, _frame, id) => controller.removeBundle(project, id, allowed))
  handle('run-preset-errors', (project, _allowed, _frame, id) => controller.errors(project, id))
  handle('run-preset-diagnosis', (project, allowed, _frame, id) => controller.diagnosis(project, id, allowed))
  handle('run-preset-open-diagnostic-source', (project, allowed, _frame, id, suggestionId, kind) =>
    controller.openDiagnosticSource(project, id, suggestionId, kind, allowed, openDiagnosticFile))
  handle('run-preset-apply-suggestion', (project, allowed, _frame, id, request) => controller.applySuggestion(project, id, request, allowed))
  handle('run-preset-maven-pin-status', (project, _allowed, _frame, id) => controller.mavenPinStatus(project, id))
  for (const action of ['export', 'delete']) handle(`run-preset-${action}-maven-pin`, (project, allowed, frame, id, config) =>
    withConfirmation(project, allowed, frame, `${action}-maven-pin`, id, config,
      approve => controller.changeMavenPin(project, id, action, allowed, approve)))
  handle('run-preset-dismiss-proposal', (project, allowed, _frame, id, proposalId) => controller.dismissProposal(project, id, proposalId, allowed))
  handle('run-preset-send-preview', (project, _allowed, frame, id, note) => {
    const text = controller.sendPreview(project, id, note)
    const key = previewKey(project, id)
    const token = createHash('sha256').update(JSON.stringify([randomUUID(), key, text])).digest('hex')
    previews.set(token, { frame, key, text })
    if (previews.size > MAX_SEND_PREVIEWS) previews.delete(previews.keys().next().value)
    return { text, token }
  })
  handle('run-preset-send', (project, allowed, frame, id, agentId, token) => {
    const preview = previews.get(token)
    if (!preview || preview.frame !== frame || preview.key !== previewKey(project, id)) throw new Error(MISSING_PREVIEW)
    return controller.send(project, id, agentId, allowed, () => {
      if (!previews.delete(token)) throw new Error(MISSING_PREVIEW)
      return preview.text
    })
  })
  return { clearConfirmations() { confirms.clear(); previews.clear() } }
}

module.exports = { createRunPresets, registerRunPresetIpc, resolveProject, withSubject }
