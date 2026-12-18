// Agent messages kept on disk (docs/plan/2026-11-29-agent-message-storage.md). Until 2.42.3 the messages lived
// only in memory, 500 at most, handed over across updates: a long day filled the list and every send stopped.
// Now each message is also written here, encrypted like the sessions (the master password, AES-256-GCM),
// one file per day (`YYYY-MM-DD.enc`) so removing old days is removing files. While the app is locked nothing
// is read and writes wait in memory. Messages of an earlier run come back as history only (agent ids are
// numbered again each run, so they never go into a new agent's inbox).
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const cryptoUtil = require('../crypto.js')

const DEFAULT_LIMIT = 5000
const MIN_LIMIT = 100
const MAX_LIMIT = 100000
const DEFAULT_RETENTION_DAYS = 30
const MAX_RETENTION_DAYS = 3650
const FLUSH_MS = 1000
const DAY_MS = 24 * 60 * 60 * 1000
const SHARD = /^(\d{4}-\d{2}-\d{2})\.enc$/
const MAX_SHARD_BYTES = 64 * 1024 * 1024
const MAX_TEXT = 8000
const ID = /^[\w.:-]{1,100}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/

function cleanSettings(raw) {
  const limit = Number.isInteger(raw?.limit) ? Math.min(MAX_LIMIT, Math.max(MIN_LIMIT, raw.limit)) : DEFAULT_LIMIT
  const days = raw?.retentionDays
  const retentionDays = days === 0 ? 0 : Number.isInteger(days) ? Math.min(MAX_RETENTION_DAYS, Math.max(1, days)) : DEFAULT_RETENTION_DAYS
  return { limit, retentionDays }
}

const text = (value, max) => typeof value === 'string' && value.length <= max ? value : null
const stamp = value => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null

/** One stored message, checked field by field (the file is ours, but a damaged or old one must not break the app) */
function cleanRecord(raw) {
  if (!raw || typeof raw !== 'object' || !ID.test(raw.id ?? '') || !ID.test(raw.from ?? '') || !ID.test(raw.to ?? '')) return null
  const sentAt = stamp(raw.sentAt)
  const body = text(raw.text, MAX_TEXT)
  if (!sentAt || body === null) return null
  const record = { id: raw.id, from: raw.from, to: raw.to, text: body, sentAt, read: raw.read === true, seenAt: stamp(raw.seenAt) }
  if (ID.test(raw.replyTo ?? '')) record.replyTo = raw.replyTo
  if (text(raw.requestId, 100)) record.requestId = raw.requestId
  if (raw.replyStatus === 'completed' || raw.replyStatus === 'deferred') record.replyStatus = raw.replyStatus
  if (raw.urgent === true) record.urgent = true
  if (raw.via === 'assistant') record.via = 'assistant'
  if (text(raw.fromRole, 40)) record.fromRole = raw.fromRole
  if (text(raw.toRole, 40)) record.toRole = raw.toRole
  if (text(raw.runId, 64)) record.runId = raw.runId
  if (Array.isArray(raw.attachments)) {
    const attachments = raw.attachments.slice(0, 10).flatMap(file =>
      text(file?.name, 4096) && Number.isSafeInteger(file.size) && file.size >= 0 ? [{ name: file.name, size: file.size }] : [])
    if (attachments.length) record.attachments = attachments
  }
  if (text(raw.project?.key, 4096) && text(raw.project?.name, 300)) record.project = { key: raw.project.key, name: raw.project.name }
  // The day file it belongs to, fixed when first written: a change of time zone must not put it in two files
  if (DAY.test(raw.day ?? '')) record.day = raw.day
  return record
}

