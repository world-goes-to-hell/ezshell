// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createRocketChatSettings } from './settings.js'

function fixture({ sealAvailable = true, saveWorks = true } = {}) {
  let stored = null
  const sealer = {
    isAvailable: () => sealAvailable,
    seal: text => Buffer.from(`sealed:${text}`).toString('base64'),
    unseal: sealed => Buffer.from(sealed, 'base64').toString().replace(/^sealed:/, '')
  }
  const settings = createRocketChatSettings({
    load: () => stored,
    save: value => { if (saveWorks) stored = JSON.parse(JSON.stringify(value)); return saveWorks },
    sealer
  })
  return { settings, file: () => stored }
}

const valid = { enabled: true, baseUrl: 'https://chat.example.com/', userId: 'uid1', token: 'tok-secret-1' }

describe('rocketchat settings', () => {
  it('starts empty and off', () => {
    const { settings } = fixture()
    expect(settings.get()).toEqual({ enabled: false, baseUrl: '', userId: '', hasToken: false, preface: null })
    expect(settings.credentials()).toBeNull()
  })

  it('seals the token: the file never holds it and get() never returns it', () => {
    const { settings, file } = fixture()
    expect(settings.set(valid)).toEqual({ success: true })
    expect(JSON.stringify(file())).not.toContain('tok-secret-1')
    expect(JSON.stringify(settings.get())).not.toContain('tok-secret-1')
    expect(settings.get()).toMatchObject({ enabled: true, baseUrl: 'https://chat.example.com', userId: 'uid1', hasToken: true })
    expect(settings.credentials()).toEqual({ baseUrl: 'https://chat.example.com', userId: 'uid1', token: 'tok-secret-1' })
  })

  it('keeps the stored token when a later save leaves the token empty', () => {
    const { settings } = fixture()
    settings.set(valid)
    expect(settings.set({ ...valid, token: '', preface: '짧게' })).toEqual({ success: true })
    expect(settings.credentials().token).toBe('tok-secret-1')
    expect(settings.get().preface).toBe('짧게')
    settings.set({ ...valid, token: 'tok-new' })
    expect(settings.credentials().token).toBe('tok-new')
  })

  it('has no credentials while switched off', () => {
    const { settings } = fixture()
    settings.set({ ...valid, enabled: false })
    expect(settings.get().enabled).toBe(false)
    expect(settings.credentials()).toBeNull()
  })

  it('refuses a plain http address, a bad id, a missing token and an unsafe store', () => {
    const { settings } = fixture()
    expect(settings.set({ ...valid, baseUrl: 'http://chat.example.com' }).success).toBe(false)
    expect(settings.set({ ...valid, userId: '../x' }).success).toBe(false)
    expect(settings.set({ ...valid, token: '' }).success).toBe(false)
    expect(fixture({ sealAvailable: false }).settings.set(valid).success).toBe(false)
    expect(fixture({ saveWorks: false }).settings.set(valid).success).toBe(false)
  })

  it('clear() removes everything including the token', () => {
    const { settings, file } = fixture()
    settings.set(valid)
    expect(settings.clear()).toBe(true)
    expect(file()).toEqual({})
    expect(settings.get().hasToken).toBe(false)
  })

  it('treats a broken file or an unreadable seal as not set', () => {
    const settings = createRocketChatSettings({
      load: () => ['not', 'an', 'object'],
      save: () => true,
      sealer: { isAvailable: () => true, seal: () => 'x', unseal: () => { throw new Error('bad seal') } }
    })
    expect(settings.get().enabled).toBe(false)
    const broken = createRocketChatSettings({
      load: () => ({ enabled: true, baseUrl: 'https://chat.example.com', userId: 'uid1', tokenSealed: 'zzz' }),
      save: () => true,
      sealer: { isAvailable: () => true, seal: () => 'x', unseal: () => { throw new Error('bad seal') } }
    })
    expect(broken.credentials()).toBeNull()
  })
})
