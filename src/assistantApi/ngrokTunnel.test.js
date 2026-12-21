import { describe, expect, it, vi } from 'vitest'
import { createNgrokTunnel, explain } from './ngrokTunnel.js'

const AUTHTOKEN = '2abcDEFghiJKLmnoPQRstuVWXyz_0123456789abcdEFGH'
const PUBLIC = 'https://quiet-otter-12.ngrok-free.app'

/** The parts of @ngrok/ngrok the tunnel uses, recording what was asked of them */
function fakeSdk({ connect = null, url = PUBLIC, forward = null } = {}) {
  const seen = { authtoken: null, client: null, bind: undefined, forwardedTo: null, closed: [], handlers: {} }
  const listener = {
    url: () => url,
    forward: async (target) => {
      seen.forwardedTo = target
      if (forward) return forward()
      // Runs as long as the endpoint does
      return new Promise(() => {})
    },
    close: async () => { seen.closed.push('listener') }
  }
  const session = {
    httpEndpoint: () => ({ listen: async (bind) => { seen.bind = bind; return listener } }),
    close: async () => { seen.closed.push('session') }
  }
  class SessionBuilder {
    authtoken(value) { seen.authtoken = value; return this }
    clientInfo(type, version) { seen.client = `${type}/${version}`; return this }
    handleDisconnection(handler) { seen.handlers.disconnection = handler; return this }
    handleHeartbeat(handler) { seen.handlers.heartbeat = handler; return this }
    async connect() {
      if (connect) return connect()
      return session
    }
  }
  return { sdk: { SessionBuilder }, seen }
}