const dayOf = sentAt => {
  const at = new Date(sentAt)
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`
}
const newestFirst = (a, b) => b.sentAt - a.sentAt || (a.id < b.id ? 1 : -1)

function createAgentMessageStore({ dir, now = () => Date.now(), timers = { setTimeout, clearTimeout }, io = fs, onChange = () => {} }) {
  const settingsFile = path.join(dir, 'settings.json')
  let settings = null
  let password = null
  // This run's salt and key: derived once, so a write every second does not run PBKDF2 every second
  const writeSalt = crypto.randomBytes(64)
  let writeKey = null
  let writeKeyValue = null
  const readKeys = new Map()
  // +1 on every unlock, lock and discard: a write that awaited a key checks it is still in the same unlocked span
  let epoch = 0
  // Day files that exist but could not be read (damaged, another password): moved aside before that day is written
  const unreadable = new Set()
  // Every stored message while unlocked; while locked only the ones not written yet
  const records = new Map()
  let loaded = false
  let loading = null
  const dirtyDays = new Set()
  let timer = null

  const readSettings = () => {
    if (!settings) {
      try { settings = cleanSettings(JSON.parse(io.readFileSync(settingsFile, 'utf8'))) } catch { settings = cleanSettings(null) }
    }
    return settings
  }
  function writeAtomic(file, data) {
    io.mkdirSync(dir, { recursive: true })
    const temp = file + '.tmp'
    io.writeFileSync(temp, data)
    io.renameSync(temp, file)
  }
  const shardFiles = () => {
    try { return io.readdirSync(dir).filter(name => SHARD.test(name)) } catch { return [] }
  }
  const keyFor = salt => {
    if (!readKeys.has(salt)) readKeys.set(salt, cryptoUtil.deriveKeyAsync(password, Buffer.from(salt, 'hex')))
    return readKeys.get(salt)
  }

  async function load() {
    const at = epoch
    const found = []
    const failed = new Set()
    for (const name of shardFiles()) {
      const day = SHARD.exec(name)[1]
      try {
        const file = path.join(dir, name)
        if (io.statSync(file).size > MAX_SHARD_BYTES) throw new Error('too big')
        const sealed = JSON.parse(io.readFileSync(file, 'utf8'))
        if (typeof sealed?.salt !== 'string' || !/^[0-9a-f]{128}$/.test(sealed.salt)) throw new Error('not sealed')
        const key = await keyFor(sealed.salt)
        if (epoch !== at) return
        const list = JSON.parse(cryptoUtil.decryptWithKey(sealed, key))
        if (!Array.isArray(list)) throw new Error('not a list')
        for (const item of list) {
          const record = cleanRecord(item)
          if (record) found.push({ ...record, day: record.day ?? day })
        }
      } catch {
        if (epoch !== at) return
        // A damaged day or one sealed with another password: not shown, and moved aside before that day is written
        failed.add(day)
      }
    }
    if (epoch !== at) return
    unreadable.clear()
    for (const day of failed) unreadable.add(day)
    // Messages written while locked are newer than the files
    for (const record of found) if (!records.has(record.id)) records.set(record.id, record)
    loaded = true
    schedule()
  }

  function schedule() {
    if (timer || !dirtyDays.size || !password || !loaded) return
    timer = timers.setTimeout(() => { timer = null; void flush() }, FLUSH_MS)
    timer?.unref?.()
  }

  const recordDay = record => record.day ?? dayOf(record.sentAt)
  /** Writes the given days, each complete in memory (only days dirtied while loaded are given) */
  function writeDays(key, days) {
    const byDay = new Map(Array.from(days, day => [day, []]))
    for (const record of records.values()) byDay.get(recordDay(record))?.push(record)
    for (const [day, list] of byDay) {
      const file = path.join(dir, day + '.enc')
      try {
        if (unreadable.has(day)) {
          try { io.renameSync(file, `${file}.unreadable-${now()}`) } catch { /* gone */ }
          unreadable.delete(day)
        }
        if (!list.length) {
          try { io.unlinkSync(file) } catch { /* already gone */ }
        } else {
          list.sort((a, b) => a.sentAt - b.sentAt)
          writeAtomic(file, JSON.stringify(cryptoUtil.encryptWithKey(JSON.stringify(list), key, writeSalt)))
        }
        dirtyDays.delete(day)
      } catch {
        // Kept dirty: written again with the next change
      }
    }
  }

  function deriveWriteKey() {
    if (!writeKey) {
      const current = cryptoUtil.deriveKeyAsync(password, writeSalt)
      writeKey = current
      void current.then(key => { if (writeKey === current) writeKeyValue = key }).catch(() => {})
    }
    return writeKey
  }

  async function flush() {
    if (!password || !loaded || !dirtyDays.size) return
    const at = epoch
    const key = await deriveWriteKey()
    // Locked (or locked and unlocked again) meanwhile: a day in memory may be only part of its file
    if (epoch !== at || !password || !loaded) return
    writeDays(key, new Set(dirtyDays))
  }

  /** Quitting: no time to wait for the key, so it is derived here when this run has not derived it yet */
  function flushNow() {
    if (!password || !loaded || !dirtyDays.size) return
    writeDays(writeKeyValue ?? cryptoUtil.deriveKey(password, writeSalt), new Set(dirtyDays))
  }

  function forget(predicate) {
    let removed = 0
    for (const record of [...records.values()]) {
      if (!predicate(record)) continue
      records.delete(record.id)
      dirtyDays.add(recordDay(record))
      removed++
    }
    if (removed) {
      schedule()
      onChange()
    }
    return removed
  }

  const matches = ({ project, before, all }) => record =>
    all === true || (typeof project === 'string' && record.project?.key === project) ||
    (stamp(before) !== null && record.sentAt < before)

  return {
    settings: () => ({ ...readSettings() }),
    setSettings(next) {
      settings = cleanSettings({ ...readSettings(), ...next })
      try { writeAtomic(settingsFile, JSON.stringify(settings)) } catch { /* kept for this run */ }
      return { ...settings }
    },
    /** Unlocked: read the days written before and start writing */
    unlock(nextPassword) {
      if (typeof nextPassword !== 'string' || !nextPassword) return Promise.resolve()
      if (password === nextPassword && (loaded || loading)) return loading ?? Promise.resolve()
      password = nextPassword
      epoch++
      writeKey = null
      writeKeyValue = null
      readKeys.clear()
      loading = load().finally(() => { loading = null })
      return loading
    },
    /** Locked: what is ready is written now, the rest waits in memory; nothing read from disk stays decrypted */
    lock() {
      if (timer) timers.clearTimeout(timer)
      timer = null
      // The days dirty now are complete in memory (loaded) and may still be written with this unlock's key. A day
      // dirtied later, while locked, holds only its new messages and waits for the next unlock's load.
      const days = new Set(dirtyDays)
      const lockedAt = epoch + 1
      if (loaded && days.size) {
        if (writeKeyValue) writeDays(writeKeyValue, days)
        else if (writeKey) void writeKey.then(key => { if (epoch === lockedAt) writeDays(key, days) }).catch(() => {})
      }
      epoch = lockedAt
      password = null
      readKeys.clear()
      for (const record of [...records.values()]) if (!days.has(recordDay(record))) records.delete(record.id)
      loaded = false
    },
    ready: () => loading ?? Promise.resolve(),
    loaded: () => loaded,
    /** A message sent or changed (read, answered) */
    put(raw) {
      const record = cleanRecord(raw)
      if (!record) return false
      // A later change keeps the day file and the project of the first save
      const earlier = records.get(record.id)
      record.day = earlier?.day ?? record.day ?? dayOf(record.sentAt)
      if (earlier?.project) record.project = earlier.project
      records.set(record.id, record)
      dirtyDays.add(record.day)
      schedule()
      return true
    },
    /**
     * Over the count or past the retention: the oldest go first. `keep(id)` protects this run's mail still waiting.
     */
    prune(keep = () => false) {
      const { limit, retentionDays } = readSettings()
      let removed = 0
      if (retentionDays) {
        const cutoff = now() - retentionDays * DAY_MS
        removed += forget(record => record.sentAt < cutoff && !keep(record.id))
      }
      const over = records.size - limit
      if (over > 0) {
        const oldest = [...records.values()].filter(record => !keep(record.id)).sort((a, b) => a.sentAt - b.sentAt).slice(0, over)
        const gone = new Set(oldest.map(record => record.id))
        removed += forget(record => gone.has(record.id))
      }
      return removed
    },
    /** Earlier messages, newest first: the ones not in `live` (this run's list), before the given one */
    history({ before = null, limit = 200, live = new Set(), search = '' } = {}) {
      const words = String(search).toLowerCase().split(/\s+/).filter(Boolean)
      const list = [...records.values()].filter(record => !live.has(record.id) &&
        (!before || record.sentAt < before.sentAt || (record.sentAt === before.sentAt && record.id < before.id)) &&
        words.every(word => [record.text, record.fromRole, record.toRole, record.from, record.to, record.project?.name]
          .some(field => typeof field === 'string' && field.toLowerCase().includes(word))))
      list.sort(newestFirst)
      const page = list.slice(0, Math.max(1, Math.min(500, limit)))
      return { messages: page.map(record => ({ ...record })), more: list.length > page.length }
    },
    /** For the settings: how many, how big on disk, and the projects to remove by */
    stats() {
      let bytes = 0
      for (const name of shardFiles()) {
        try { bytes += io.statSync(path.join(dir, name)).size } catch { /* gone */ }
      }
      const projects = new Map()
      for (const record of records.values()) {
        if (!record.project) continue
        const entry = projects.get(record.project.key) ?? { key: record.project.key, name: record.project.name, count: 0 }
        entry.count++
        projects.set(record.project.key, entry)
      }
      return { loaded, count: records.size, bytes, projects: [...projects.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko')) }
    },
    /** How many a removal would take: by project, sent before a time, or all */
    count: filter => [...records.values()].filter(matches(filter ?? {})).length,
    remove(filter, keep = () => false) {
      const match = matches(filter ?? {})
      return forget(record => match(record) && !keep(record.id))
    },
    /** The master password was reset: the files can never be read again */
    discardAll() {
      if (timer) timers.clearTimeout(timer)
      timer = null
      epoch++
      records.clear()
      dirtyDays.clear()
      unreadable.clear()
      password = null
      writeKey = null
      writeKeyValue = null
      readKeys.clear()
      loaded = false
      for (const name of shardFiles()) {
        try { io.unlinkSync(path.join(dir, name)) } catch { /* gone */ }
      }
    },
    flush,
    flushNow
  }
}

module.exports = { createAgentMessageStore, cleanSettings, cleanRecord, DEFAULT_LIMIT, MIN_LIMIT, MAX_LIMIT }
