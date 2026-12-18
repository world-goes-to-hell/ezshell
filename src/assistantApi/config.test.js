import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createAssistantApiConfig, DEFAULT_PORT } from './config.js'

let root
let filePath

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ezshell-assistant-config-test-'))
  filePath = path.join(root, 'assistant-api.json')
})

afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

it('starts off, on the default port, with no token', () => {
  expect(createAssistantApiConfig({ filePath }).get()).toEqual({
    enabled: false, port: DEFAULT_PORT, tokenHash: null, tokenCreatedAt: null, mode: 'tailnet', ngrokConsentAt: null, ngrokAuthtokenSealed: null
  })
})

it('keeps the connection mode, the consent and the sealed ngrok authtoken, and drops what is not one', () => {
  const config = createAssistantApiConfig({ filePath, now: () => 7 })
  expect(() => config.setMode('lan')).toThrow('연결 방식')
  config.setMode('ngrok')
  config.agreeToNgrok()
  expect(() => config.setNgrokAuthtokenSealed('not sealed!')).toThrow('authtoken')
  config.setNgrokAuthtokenSealed('c2VhbGVkLWJ5LXRoZS1vcw==')
  expect(createAssistantApiConfig({ filePath }).get()).toMatchObject({ mode: 'ngrok', ngrokConsentAt: 7, ngrokAuthtokenSealed: 'c2VhbGVkLWJ5LXRoZS1vcw==' })
  config.setNgrokAuthtokenSealed(null)
  expect(createAssistantApiConfig({ filePath }).get().ngrokAuthtokenSealed).toBe(null)
  fs.writeFileSync(filePath, JSON.stringify({ mode: 'public', ngrokAuthtokenSealed: 'plain token with spaces', ngrokConsentAt: 'yes' }))
  expect(createAssistantApiConfig({ filePath }).get()).toMatchObject({ mode: 'tailnet', ngrokConsentAt: null, ngrokAuthtokenSealed: null })
})

it('keeps only the hash of a token, and the newest token alone matches', () => {
  const config = createAssistantApiConfig({ filePath, now: () => 42 })
  const first = config.newToken()
  const second = config.newToken()
  const saved = fs.readFileSync(filePath, 'utf8')
  expect(saved).not.toContain(second)
  expect(config.get().tokenCreatedAt).toBe(42)
  expect(config.tokenMatches(second)).toBe(true)
  expect(config.tokenMatches(first)).toBe(false)
  expect(config.tokenMatches('')).toBe(false)
  expect(config.tokenMatches(undefined)).toBe(false)
  // Read again from the file
  expect(createAssistantApiConfig({ filePath }).tokenMatches(second)).toBe(true)
})

it('checks the port and ignores a damaged file', () => {
  const config = createAssistantApiConfig({ filePath })
  expect(() => config.setPort(80)).toThrow('포트')
  config.setPort(9000)
  config.setEnabled(true)
  expect(createAssistantApiConfig({ filePath }).get()).toMatchObject({ enabled: true, port: 9000 })
  fs.writeFileSync(filePath, '{broken')
  expect(createAssistantApiConfig({ filePath }).get().enabled).toBe(false)
})