describe('ngrok tunnel', () => {
  it('opens the account\'s address without a local socket, and sends requests to 127.0.0.1 only', async () => {
    const { sdk, seen } = fakeSdk()
    const tunnel = createNgrokTunnel({ loadSdk: () => sdk, appVersion: '2.46.0' })
    await expect(tunnel.open({ authtoken: AUTHTOKEN })).resolves.toEqual({ url: PUBLIC, host: 'quiet-otter-12.ngrok-free.app' })
    expect(seen).toMatchObject({ authtoken: AUTHTOKEN, client: 'ezShell/2.46.0', bind: false })
    expect(tunnel.status()).toEqual({ state: 'online', url: PUBLIC, error: null })
    await expect(tunnel.forward('0.0.0.0:8723')).rejects.toMatchObject({ code: 'BAD_TARGET' })
    await expect(tunnel.forward('192.168.0.2:8723')).rejects.toMatchObject({ code: 'BAD_TARGET' })
    await tunnel.forward('127.0.0.1:51234')
    expect(seen.forwardedTo).toBe('127.0.0.1:51234')
    await tunnel.close()
    expect(seen.closed).toEqual(['listener', 'session'])
    expect(tunnel.status()).toEqual({ state: 'off', url: null, error: null })
  })

  it('refuses what is not an authtoken before loading the SDK', async () => {
    const loadSdk = vi.fn()
    const tunnel = createNgrokTunnel({ loadSdk })
    await expect(tunnel.open({ authtoken: 'short' })).rejects.toMatchObject({ code: 'BAD_AUTHTOKEN' })
    await expect(tunnel.open({ authtoken: `${AUTHTOKEN} --flag` })).rejects.toMatchObject({ code: 'BAD_AUTHTOKEN' })
    expect(loadSdk).not.toHaveBeenCalled()
  })

  it('tells a wrong authtoken in its own words, not the SDK\'s', async () => {
    const error = Object.assign(new Error(`authentication failed for ${AUTHTOKEN}\n\nERR_NGROK_105`), { errorCode: 'ERR_NGROK_105' })
    const { sdk } = fakeSdk({ connect: () => Promise.reject(error) })
    const tunnel = createNgrokTunnel({ loadSdk: () => sdk })
    const failure = await tunnel.open({ authtoken: AUTHTOKEN }).catch(caught => caught)
    expect(failure.code).toBe('BAD_AUTHTOKEN')
    expect(failure.message).not.toContain(AUTHTOKEN)
    expect(tunnel.status()).toMatchObject({ state: 'off', url: null })
    expect(tunnel.status().error).toContain('authtoken')
  })

  it('throws away a session that a close overtook', async () => {
    let finishConnect
    const { sdk, seen } = fakeSdk({ connect: () => new Promise(resolve => { finishConnect = resolve }) })
    const tunnel = createNgrokTunnel({ loadSdk: () => sdk })
    const opening = tunnel.open({ authtoken: AUTHTOKEN })
    await vi.waitFor(() => expect(finishConnect).toBeTypeOf('function'))
    expect(tunnel.status().state).toBe('connecting')
    await tunnel.close()
    const lateSession = { close: async () => { seen.closed.push('late session') }, httpEndpoint: () => { throw new Error('not opened') } }
    finishConnect(lateSession)
    await expect(opening).rejects.toMatchObject({ code: 'CLOSED' })
    expect(seen.closed).toEqual(['late session'])
    expect(tunnel.status()).toEqual({ state: 'off', url: null, error: null })
  })

  it('keeps reconnecting after a lost connection, and is online again at the next heartbeat', async () => {
    const onChange = vi.fn()
    const { sdk, seen } = fakeSdk()
    const tunnel = createNgrokTunnel({ loadSdk: () => sdk, onChange })
    await tunnel.open({ authtoken: AUTHTOKEN })
    // false would end in an uncaught error in the main process
    expect(seen.handlers.disconnection('connect.ngrok-agent.com:443', 'failed to dial: network unreachable')).toBe(true)
    expect(tunnel.status()).toMatchObject({ state: 'reconnecting', url: PUBLIC })
    seen.handlers.heartbeat(42)
    expect(tunnel.status()).toEqual({ state: 'online', url: PUBLIC, error: null })
    expect(onChange).toHaveBeenCalled()
  })

  it('reports a forward that fails at once, and closes', async () => {
    const { sdk, seen } = fakeSdk({ forward: () => Promise.reject(new Error('error forwarding: ERR_NGROK_8012')) })
    const tunnel = createNgrokTunnel({ loadSdk: () => sdk })
    await tunnel.open({ authtoken: AUTHTOKEN })
    await expect(tunnel.forward('127.0.0.1:51234')).rejects.toMatchObject({ code: 'FAILED' })
    await vi.waitFor(() => expect(tunnel.status().state).toBe('off'))
    expect(seen.closed).toEqual(['listener', 'session'])
  })

  it('opens again only after the last close let go of the address', async () => {
    const { sdk, seen } = fakeSdk()
    let releaseClose
    const tunnel = createNgrokTunnel({ loadSdk: () => sdk })
    await tunnel.open({ authtoken: AUTHTOKEN })
    const listener = await (await new sdk.SessionBuilder().connect()).httpEndpoint().listen(false)
    listener.close = () => new Promise(resolve => { releaseClose = () => { seen.closed.push('listener'); resolve() } })
    const closing = tunnel.close()
    const reopening = tunnel.open({ authtoken: AUTHTOKEN })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(tunnel.status().state).toBe('off')
    releaseClose()
    await closing
    await expect(reopening).resolves.toMatchObject({ url: PUBLIC })
  })

  it('says the Visual C++ runtime is missing when Windows cannot load the native part', async () => {
    const loadSdk = vi.fn(() => { throw Object.assign(new Error('The specified module could not be found.\\\\?\\C:\\app\\ngrok.win32-x64-msvc.node'), { code: 'ERR_DLOPEN_FAILED' }) })
    const tunnel = createNgrokTunnel({ loadSdk, platform: 'win32' })
    expect(tunnel.availability()).toMatchObject({ ok: false, code: 'NO_RUNTIME' })
    await expect(tunnel.open({ authtoken: AUTHTOKEN })).rejects.toMatchObject({ code: 'NO_RUNTIME' })
    // Not tried again on every look at the settings
    expect(loadSdk).toHaveBeenCalledTimes(1)
    const elsewhere = createNgrokTunnel({ loadSdk: () => { throw new Error('Cannot find module') }, platform: 'darwin' })
    expect(elsewhere.availability()).toMatchObject({ ok: false, code: 'NO_SDK' })
  })
})

it('explains the ngrok errors a user can do something about', () => {
  expect(explain({ errorCode: 'ERR_NGROK_108' })).toMatchObject({ code: 'ERR_NGROK_108', message: expect.stringContaining('동시 접속') })
  expect(explain({ message: 'endpoint is already online ERR_NGROK_334' })).toMatchObject({ code: 'ERR_NGROK_334', message: expect.stringContaining('공개 주소') })
  expect(explain({ message: 'failed to resolve connect.ngrok-agent.com' }).code).toBe('NETWORK')
  expect(explain({ message: 'something else ERR_NGROK_999' })).toEqual({ code: 'ERR_NGROK_999', message: 'ngrok 터널을 열지 못했습니다 (ERR_NGROK_999).' })
})
