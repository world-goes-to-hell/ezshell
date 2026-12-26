// Where a linked PC may start a new agent on this PC: folders an agent works or worked in, so the
// CLI does not stop at its "trust this folder" question and nothing new is opened up. The other PC
// gets names and opaque keys, never paths, and only what is listed here can be started.
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.
const path = require('node:path')
const { createProjectId } = require('../remoteAccess/projectId.js')

const KINDS = new Set(['claude', 'codex', 'antigravity'])
const MAX_PLACES = 30

/** Folders of one name are told apart by their parent's */
function named(found) {
  const counts = new Map()
  const base = (folder) => path.basename(folder) || folder
  for (const { folder } of found) counts.set(base(folder), (counts.get(base(folder)) ?? 0) + 1)
  return found.map(({ key, folder, kinds }) => ({
    key,
    name: counts.get(base(folder)) > 1 ? `${base(folder)} (${path.basename(path.dirname(folder))})` : base(folder),
    kinds: [...kinds]
  }))
}

/**
 * @param {object} deps
 * @param {() => object | null} deps.shells the local shells (src/localShell.js)
 * @param {() => Promise<{ sessions: object[] }>} deps.history the agent history, newest first
 * @param {(folder: string) => boolean} deps.isFolder a folder of this PC that exists
 */
function createAgentPlaces({ shells, history, isFolder, keyOf = createProjectId() }) {
  /** Open agents first, then the history: key → { key, folder, kinds } */
  async function collect() {
    const found = new Map()
    const add = (folder, kind) => {
      if (!KINDS.has(kind) || !folder) return
      const key = keyOf(folder)
      const place = found.get(key)
      if (place) place.kinds.add(kind)
      else if (found.size < MAX_PLACES && isFolder(folder)) found.set(key, { key, folder, kinds: new Set([kind]) })
    }
    const local = shells()
    for (const entry of local?.list() ?? []) {
      if (entry.exited) continue
      const running = local.agentOf(entry.id)
      if (running) add(running.cwd ?? entry.cwd, running.kind)
    }
    const listed = await history().catch(() => null)
    // A conversation of a named Claude account: the default one may not trust that folder
    for (const session of listed?.sessions ?? []) if (!session.claudeProfileId) add(session.cwd, session.agent)
    return found
  }

  return {
    list: async () => named([...(await collect()).values()]),
    /** The folder for a key and CLI this list holds, or null */
    async resolve(kind, key) {
      const place = (await collect()).get(key)
      return place?.kinds.has(kind) ? place.folder : null
    }
  }
}

module.exports = { createAgentPlaces, MAX_PLACES }
