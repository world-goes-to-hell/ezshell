// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createRoutes, MESSAGES } from './routes.js'

/** A saved session whose server refuses to open the ports in `taken` */
function routesWith(taken) {
  const ended = []
  const client = {
    forwardIn: (host, port, done) => done(taken.has(port) ? new Error('refused') : undefined),
    unforwardIn: (host, port, done) => done()
  }
  const routes = createRoutes({
    findSession: () => ({ host: 'relay', username: 'u', password: 'p' }),
    hostKeys: { check: () => ({ status: 'trusted' }) },
    connect: async () => ({ client, clients: [{ end: () => ended.push(true) }] })
  })
  return { routes, ended }
}

const picker = (...ports) => () => ports.shift()

describe('findPublishPort', () => {
  it('tries another port when the server refuses one, and closes the connection', async () => {
    const { routes, ended } = routesWith(new Set([21000]))
    await expect(routes.findPublishPort('s1', picker(21000, 21001))).resolves.toBe(21001)
    expect(ended).toHaveLength(1)
  })

  it('says forwarding is not allowed when every port is refused', async () => {
    const { routes, ended } = routesWith(new Set([1, 2, 3, 4]))
    await expect(routes.findPublishPort('s1', picker(1, 2, 3, 4))).rejects.toThrow(MESSAGES.publish)
    expect(ended).toHaveLength(1)
  })
})
