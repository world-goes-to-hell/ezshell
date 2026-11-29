const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const APPROVAL_MS = 30_000
const MAX_ORIGINS = 500
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

function browserAgentUrl(value) {
  if (typeof value !== 'string' || value.length > 4096 || !/^https?:\/\//i.test(value) || /[\s\x00-\x1f\x7f]/.test(value)) return null
  try {
    const parsed = new URL(value)
    if (parsed.username || parsed.password || parsed.href.length > 4096) return null
    return parsed
  } catch { return null }
}

function publicBrowserUrl(value) {
  const url = browserAgentUrl(value)
  return url ? url.origin + url.pathname : ''
}

function createBrowserAgentAccess({ directory, notify, isLocked }) {
  const file = path.join(directory, 'browser-agent-origins.json')
  let stored = []
  try { stored = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}
  const validOrigin = value => browserAgentUrl(value)?.origin === value
  let origins = new Set(Array.isArray(stored) ? stored.filter(validOrigin).slice(0, MAX_ORIGINS) : [])
  const pending = new Map()

  function save(next) {
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      fs.writeFileSync(temporary, JSON.stringify([...next]), { mode: 0o600, flag: 'wx' })
      fs.renameSync(temporary, file)
      origins = next
    } finally {
      try { fs.unlinkSync(temporary) } catch {}
    }
  }

  function permits(url, once) {
    return Boolean(url && (LOOPBACK.has(url.hostname) || once?.has(url.origin) || origins.has(url.origin)))
  }

  async function allow(url, { actor, tabId = null, once, valid, signal }) {
    if (isLocked() || !valid() || signal.aborted || !url) return false
    if (permits(url, once)) return true
    const existing = [...pending.values()].find(item => item.actor === actor && item.request.tabId === tabId && item.request.origin === url.origin)
    if (existing) return existing.result
    if (pending.size >= 12) return false

    const id = randomUUID()
    const request = { id, origin: url.origin, agentId: actor.id, role: actor.role ?? null, tabId }
    const { promise: result, resolve } = Promise.withResolvers()
    const finish = accepted => {
      if (pending.get(id)?.finish !== finish) return
      pending.delete(id)
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      notify('browser-agent-permission-closed', id)
      resolve(accepted)
    }
    const abort = () => finish(false)
    const timer = setTimeout(abort, APPROVAL_MS)
    timer.unref?.()
    pending.set(id, { actor, request, valid, once, result, finish })
    signal.addEventListener('abort', abort, { once: true })
    notify('browser-agent-permission', request)
    return result
  }

  return {
    allow, permits,
    permissions: () => [...pending.values()].map(item => item.request),
    origins: () => [...origins].sort(),
    decide({ id, decision } = {}) {
      const item = pending.get(id)
      if (!item || isLocked() || !item.valid() || !['once', 'always', 'deny'].includes(decision)) return false
      if (decision === 'always') {
        const next = new Set(origins).add(item.request.origin)
        if (next.size > MAX_ORIGINS) return false
        save(next)
      } else if (decision !== 'deny') item.once.add(item.request.origin)
      item.finish(decision !== 'deny')
      return true
    },
    forget(origin) {
      if (!validOrigin(origin) || !origins.has(origin)) return false
      const next = new Set(origins)
      next.delete(origin)
      save(next)
      return true
    },
    clear() { for (const item of pending.values()) item.finish(false) }
  }
}

module.exports = { createBrowserAgentAccess, browserAgentUrl, publicBrowserUrl }
