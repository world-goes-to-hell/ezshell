// Local, opt-in structured sessions. Only the main process owns CLI pipes and protocol ids.
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')

function executable(kind, env) {
  const win = process.platform === 'win32'
  const search = env[Object.keys(env).find(key => key.toUpperCase() === 'PATH')] || ''
  for (const dir of search.split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue
    const candidates = [path.join(dir, kind + (win ? '.exe' : ''))]
    // npm puts a .cmd on the PATH and the program beside it
    if (win && kind === 'claude') candidates.push(path.join(dir, 'node_modules/@anthropic-ai/claude-code/bin/claude.exe'))
    if (win && kind === 'codex') {
      const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
      const root = path.join(dir, 'node_modules/@openai/codex')
      for (const base of [path.join(root, 'node_modules/@openai/codex-win32-' + process.arch), root]) {
        for (const sub of ['bin', 'codex']) candidates.push(path.join(base, 'vendor', arch + '-pc-windows-msvc', sub, 'codex.exe'))
      }
    }
    for (const file of candidates) if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file
  }
  throw new Error(kind + ' 공식 CLI 실행 파일을 찾지 못했습니다. 설치와 PATH를 확인하세요.')
}

const authError = '공식 CLI에서 구독 계정으로 직접 로그인한 뒤 다시 시도하세요.'
function createSdkSession({ kind, cwd, env, changed, killTrees, launch = spawn, resolve = executable }) {
  if (!['claude', 'codex'].includes(kind)) throw new Error('지원하지 않는 SDK입니다.')
  const claude = kind === 'claude'
  const forbidden = claude
    ? /^(ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL|PROFILE)|CLAUDE_CODE_(OAUTH_TOKEN|USE_BEDROCK|USE_VERTEX|USE_FOUNDRY))$/i
    : /^(OPENAI_API_KEY|CODEX_API_KEY|OPENAI_BASE_URL|CODEX_ACCESS_TOKEN)$/i
  if (Object.keys(env).some(k => forbidden.test(k) && env[k])) {
    throw new Error('API 키 또는 외부 인증 설정이 감지됐습니다. 구독 로그인 전용 SDK 세션을 열 수 없습니다.')
  }
  const file = resolve(kind, env)
  const messages = []
  let child, timer, startup, sessionId, prompt, request, pending, revision = 0, serial = 0
  let completion = null
  let status = 'idle'
  const snapshot = () => ({ kind, cwd, status, messages: messages.slice(), request: request?.view, revision })
  function publish(next = status) {
    status = next
    revision++
    clearTimeout(timer)
    timer = null
    changed(status)
  }
  function append(role, text) {
    if (!text) return
    messages.push({ role, text: String(text).slice(0, 64000) })
    if (messages.length > 100) messages.shift()
  }
  function delta(text, id, final = false) {
    if (typeof text !== 'string' || !text) return
    const last = messages.at(-1)
    if (last?.role === 'assistant' && last.id === id) {
      messages[messages.length - 1] = { ...last, text: (final ? text : last.text + text).slice(0, 64000) }
    } else {
      append('assistant', text)
      messages.at(-1).id = id
    }
    if (!timer) timer = setTimeout(() => publish(), 80)
  }
  function dispose() {
    const proc = child
    child = pending = request = prompt = null
    clearTimeout(startup)
    clearTimeout(timer)
    timer = null
    if (proc && proc.exitCode == null) {
      if (proc.pid) killTrees([proc.pid])
      try { proc.kill() } catch { /* already stopped */ }
    }
  }
  function fail(message) {
    dispose()
    append('notice', message)
    publish('error')
  }
  function write(packet) {
    if (!child?.stdin.writable) return fail('CLI 연결이 종료됐습니다.')
    child.stdin.write(JSON.stringify(packet) + '\n')
  }
  function rpc(method, params) {
    pending = { id: ++serial, method }
    write({ ...pending, params })
  }
  function ask(id, label, details, respond, questions) {
    if (request) return respond(false)
    const description = JSON.stringify(details ?? {}, null, 2)
    if (description.length > 64000) {
      append('notice', '요청 내용을 모두 표시할 수 없어 허용하지 않았습니다.')
      respond(false)
      publish()
      return
    }
    request = { id, view: { key: randomUUID(), label, details: description, questions }, respond }
    publish('blocked')
  }
  function cancelRequest(id) {
    if (request && request.id === id) {
      request = null
      publish('working')
    }
  }
  function submit() {
    if (!prompt) return
    const text = prompt
    prompt = null
    clearTimeout(startup)
    if (claude) {
      write({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: sessionId || '' })
    } else rpc('turn/start', { threadId: sessionId, input: [{ type: 'text', text }] })
  }
  function finish(error) {
    request = null
    const last = messages.at(-1)
    if (!error && last?.role === 'assistant') {
      completion = { id: randomUUID(), time: Date.now(), text: last.text.replace(/\s+/g, ' ').trim().slice(0, 160) }
    }
    if (error) append('notice', error)
    publish(error ? 'error' : 'idle')
  }
  function onClaude(msg) {
    if (msg.type === 'control_cancel_request') return cancelRequest(msg.request_id)
    if (msg.session_id) sessionId = msg.session_id
    if (msg.type === 'control_request') {
      const r = msg.request
      const respond = (allow, answers) => write({ type: 'control_response', response: {
        subtype: 'success', request_id: msg.request_id, response: allow
          ? { behavior: 'allow', updatedInput: answers ? { ...r.input, answers } : r.input }
          : { behavior: 'deny', message: '사용자가 거절했습니다.' }
      } })
      if (r?.subtype !== 'can_use_tool') return respond(false)
      const questions = r.tool_name === 'AskUserQuestion' ? r.input?.questions?.map(q => ({ id: q.question, text: q.question, options: q.options?.map(o => o.label) })) : undefined
      return ask(msg.request_id, r.tool_name, r.input, respond, questions)
    }
    if (msg.type === 'stream_event') {
      const e = msg.event
      if (e?.delta?.type === 'text_delta') delta(e.delta.text, 'c' + serial + ':' + e.index)
      if (e?.type === 'message_start') serial++
    }
    if (msg.type === 'assistant') {
      for (const [i, block] of (msg.message?.content || []).entries()) {
        if (block.type === 'text') delta(block.text, 'c' + serial + ':' + i, true)
        if (block.type === 'tool_use') append('tool', block.name)
      }
    }
    if (msg.type === 'result') {
      if (!msg.is_error && msg.result && messages.at(-1)?.role !== 'assistant') append('assistant', msg.result)
      finish(msg.is_error || msg.subtype !== 'success' ? 'Claude 작업을 완료하지 못했습니다. 구독 한도와 CLI 상태를 확인하세요.' : null)
    }
  }
  function onCodex(msg) {
    const p = msg.params || {}
    if (msg.method && msg.id != null) {
      if (p.threadId && p.threadId !== sessionId) {
        return write({ id: msg.id, error: { code: -32602, message: 'Unknown thread' } })
      }
      const respond = result => write({ id: msg.id, result })
      if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(msg.method)) {
        return ask(msg.id, p.command ? '명령 실행' : '파일 변경', p,
          allow => respond({ decision: allow ? 'accept' : 'decline' }))
      }
      if (msg.method === 'item/tool/requestUserInput') {
        return ask(msg.id, '질문', p, (allow, answers) => respond({ answers: allow
          ? Object.fromEntries(Object.entries(answers).map(([key, text]) => [key, { answers: [text] }])) : {} }),
        p.questions.map(q => ({ id: q.id, text: q.question, options: q.options?.map(o => o.label) })))
      }
      return write({ id: msg.id, error: { code: -32601, message: 'Unsupported request' } })
    }
    if (pending && msg.id === pending.id) {
      const { method } = pending
      pending = null
      if (msg.error) return fail('Codex 요청 실패 (' + method + '). 로그인과 CLI 버전을 확인하세요.')
      if (method === 'initialize') {
        write({ method: 'initialized' })
        return rpc('account/read', { refreshToken: false })
      }
      if (method === 'account/read') {
        if (msg.result?.account?.type !== 'chatgpt') return fail(authError)
        const options = { cwd, modelProvider: 'openai', approvalPolicy: 'on-request', sandbox: 'workspace-write' }
        return sessionId ? rpc('thread/resume', { ...options, threadId: sessionId }) : rpc('thread/start', options)
      }
      if (method.startsWith('thread/')) {
        sessionId = msg.result?.thread?.id
        if (!sessionId) return fail('Codex 대화를 열 수 없습니다.')
        return submit()
      }
      return
    }
    if (!sessionId || p.threadId !== sessionId) return
    if (msg.method === 'serverRequest/resolved') return cancelRequest(p.requestId)
    if (msg.method === 'item/agentMessage/delta') delta(p.delta, p.itemId)
    if (msg.method === 'item/completed' && p.item.type === 'agentMessage') delta(p.item.text, p.item.id, true)
    if (msg.method === 'item/started' && ['commandExecution','fileChange','mcpToolCall'].includes(p.item.type)) {
      append('tool', p.item.command || p.item.tool || '파일 변경')
      publish()
    }
    if (msg.method === 'turn/completed') finish(p.turn.status === 'completed' ? null : 'Codex 작업이 중단되거나 실패했습니다.')
  }
  function start(args, authCheck = false) {
    const proc = child = launch(file, args, { cwd, env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] })
    let buffer = ''
    const broken = () => { if (child === proc) fail('CLI 연결이 종료됐습니다. 설치와 로그인을 확인하세요.') }
    proc.on('error', broken)
    proc.stdin.on('error', broken)
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', chunk => {
      if (proc !== child) return
      buffer += chunk
      if (buffer.length > 8 * 1024 * 1024) return fail('CLI 응답이 너무 큽니다.')
      if (authCheck) return
      let end
      while ((end = buffer.indexOf('\n')) >= 0 && child === proc) {
        const line = buffer.slice(0, end).trim()
        buffer = buffer.slice(end + 1)
        if (line) {
          try { (claude ? onClaude : onCodex)(JSON.parse(line)) }
          catch { return fail('CLI 응답 형식을 확인할 수 없습니다. CLI를 업데이트하세요.') }
        }
      }
    })
    proc.on('close', code => {
      if (proc !== child) return
      child = null
      if (!authCheck) {
        if (status === 'working' || request) fail('응답을 받기 전에 CLI가 종료됐습니다.')
        return
      }
      try {
        const auth = JSON.parse(buffer)
        if (code || !auth.loggedIn || auth.authMethod !== 'claude.ai' || auth.apiProvider !== 'firstParty') return fail(authError)
        const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
          '--include-partial-messages', '--permission-prompt-tool', 'stdio']
        if (env.EZSHELL_AGENT_MCP_CONFIG) args.push('--mcp-config', env.EZSHELL_AGENT_MCP_CONFIG)
        if (sessionId) args.push('--resume', sessionId)
        start(args)
        submit()
      } catch { fail(authError) }
    })
  }
  function begin() {
    startup = setTimeout(() => fail('CLI 시작 시간이 초과됐습니다.'), 45000)
    if (claude) return start(['auth', 'status'], true)
    const args = ['app-server', '--listen', 'stdio://']
    if (env.EZSHELL_AGENT_MCP_SCRIPT && env.EZSHELL_CLI_EXE) {
      const mcp = 'mcp_servers.ezshell-cli-mcp.'
      for (const setting of ['command=' + JSON.stringify(env.EZSHELL_CLI_EXE),
        "args=['-e','require(process.env.EZSHELL_AGENT_MCP_SCRIPT).run()']", "env.ELECTRON_RUN_AS_NODE='1'",
        "env_vars=['EZSHELL_AGENT_PIPE','EZSHELL_AGENT_TOKEN','EZSHELL_AGENT_MCP_SCRIPT']"]) args.push('-c', mcp + setting)
    }
    start(args)
    rpc('initialize', { clientInfo: { name: 'ezshell', title: 'ezShell', version: '1.0.0' }, capabilities: { experimentalApi: true } })
  }
  function command(action) {
    if (action?.type === 'read') return snapshot()
    if (action?.type === 'stop' && ['working', 'blocked'].includes(status)) {
      dispose()
      finish('사용자가 작업을 중지했습니다.')
    } else if (action?.type === 'send' && !['working', 'blocked'].includes(status) &&
      typeof action.text === 'string' && action.text.trim() && action.text.length <= 16000) {
      prompt = action.text
      completion = null
      append('user', prompt)
      publish('working')
      try { if (child) submit(); else begin() } catch { fail('CLI를 시작하지 못했습니다.') }
    } else if (action?.type === 'answer' && request && request.view.key === action.key && typeof action.allow === 'boolean') {
      const answers = request.view.questions && action.allow ? Object.fromEntries(request.view.questions.map(q => [q.id, action.answers?.[q.id]])) : undefined
      if (answers && !Object.values(answers).every(s => typeof s === 'string' && s.trim() && s.length <= 4000)) return null
      const { respond } = request
      request = null
      publish('working')
      respond(action.allow, answers)
    } else return null
    return snapshot()
  }
  return { command, dispose, get completion() { return completion }, get sessionId() { return sessionId } }
}

module.exports = { createSdkSession, executable }
