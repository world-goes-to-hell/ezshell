// The list a linked PC sends is input: only what the window draws is taken from it, as short text.
const MAX_ENTRIES = 2000
const COLOR = /^#[0-9a-f]{3,8}$/i

const text = (value) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 100) : '')
const idOf = (value) => (typeof value === 'string' && value !== '' && value.length <= 200 && !/[\u0000-\u001f]/.test(value) ? value : null)
const colorOf = (value) => (typeof value === 'string' && COLOR.test(value) ? value : null)
const nameOf = (value) => text(value) || '이름 없음'
const LOCAL_SHELL = /^local:\d+$/
const AGENT_KINDS = new Set(['claude', 'codex', 'antigravity'])

const agentsOf = (list) => (Array.isArray(list) ? list : [])
  .slice(0, MAX_ENTRIES)
  .filter((agent) => agent && typeof agent.shellId === 'string' && LOCAL_SHELL.test(agent.shellId) && AGENT_KINDS.has(agent.kind))
  .map((agent) => ({ shellId: agent.shellId, kind: agent.kind, name: nameOf(agent.name), role: text(agent.role) || null, status: text(agent.status) || 'unknown', folder: text(agent.folderName) || null, waitingApproval: agent.waitingApproval === true }))

const entries = (list, shape) => (Array.isArray(list) ? list : [])
  .slice(0, MAX_ENTRIES)
  .filter((entry) => entry && typeof entry === 'object' && idOf(entry.id))
  .map(shape)

/** @returns {{ folders: object[], sessions: object[], tabs: object[], agents: object[] }} */
function cleanPeerList(list) {
  return {
    folders: entries(list?.folders, (folder) => ({ id: folder.id, name: nameOf(folder.name), parentId: idOf(folder.parentId) })),
    sessions: entries(list?.sessions, (session) => ({ id: session.id, name: nameOf(session.name), folderId: idOf(session.folderId), folder: text(session.folder), color: colorOf(session.color) })),
    tabs: entries(list?.tabs, (tab) => ({ id: tab.id, name: nameOf(tab.name), folder: text(tab.folder) || null, color: colorOf(tab.color), connected: tab.connected === true })),
    agents: agentsOf(list?.agents)
  }
}

const PLACE_KEY = /^[\w-]{20,100}$/

/** Where the other PC lets a new agent start: keys and names */
const cleanPlaces = (list) => (Array.isArray(list) ? list : [])
  .slice(0, 100)
  .filter((place) => place && typeof place.key === 'string' && PLACE_KEY.test(place.key))
  .map((place) => ({ key: place.key, name: nameOf(place.name), kinds: (Array.isArray(place.kinds) ? place.kinds : []).filter((kind) => AGENT_KINDS.has(kind)).slice(0, 3) }))
  .filter((place) => place.kinds.length > 0)

module.exports = { cleanPeerList, cleanPlaces, PLACE_KEY, AGENT_KINDS }
