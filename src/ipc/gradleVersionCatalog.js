// A plugin declared through Gradle's default version catalog (gradle/libs.versions.toml):
// build.gradle then says `alias(libs.plugins.spring.boot)` and never names the plugin id.
const fs = require('node:fs/promises')
const path = require('node:path')
const { resolveLocalPreviewPath } = require('../agentChat/localPreview.js')

const MAX_CATALOG_BYTES = 256 * 1024
// A module is rarely deeper than this below its build root
const MAX_LEVELS = 5

// `spring-boot`, `spring_boot` and `spring.boot` are all `libs.plugins.spring.boot`
const accessor = alias => alias.replace(/[-_.]/g, '.')
const quoted = value => /^["']([^"']*)["']/.exec(value)?.[1]

// A rich version ({ strictly | require | prefer }) counts as what it names
const richVersion = value => /\b(?:strictly|require|prefer)\s*=\s*["']([^"']*)["']/.exec(value)?.[1]

// What one [plugins] value holds: { id = "…", version… } or "id:version"
function pluginFields(value) {
  if (!value.startsWith('{')) {
    const [id, version] = quoted(value)?.split(':') ?? []
    return { id, version }
  }
  return {
    id: /\bid\s*=\s*["']([^"']*)["']/.exec(value)?.[1],
    ref: /\bversion(?:\s*\.\s*ref|\s*=\s*\{[^}]*\bref)\s*=\s*["']([^"']*)["']/.exec(value)?.[1],
    version: /\bversion\s*=\s*(?:\{[^}]*?\b(?:strictly|require|prefer)\s*=\s*)?["']([^"']*)["']/.exec(value)?.[1]
  }
}

// One `id` | `version` | `version.ref` line of a plugin written over several lines
const pluginField = (field, value) => field === 'version.ref' ? { ref: quoted(value) }
  : field === 'id' ? { id: quoted(value) }
    : value.startsWith('{') ? { ref: /\bref\s*=\s*["']([^"']*)["']/.exec(value)?.[1], version: richVersion(value) }
      : { version: quoted(value) }

/** The aliases that stand for `pluginId`: accessor under `libs.plugins` → declared version ('' when none) */
function pluginAliases(toml, pluginId) {
  const plugins = new Map()
  const versions = new Map()
  const add = (alias, fields) => {
    const name = accessor(alias)
    const found = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
    plugins.set(name, { ...plugins.get(name), ...found })
  }
  let table = ''
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('#')) continue
    const header = /^\[\s*([^\]]+?)\s*\]\s*(?:#.*)?$/.exec(line)
    if (header) { table = header[1]; continue }
    const entry = /^["']?([\w.-]+?)["']?\s*=\s*(.+)$/.exec(line)
    if (!entry) continue
    const [, key, value] = entry
    if (table === 'versions') {
      versions.set(accessor(key), value.startsWith('{') ? richVersion(value) : quoted(value))
    } else if (table.startsWith('plugins.')) {
      // [plugins.alias] followed by id = "..."
      add(table.slice('plugins.'.length), pluginField(key, value))
    } else if (table === 'plugins') {
      // alias = { ... } | alias = "id:version" | alias.id = "..."
      const dotted = /^(.+)\.(id|version\.ref|version)$/.exec(key)
      if (dotted) add(dotted[1], pluginField(dotted[2], value))
      else add(key, pluginFields(value))
    }
  }
  return new Map([...plugins]
    .filter(([, plugin]) => plugin.id === pluginId)
    .map(([name, { ref, version }]) => [name, (ref ? versions.get(accessor(ref)) : version) ?? '']))
}

/** The accessors of `aliases` a build script uses (comment lines do not count) */
function referencedPlugins(script, aliases) {
  // Only comments that start a line: a glob such as '**/*.class' also holds the two characters
  const code = script.replace(/^\s*\/\*[\s\S]*?\*\//gm, '').replace(/^\s*\/\/.*$/gm, '')
  return [...code.matchAll(/\blibs\s*\.\s*plugins\s*\.\s*([A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)/g)]
    .map(([, name]) => name.replace(/\.(?:get|asProvider)$/, ''))
    .filter(name => aliases.has(name))
}

async function readLocalText(file) {
  const entry = await resolveLocalPreviewPath(file).catch(() => null)
  if (!entry?.stat.isFile() || entry.stat.size > MAX_CATALOG_BYTES) return null
  return fs.readFile(entry.path, 'utf8').catch(() => null)
}

const exists = file => fs.lstat(file).then(() => true, () => false)

/** The catalog of the build `folder` belongs to: its own, or the one at the build root above it */
async function readVersionCatalog(folder) {
  let current = folder
  for (let level = 0; level < MAX_LEVELS; level++) {
    const text = await readLocalText(path.join(current, 'gradle', 'libs.versions.toml'))
    if (text !== null) return text
    const roots = await Promise.all(['settings.gradle', 'settings.gradle.kts', '.git'].map(name => exists(path.join(current, name))))
    const parent = path.dirname(current)
    if (roots.some(Boolean) || parent === current) return ''
    current = parent
  }
  return ''
}

/**
 * The versions a script's catalog references declare for `pluginId` (empty when it uses none).
 * `readCatalog` is only called for a script that refers to the catalog's plugins.
 */
async function catalogPluginVersions(script, pluginId, readCatalog) {
  if (!/\blibs\s*\.\s*plugins\s*\./.test(script)) return []
  const aliases = pluginAliases(await readCatalog(), pluginId)
  return referencedPlugins(script, aliases).map(name => aliases.get(name))
}

module.exports = { pluginAliases, referencedPlugins, readVersionCatalog, catalogPluginVersions }
