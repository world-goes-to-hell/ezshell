// Talks to the disk index service (native/indexer, docs/plan/2026-12-01-disk-index-service.md) through
// `ezshell-indexer.exe bridge`, a child process running as the user. The bridge checks that the pipe is
// served by the registered service before relaying, so this side only exchanges JSON lines on its
// stdin/stdout. Loaded by main.js at runtime (copied to out/main/src): CommonJS, no Electron.

const childProcess = require('child_process')
const readline = require('readline')

const TIMEOUT_MS = 3000
// A search answer is at most 500 paths; past this a line is not one the bridge would send
const MAX_LINE = 4 * 1024 * 1024
const EXIT_STATES = { 3: 'off', 4: 'stopped', 5: 'refused', 6: 'lost' }

/** What a bridge exit code says about the service */
function bridgeExitState(code) {
  return EXIT_STATES[code] ?? 'error'
}

class DiskIndexError extends Error {
  constructor(state, message) {
    super(message)
    this.state = state
  }
}

function createDiskIndexClient({ exePath, spawn = childProcess.spawn, timeoutMs = TIMEOUT_MS }) {
  let child = null
  let nextId = 1
  const pending = new Map()

  function failAll(error) {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer)
      reject(error)
    }
    pending.clear()
  }

  function start() {
    const started = spawn(exePath, ['bridge'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    let lastError = null
    const lines = readline.createInterface({ input: started.stdout, crlfDelay: Infinity })
    lines.on('line', line => {
      if (line.length > MAX_LINE) return
      let answer
      try { answer = JSON.parse(line) } catch { return }
      if (!answer || typeof answer !== 'object') return
      if (answer.id === null && typeof answer.bridge === 'number') {
        lastError = answer
        return
      }
      const waiting = pending.get(answer.id)
      if (!waiting) return
      pending.delete(answer.id)
      clearTimeout(waiting.timer)
      waiting.resolve(answer)
    })
    const ended = (code) => {
      if (child === started) child = null
      lines.close()
      const state = bridgeExitState(typeof code === 'number' ? code : lastError?.bridge)
      failAll(new DiskIndexError(state, lastError?.error || `색인기 연결이 끝났습니다 (${state})`))
    }
    started.on('exit', ended)
    started.on('error', error => {
      if (child === started) child = null
      failAll(new DiskIndexError('error', `색인기를 실행하지 못했습니다: ${error.message}`))
    })
    started.stdin.on('error', () => undefined)
    return started
  }

  /** Sends one request; resolves with the service's answer (which may carry `error`) */
  function request(op, fields = {}) {
    if (!child) child = start()
    const id = nextId++
    const current = child
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new DiskIndexError('timeout', '색인기가 3초 안에 답하지 않았습니다.'))
        // The bridge answers in order: a late answer would be taken for the next request
        if (child === current) child = null
        current.kill()
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer })
      current.stdin.write(JSON.stringify({ ...fields, id, op }) + '\n')
    })
  }

  function close() {
    const current = child
    child = null
    failAll(new DiskIndexError('closed', '색인기 연결을 닫았습니다.'))
    if (current) current.kill()
  }

  return { request, close }
}

module.exports = { createDiskIndexClient, bridgeExitState, DiskIndexError }
