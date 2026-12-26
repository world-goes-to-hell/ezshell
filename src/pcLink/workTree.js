// This PC's local work tree as a linked PC draws it: the window tells main what its sidebar shows
// (with the folders, which stay here), and only names, colours, branches and opaque ids are sent.
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.
const path = require('node:path')

const MAX_PROJECTS = 100
const MAX_WORKTREES = 30
const HEX = /^#[0-9a-f]{6}$/i

const text = (value) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 100) : '')
const isFolder = (value) => typeof value === 'string' && value.length <= 4096 && !value.includes('\0') && path.isAbsolute(value)

/** The window's snapshot, checked: what is not text, a safe colour or an absolute folder is left out */
function cleanWorkSnapshot(input) {
  return (Array.isArray(input) ? input : []).slice(0, MAX_PROJECTS).flatMap((project) => {
    const worktrees = (Array.isArray(project?.worktrees) ? project.worktrees : [])
      .slice(0, MAX_WORKTREES)
      .filter((tree) => isFolder(tree?.path))
      .map((tree) => ({ path: tree.path, branch: text(tree.branch) || null }))
    const name = text(project?.name)
    if (!name || worktrees.length === 0) return []
    const hue = Number.isFinite(project.hue) && project.hue >= 0 && project.hue <= 360 ? project.hue : 0
    const color = typeof project.color === 'string' && HEX.test(project.color) ? project.color : `oklch(66% 0.14 ${hue})`
    return [{ name, hue, color, isRepo: project.isRepo === true, isNested: project.isNested === true, worktrees }]
  })
}

const isInside = (folder, parent) => {
  const relative = path.relative(parent, folder)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

/**
 * @param {object} options
 * @param {object[]} options.projects a cleaned snapshot
 * @param {object[]} options.agents as agentBridge lists them
 * @param {(shellId: string) => string | null | undefined} options.cwdOf where an agent's shell started
 * @param {(folder: string) => string} options.keyOf the opaque id of a folder (the one places use)
 * @returns {{ works: object[], agents: object[] }} each agent with `work`: the worktree id, or null
 */
function shareWorks({ projects, agents, cwdOf, keyOf }) {
  const trees = projects.flatMap((project) => project.worktrees.map((tree) => tree.path))
    // The deepest folder first, as the sidebar gives a terminal to it
    .sort((a, b) => path.resolve(b).length - path.resolve(a).length)
  return {
    works: projects.map((project) => ({
      id: keyOf(project.worktrees[0].path),
      name: project.name,
      hue: project.hue,
      color: project.color,
      isRepo: project.isRepo,
      isNested: project.isNested,
      worktrees: project.worktrees.map((tree) => ({ id: keyOf(tree.path), name: path.basename(tree.path), branch: tree.branch }))
    })),
    agents: agents.map((agent) => {
      const cwd = cwdOf(agent.shellId)
      const tree = cwd ? trees.find((folder) => isInside(cwd, folder)) : undefined
      return { ...agent, work: tree ? keyOf(tree) : null }
    })
  }
}

module.exports = { cleanWorkSnapshot, shareWorks }
