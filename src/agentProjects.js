const path = require('node:path')
const { isLocalFilePath } = require('./localKeyPath.js')

// The agents of one project, for the screens that send work to an agent (quick capture, the browser tab's
// element request). A project is a repository's main checkout, so its linked worktrees come under it; a
// folder outside Git is a project of its own.

const MAX_FOLDER = 4096
const keyOf = folder => path.normalize(folder).toLowerCase()
// A project made for a Git repository carries a hidden mark: not enumerable, so the picker page's JSON and
// the objects' shape stay as they were
const REPOSITORY = Symbol.for('ezshell.agentProjects.repository')
const isRepositoryProject = project => project?.[REPOSITORY] === true

// A folder name alone is often generic (backend, frontend), so the parent folder comes with it: "shop / backend".
function projectName(folder) {
  const name = path.basename(folder)
  if (!name) return folder
  const parent = path.basename(path.dirname(folder))
  return parent ? `${parent} / ${name}` : name
}

/** `repoFolders(folder)` gives the repository top and then its worktrees, the main checkout first ([] outside Git) */
async function projectFolder(folder, repoFolders) {
  return (await projectPlace(folder, repoFolders)).folder
}

/** The project folder, and whether it is a Git repository (only a repository gathers the ones nested in it) */
async function projectPlace(folder, repoFolders) {
  const [top, main] = await repoFolders(folder)
  const found = main ?? top
  return found ? { folder: found, repo: true } : { folder, repo: false }
}

const strictlyInside = (child, parent) => {
  const relative = path.relative(keyOf(parent), keyOf(child))
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

/**
 * The outermost listed repository holding a repository folder (mbris-new for mbris-new/backend, a repository
 * of its own), as the sidebar lists that folder's tabs under the local work it is in (2026-11-29 user report).
 * A folder outside Git gathers nothing: a shell in the home folder must not take every project below it.
 */
function enclosingRepository(place, repositories) {
  if (!place.repo) return place.folder
  let outer = place.folder
  for (const candidate of repositories) if (strictlyInside(outer, candidate)) outer = candidate
  return outer
}

async function agentProjects(agents, repoFolders) {
  const folders = new Map()
  const projects = new Map()
  const places = await Promise.all(agents.map(agent => {
    const key = keyOf(agent.cwd)
    if (!folders.has(key)) folders.set(key, projectPlace(agent.cwd, repoFolders))
    return folders.get(key)
  }))
  const repositories = places.filter(place => place.repo).map(place => place.folder)
  agents.forEach((agent, index) => {
    const folder = enclosingRepository(places[index], repositories)
    const key = keyOf(folder)
    if (!projects.has(key)) {
      const project = { folder, name: projectName(folder), agents: [] }
      if (places[index].repo) Object.defineProperty(project, REPOSITORY, { value: true })
      projects.set(key, project)
    }
    projects.get(key).agents.push(agent)
  })
  return [...projects.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko') || a.folder.localeCompare(b.folder, 'ko'))
}

/**
 * The listed project a folder belongs to, or null. The folder comes from the screen (where a browser tab was
 * opened), so only a local absolute path is looked up: Git never runs on a network or device path.
 */
async function preferredProject(projects, folder, repoFolders) {
  if (typeof folder !== 'string' || folder.length > MAX_FOLDER || !isLocalFilePath(folder) || !path.isAbsolute(folder)) return null
  const place = await projectPlace(folder, repoFolders).catch(() => ({ folder, repo: false }))
  // A repository nested in a listed repository project counts as that project (as agentProjects groups them)
  const key = keyOf(enclosingRepository(place, projects.filter(isRepositoryProject).map(project => project.folder)))
  return projects.find(project => keyOf(project.folder) === key)?.folder ?? null
}

module.exports = { agentProjects, projectFolder, preferredProject, projectName }
