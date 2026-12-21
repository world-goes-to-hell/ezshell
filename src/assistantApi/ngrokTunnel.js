// The AI assistant API's public tunnel through ngrok, inside the app (the @ngrok/ngrok SDK: no
// separate program, no child process). The user's own free ngrok account gives a fixed address
// (`https://<name>.ngrok-free.dev`, `.ngrok-free.app` on older accounts); requests reach the API server on 127.0.0.1 with the caller's
// address in X-Forwarded-For. ngrok ends the TLS, so it can read what passes: the user agrees to
// that before it is switched on (controller.js). Design: docs/architecture/assistant-api.md
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.

const SIGNUP_URL = 'https://dashboard.ngrok.com/signup'
const AUTHTOKEN_URL = 'https://dashboard.ngrok.com/get-started/your-authtoken'
const VC_REDIST_URL = 'https://aka.ms/vs/17/release/vc_redist.x64.exe'
/** An authtoken as the ngrok dashboard shows it: letters, digits and underscores */
const AUTHTOKEN_PATTERN = /^[A-Za-z0-9_-]{20,200}$/
const TARGET_PATTERN = /^127\.0\.0\.1:\d{1,5}$/
const CLOSE_TIMEOUT_MS = 5000

class TunnelError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/** The ERR_NGROK_<n> code in an SDK error or a disconnection message, or null */
function ngrokCode(errorOrText) {
  const text = typeof errorOrText === 'string' ? errorOrText : `${errorOrText?.errorCode ?? ''} ${errorOrText?.message ?? ''}`
  const match = /ERR_NGROK_(\d+)/.exec(text)
  return match ? `ERR_NGROK_${match[1]}` : null
}

/** What went wrong, in words for the settings screen: never the SDK's own text (it may carry more than it should) */
function explain(errorOrText) {
  const code = ngrokCode(errorOrText)
  switch (code) {
    case 'ERR_NGROK_105':
    case 'ERR_NGROK_106':
    case 'ERR_NGROK_107':
    case 'ERR_NGROK_4018':
      return { code: 'BAD_AUTHTOKEN', message: 'ngrok authtoken 이 맞지 않습니다. ngrok 사이트에서 authtoken 을 다시 복사해 넣으세요.' }
    case 'ERR_NGROK_108':
      return { code, message: 'ngrok 계정의 동시 접속 한도에 도달했습니다. ngrok 대시보드에서 실행 중인 에이전트를 확인하세요. (ERR_NGROK_108)' }
    case 'ERR_NGROK_334':
      return { code, message: 'ngrok 공개 주소가 이미 사용 중입니다. 방금 연결을 끊었다면 잠시 후 AI 비서 API를 껐다 켜세요. 계속되면 ngrok 대시보드에서 해당 주소를 확인하세요. (ERR_NGROK_334)' }
    default: {
      const text = typeof errorOrText === 'string' ? errorOrText : errorOrText?.message ?? ''
      if (/dns|resolve|connect|timed? ?out|network|unreachable|refused/i.test(text)) {
        return { code: 'NETWORK', message: 'ngrok 에 연결하지 못했습니다. 인터넷 연결을 확인하세요. 연결되면 다시 이어집니다.' }
      }
      return { code: code ?? 'FAILED', message: `ngrok 터널을 열지 못했습니다${code ? ` (${code})` : ''}.` }
    }
  }
}

/**
 * @param {object} [options]
 * @param {() => object} [options.loadSdk] the @ngrok/ngrok module, loaded on first use only
 * @param {string} [options.appVersion]
 * @param {() => void} [options.onChange] the state moved (connected, reconnecting, closed)
 * @param {string} [options.platform]
 */
