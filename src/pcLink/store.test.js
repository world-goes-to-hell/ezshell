import { afterEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const { createPcLinkStore, DEFAULT_PORT } = require('./store.js')

const folders = []
const storeFrom = (saved) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-link-store-'))
  folders.push(folder)
  const filePath = path.join(folder, 'pc-link.json')
  if (saved) fs.writeFileSync(filePath, JSON.stringify(saved))
  return createPcLinkStore({ filePath, sealer: { seal: (text) => text, unseal: (text) => text } })
}

afterEach(() => {
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true })
})

describe('the port PC linking listens on', () => {
  it('is not one another ezShell server listens on by default', () => {
    const others = [
      require('../remoteAccess/accessStore.js').DEFAULT_PORT,
      require('../assistantApi/config.js').DEFAULT_PORT,
      require('../mcp/mcpConfig.js').DEFAULT_PORT
    ]

    expect(others).not.toContain(DEFAULT_PORT)
  })

  it('moves a saved 8723, which the AI assistant API also uses, to the new default', () => {
    expect(storeFrom({ enabled: true, port: 8723 }).port).toBe(DEFAULT_PORT)
  })

  it('keeps any other saved port', () => {
    expect(storeFrom({ enabled: true, port: 9100 }).port).toBe(9100)
  })
})
