// Which folders on this PC the workspace panel may read files from
// (docs/plan/2026-11-19-workspace-files-and-git-details.md). The window does not choose freely:
// a root is accepted when it is, or is inside, a folder main already knows: the folder an open local
// shell started in, that folder's Git repository, or a worktree of that repository.
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS and free of Electron imports.
const fs = require('fs')
const path = require('path')
const { isLocalFilePath } = require('../localKeyPath.js')

const MESSAGES = {
  root: '이 폴더는 작업 공간에서 열 수 없습니다 (열려 있는 로컬 터미널의 폴더나 그 Git 저장소만).',
  path: '열 수 없는 경로입니다.',
  outside: '작업 폴더 밖의 파일은 열 수 없습니다.',
  repo: '이 저장소에서는 커밋할 수 없습니다 (열려 있는 로컬 터미널의 Git 저장소와 그 안의 저장소만).'
}

// A repository's .git folder holds hooks and config that run programs on the next Git command (the
// panel can commit): the workspace never opens anything in it
const inGitFolder = (value) => value.split(/[\\/]/).some(part => part.toLowerCase() === '.git')

class LocalPathError extends Error {
  constructor(userMessage) {
    super(userMessage)
    this.userMessage = userMessage
  }
}

const REPO_CACHE_MS = 10000
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/
const sameOrInside = (parent, child) => {
  const relative = path.relative(parent, child)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}
const key = (value) => (process.platform === 'win32' ? value.toLowerCase() : value)

async function realDirectory(value) {
  if (typeof value !== 'string' || !isLocalFilePath(value) || CONTROL.test(value)) throw new LocalPathError(MESSAGES.root)
  try {
    const real = await fs.promises.realpath(path.normalize(value))
    if (!(await fs.promises.stat(real)).isDirectory()) throw new LocalPathError(MESSAGES.root)
    return real
  } catch (error) {
    throw error instanceof LocalPathError ? error : new LocalPathError(MESSAGES.root)
  }
}

/** Resolve a relative path inside an already authorized, canonical root. */
async function resolveInsideRoot(base, relative) {
  if (typeof relative !== 'string' || CONTROL.test(relative) || path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) {
    throw new LocalPathError(MESSAGES.path)
  }
  const joined = path.join(base, relative)
  const real = await fs.promises.realpath(joined).catch(() => null)
  if (!real) throw new LocalPathError(MESSAGES.path)
  if (!sameOrInside(key(base), key(real))) throw new LocalPathError(MESSAGES.outside)
  // A link, `.git.` or a short name (GIT~1) can resolve to `.git`.
  if (inGitFolder(relative) || inGitFolder(real)) throw new LocalPathError(MESSAGES.path)
  return { root: base, path: real, relative: path.relative(base, real) }
}

/**
 * `knownFolders()` gives (or resolves with) the folders main knows: the open local shells' start and
 * current folders.
 * `repoFolders(folder)` gives the repository top and its worktrees for a folder ([] outside Git).
 */
function createLocalRoots({ knownFolders, repoFolders, now = Date.now }) {
  // A folder's repository and worktrees, asked of Git at most every 10 seconds. A question still running
  // is shared: the panel opens with several requests at once (docs/fix/2026-11-29-workspace-root-check-slow.md)
  const repoCache = new Map()
  function repoFoldersOf(folder, refresh) {
    const cached = repoCache.get(folder)
    if (cached && (cached.running || (!refresh && now() - cached.at < REPO_CACHE_MS))) return cached.list
    const entry = { at: now(), running: true, list: null }
    entry.list = Promise.resolve().then(() => repoFolders(folder)).catch(() => []).finally(() => {
      entry.running = false
      entry.at = now()
    })
    repoCache.delete(folder)
    repoCache.set(folder, entry)
    if (repoCache.size > 50) repoCache.delete(repoCache.keys().next().value)
    return entry.list
  }

  /** The real paths of the open shells' folders: no Git needed */
  async function shellFolders() {
    const listed = new Set((await knownFolders()).filter(folder => typeof folder === 'string' && isLocalFilePath(folder)))
    const real = await Promise.all([...listed].map(folder => fs.promises.realpath(folder).catch(() => null)))
    return [...new Set(real.filter(Boolean))]
  }

  /** The repositories (top folders and worktrees) of the shell folders, all asked at the same time */
  async function repositoriesOf(folders, refresh = false) {
    const lists = await Promise.all(folders.map(folder => repoFoldersOf(folder, refresh)))
    const extras = [...new Set(lists.flat())]
    const real = await Promise.all(extras.map(extra => fs.promises.realpath(extra).catch(() => null)))
    return [...new Set(real.filter(Boolean))]
  }

  /** The real path of an accepted root; a LocalPathError otherwise */
  async function resolveRoot(root, { refreshWorktreesOnMiss = false } = {}) {
    const real = await realDirectory(root)
    const within = folder => sameOrInside(key(folder), key(real))
    const folders = await shellFolders()
    // Most requests are a shell's folder or below it: answered without starting Git
    if (folders.some(within)) return real
    if ((await repositoriesOf(folders)).some(within)) return real
    // A just-created worktree can appear in Git's picker before this cache expires.
    if (refreshWorktreesOnMiss && (await repositoriesOf(folders, true)).some(within)) return real
    throw new LocalPathError(MESSAGES.root)
  }

  /**
   * A path inside an accepted root, given relative to it ('' is the root itself). Links are followed
   * and the real path must still be inside the root.
   */
  async function resolveInside(root, relative) {
    return resolveInsideRoot(await resolveRoot(root), relative)
  }

  /**
   * A root the panel may commit in: inside a repository of a folder main knows (an open shell's
   * repository, its worktrees, a repository nested in them). Reading is allowed more widely (any folder
   * under a shell's folder); writing is not, so a shell in a home folder does not open every repository
   * below it to commits.
   */
  async function resolveRepoRoot(root) {
    const real = await resolveRoot(root)
    if ((await repositoriesOf(await shellFolders())).some(repo => sameOrInside(key(repo), key(real)))) return real
    throw new LocalPathError(MESSAGES.repo)
  }

  return { resolveRoot, resolveInside, resolveRepoRoot }
}

module.exports = { createLocalRoots, LocalPathError, MESSAGES, sameOrInside, realDirectory, resolveInsideRoot }
