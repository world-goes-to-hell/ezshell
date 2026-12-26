// A linked PC sees this PC's run configurations and starts or stops them. Only what this PC saved runs:
// a command it never confirmed here is refused (src/ipc/runPresets.js asks and nothing answers), and the
// other PC gets names and states, never a command or a path.
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.

/** Reading a folder's project runs Git: not again with every list */
const PROJECT_MS = 60_000
const ACTIONS = new Set(['start', 'restart', 'stop'])
const NOT_LISTED = '그 PC 의 실행 구성이 바뀌었습니다. 새로 고친 뒤 다시 해 주세요.'
const CONFIRM_THERE = '실행할 명령을 확인해야 합니다. 그 PC 에서 한 번 실행해 주세요.'
const FAILED = '실행 구성을 바꾸지 못했습니다. 그 PC 에서 확인해 주세요.'

/**
 * @param {object} deps
 * @param {{ projectOf: Function, summary: Function, startOne: Function, act: Function }} deps.runs createRunPresets
 * @param {(treeId: string) => string | null} deps.folderOf the folder of a worktree of the work tree
 */
function createPeerRuns({ runs, folderOf, now = Date.now }) {
  const projects = new Map()

  async function projectAt(folder) {
    const known = projects.get(folder)
    if (known && now() - known.at < PROJECT_MS) return known.project
    const project = runs.projectOf(folder)
    projects.set(folder, { at: now(), project })
    // A folder that could not be read is looked at again next time
    project.catch(() => projects.delete(folder))
    return project
  }

  async function list(treeId) {
    const folder = folderOf(treeId)
    if (!folder) return []
    try {
      return runs.summary(await projectAt(folder))
    } catch {
      return []
    }
  }

  async function act(treeId, presetId, action, isAllowed) {
    const folder = folderOf(treeId)
    if (!folder || !ACTIONS.has(action) || !isAllowed()) return { ok: false, error: NOT_LISTED }
    try {
      const project = await projectAt(folder)
      if (!runs.summary(project).some((preset) => preset.id === presetId) || !isAllowed()) return { ok: false, error: NOT_LISTED }
      const result = action === 'start'
        ? await runs.startOne(project, presetId, undefined, isAllowed)
        : await runs.act(project, presetId, action, { allowed: isAllowed })
      return result?.needsDependencies
        ? { ok: false, error: `먼저 켜야 하는 구성이 있습니다: ${result.needsDependencies.join(', ')}` }
        : { ok: true }
    } catch (error) {
      return { ok: false, error: error?.type === 'needsConfirm' || error?.type === 'needsInstall' ? CONFIRM_THERE : FAILED }
    }
  }

  return { list, act }
}

module.exports = { createPeerRuns }
