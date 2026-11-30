// New local terminals see programs installed after the app started (docs/plan/2026-11-30-fresh-path-for-shells.md).
// Windows hands a process the environment of its start; a program installed later (gortex, 2026-11-30 user
// report) adds its folder to the PATH in the registry, which a running app never reads again. Before a local
// shell opens, the user and machine PATH are read from the registry and the folders the app's PATH lacks are
// appended to it (process.env, so every shell, task and tool the app starts gets them). Nothing is removed and
// the existing order stays: a folder put in front by whoever started the app keeps its place.
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS and free of Electron imports.
const { execFile } = require('child_process')

const B = String.fromCharCode(92)
const KEYS = {
  machine: ['HKLM', 'SYSTEM', 'CurrentControlSet', 'Control', 'Session Manager', 'Environment'].join(B),
  user: ['HKCU', 'Environment'].join(B)
}
const CODE_PAGE_KEY = ['HKLM', 'SYSTEM', 'CurrentControlSet', 'Control', 'Nls', 'CodePage'].join(B)
const QUERY_TIMEOUT_MS = 2000
const MAX_AGE_MS = 3000
// reg.exe prints in the OEM code page; the ones TextDecoder knows (others keep their ASCII folders only)
const DECODERS = { 949: 'euc-kr', 932: 'shift_jis', 936: 'gbk', 950: 'big5', 866: 'ibm866', 874: 'windows-874', 65001: 'utf-8' }

/** The Path value of a `reg query … /v Path` answer, or null */
function parseRegistryPath(text) {
  for (const line of String(text).split(/\r?\n/)) {
    const found = /^\s+Path\s+(REG_EXPAND_SZ|REG_SZ)\s+(.*)$/i.exec(line)
    if (found) return { value: found[2].trim(), expand: found[1].toUpperCase() === 'REG_EXPAND_SZ' }
  }
  return null
}

/** `%NAME%` replaced from `env` (any case, as Windows does); an unknown name stays as written */
function expandVariables(value, env) {
  const keys = Object.keys(env)
  return value.replace(/%([^%;]+)%/g, (whole, name) => {
    const key = keys.find(item => item.toUpperCase() === name.toUpperCase())
    return key !== undefined && typeof env[key] === 'string' ? env[key] : whole
  })
}

const cleanEntry = entry => entry.trim().replace(/^"(.*)"$/, '$1')
const entryKey = entry => {
  const clean = cleanEntry(entry)
  const trimmed = /^[A-Za-z]:[\\/]+$/.test(clean) ? clean.slice(0, 3) : clean.replace(/[\\/]+$/, '')
  return trimmed.toLowerCase()
}
// Only folders on a drive: a relative entry would resolve against each shell's folder, an unexpanded or
// undecodable one names no folder, and a network path would be searched (and sent credentials) on each command
const usable = entry => /^[A-Za-z]:[\\/]/.test(entry) && !entry.includes('%') && !entry.includes('�')

/** `current` with the folders of `additions` it lacks appended; `added` lists them */
function mergePathLists(current, additions, delimiter = ';') {
  const entries = String(current ?? '').split(delimiter).filter(entry => entry.trim())
  const known = new Set(entries.map(entryKey))
  const added = []
  for (const raw of additions) {
    const entry = cleanEntry(raw)
    if (!usable(entry) || known.has(entryKey(entry))) continue
    known.add(entryKey(entry))
    added.push(entry)
  }
  return { path: [...entries, ...added].join(delimiter), added }
}

function decodeRegistryOutput(bytes, codePage) {
  const label = DECODERS[String(codePage).trim()]
  if (label) {
    try { return new TextDecoder(label).decode(bytes) } catch { /* fall through to ASCII */ }
  }
  // Unknown code page: bytes past ASCII are not trusted, so they become U+FFFD and their folders are skipped
  return Buffer.from(bytes).toString('latin1').replace(/[\u0080-￿]/g, '�')
}

function regQuery(key, value) {
  return new Promise((resolve, reject) => {
    execFile('reg', ['query', key, '/v', value], { encoding: 'buffer', windowsHide: true, timeout: QUERY_TIMEOUT_MS }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
  })
}

/** The default `query(scope)`: reg.exe, decoded with the OEM code page (read once) */
function registryQuery() {
  let codePage = null
  const oemCodePage = () => {
    codePage ??= regQuery(CODE_PAGE_KEY, 'OEMCP')
      .then(out => /OEMCP\s+REG_SZ\s+(\d+)/i.exec(out.toString('latin1'))?.[1] ?? '')
      .catch(() => '')
    return codePage
  }
  return async scope => {
    const [out, page] = await Promise.all([regQuery(KEYS[scope], 'Path'), oemCodePage()])
    return parseRegistryPath(decodeRegistryOutput(out, page))
  }
}

/**
 * `refresh()` appends the registry PATH folders `env` lacks (machine first, then user, as Windows orders them).
 * A read in flight is shared and one younger than `maxAgeMs` is reused; a failed read changes nothing.
 */
function createPathRefresher({ platform = process.platform, env = process.env, query = null, now = Date.now, maxAgeMs = MAX_AGE_MS, enabled = true } = {}) {
  let read = query
  let pending = null
  let last = null
  const none = { added: [] }

  async function apply() {
    read ??= registryQuery()
    const [machine, user] = await Promise.all(['machine', 'user'].map(scope => read(scope).catch(() => null)))
    const additions = [machine, user].flatMap(found => {
      if (!found?.value) return []
      return (found.expand ? expandVariables(found.value, env) : found.value).split(';')
    })
    const key = Object.keys(env).find(name => name.toUpperCase() === 'PATH') ?? 'Path'
    const merged = mergePathLists(env[key], additions)
    if (merged.added.length) env[key] = merged.path
    return { added: merged.added }
  }

  function refresh() {
    if (platform !== 'win32' || !enabled) return Promise.resolve(none)
    if (pending) return pending
    if (last && now() - last.at < maxAgeMs) return Promise.resolve(last.result)
    pending = apply().catch(() => none).then(result => {
      last = { at: now(), result }
      pending = null
      return result
    })
    return pending
  }

  return { refresh }
}

module.exports = { createPathRefresher, decodeRegistryOutput, expandVariables, mergePathLists, parseRegistryPath }