function createNgrokTunnel({ loadSdk = () => require('@ngrok/ngrok'), appVersion = '0.0.0', onChange = () => {}, platform = process.platform } = {}) {
  let sdk = null
  let loadError = null
  let session = null
  let listener = null
  /** `off`, `connecting`, `online`, `reconnecting` */
  let state = 'off'
  let url = null
  let lastError = null
  /** Bumped on every open and close: an open that a close overtook throws its session away */
  let generation = 0
  /** The last close still talking to ngrok: the next open waits for it, or the address may still be taken */
  let lastClosing = Promise.resolve()

  function setState(next, error = lastError) {
    if (state === next && error === lastError) return
    state = next
    lastError = error
    onChange()
  }

  /** The SDK, or a TunnelError saying why it cannot be loaded here */
  function load() {
    if (sdk) return sdk
    if (loadError) throw loadError
    try {
      sdk = loadSdk()
      return sdk
    } catch (error) {
      // On Windows its native part needs the Visual C++ runtime, which Electron does not bring
      const missingRuntime = platform === 'win32' && /specified module could not be found|VCRUNTIME|ERR_DLOPEN_FAILED/i.test(`${error?.code ?? ''} ${error?.message ?? ''}`)
      loadError = missingRuntime
        ? new TunnelError('NO_RUNTIME', 'ngrok 을 쓰려면 Microsoft Visual C++ 재배포 패키지(x64)가 필요합니다. 설치한 뒤 ezShell 을 다시 시작하세요.')
        : new TunnelError('NO_SDK', '이 설치본에서 ngrok 모듈을 불러오지 못했습니다.')
      throw loadError
    }
  }

  function availability() {
    try {
      load()
      return { ok: true }
    } catch (error) {
      return { ok: false, code: error.code, error: error.message }
    }
  }

  async function closeQuietly(target) {
    try {
      await target?.close()
    } catch {
      // Already gone
    }
  }

  /**
   * Connects with the user's authtoken and opens their endpoint (the account's own free address).
   * Nothing reaches the PC until forward() names where requests go.
   * @returns {Promise<{ url: string, host: string }>}
   */
  async function open({ authtoken }) {
    if (typeof authtoken !== 'string' || !AUTHTOKEN_PATTERN.test(authtoken)) throw new TunnelError('BAD_AUTHTOKEN', 'ngrok authtoken 형식이 아닙니다.')
    const ngrok = load()
    // Waits for an earlier close too: the same address is asked for again
    await close()
    const mine = ++generation
    setState('connecting', null)
    let made = null
    try {
      made = await new ngrok.SessionBuilder()
        .authtoken(authtoken)
        .clientInfo('ezShell', String(appVersion))
        // Lost connection (sleep, network change): keep trying, the address stays the same.
        // Returning false would end in an uncaught error in the main process.
        .handleDisconnection((_addr, error) => {
          if (mine === generation && session) setState('reconnecting', explain(String(error ?? '')).message)
          return true
        })
        .handleHeartbeat(() => {
          if (mine === generation && session && state === 'reconnecting') setState('online', null)
        })
        .connect()
      if (mine !== generation) throw new TunnelError('CLOSED', '터널을 여는 중에 닫았습니다.')
      // listen(false): no local socket of the SDK's own; forward() hands requests to the API server
      const opened = await made.httpEndpoint().listen(false)
      if (mine !== generation) {
        await closeQuietly(opened)
        throw new TunnelError('CLOSED', '터널을 여는 중에 닫았습니다.')
      }
      const address = new URL(String(opened.url() ?? ''))
      if (address.protocol !== 'https:' || !address.hostname) {
        await closeQuietly(opened)
        throw new TunnelError('FAILED', 'ngrok 이 공개 주소를 주지 않았습니다.')
      }
      session = made
      listener = opened
      url = `https://${address.host}`
      setState('online', null)
      return { url, host: address.host }
    } catch (error) {
      if (mine === generation) {
        await closeQuietly(made)
        const failure = error instanceof TunnelError ? error : (() => {
          const { code, message } = explain(error)
          return new TunnelError(code, message)
        })()
        setState('off', failure.code === 'CLOSED' ? null : failure.message)
        throw failure
      }
      await closeQuietly(made)
      throw error instanceof TunnelError ? error : new TunnelError('CLOSED', '터널을 여는 중에 닫았습니다.')
    }
  }

  /** Sends the endpoint's requests to `127.0.0.1:<port>` (the API server in tunnel mode), nowhere else */
  async function forward(target) {
    if (!TARGET_PATTERN.test(String(target))) throw new TunnelError('BAD_TARGET', '터널은 127.0.0.1 로만 보냅니다.')
    if (!listener) throw new TunnelError('CLOSED', '터널이 열려 있지 않습니다.')
    const current = listener
    const mine = generation
    let failure = null
    // It runs as long as the endpoint does: a quick failure is reported, a later one closes the tunnel
    const running = current.forward(target).then(
      () => {},
      error => {
        if (mine !== generation) return
        failure = explain(error).message
        // Only if nothing was opened while it closed: a newer tunnel keeps its own state
        void close().then(() => { if (generation === mine + 1) setState('off', failure) })
      }
    )
    await Promise.race([running, new Promise(resolve => setTimeout(resolve, 300))])
    if (failure || mine !== generation) throw new TunnelError('FAILED', failure ?? 'ngrok 터널로 요청을 보내지 못했습니다.')
  }

  /** Closes the endpoint and the session; the address is offline until the next open */
  async function close() {
    generation += 1
    const closingListener = listener
    const closingSession = session
    listener = null
    session = null
    url = null
    if (state !== 'off') setState('off', null)
    // Nothing open: an earlier close may still be letting go, and stays the one to wait for
    if (!closingListener && !closingSession) return lastClosing
    // Both at once, and not forever: a close stuck without network must not keep the session alive
    let timer = null
    const closing = Promise.race([
      Promise.allSettled([closeQuietly(closingListener), closeQuietly(closingSession)]),
      new Promise(resolve => { timer = setTimeout(resolve, CLOSE_TIMEOUT_MS); timer.unref?.() })
    ]).finally(() => clearTimeout(timer))
    lastClosing = closing
    await closing
  }

  return {
    open,
    forward,
    close,
    availability,
    status: () => ({ state, url, error: lastError })
  }
}

module.exports = { createNgrokTunnel, explain, ngrokCode, TunnelError, AUTHTOKEN_PATTERN, SIGNUP_URL, AUTHTOKEN_URL, VC_REDIST_URL }
