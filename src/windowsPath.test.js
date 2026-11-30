import { describe, expect, it, vi } from 'vitest'
const { createPathRefresher, decodeRegistryOutput, expandVariables, mergePathLists, parseRegistryPath } = require('./windowsPath.js')

const B = String.fromCharCode(92)
const win = (...parts) => parts.join(B)

describe('windowsPath', () => {
  it('reads the Path value of a reg query answer, plain or expandable', () => {
    const user = `\r\nHKEY_CURRENT_USER${B}Environment\r\n    Path    REG_SZ    ${win('C:', 'Tools')};${win('C:', 'Go', 'bin')}\r\n\r\n`
    expect(parseRegistryPath(user)).toEqual({ value: `${win('C:', 'Tools')};${win('C:', 'Go', 'bin')}`, expand: false })
    const machine = `    Path    REG_EXPAND_SZ    %SystemRoot%${B}system32;%SystemRoot%\r\n`
    expect(parseRegistryPath(machine)).toEqual({ value: `%SystemRoot%${B}system32;%SystemRoot%`, expand: true })
    expect(parseRegistryPath('오류: 지정된 레지스트리 키 또는 값을 찾을 수 없습니다.')).toBeNull()
  })

  it('expands %NAME% from the environment without regard to case and keeps unknown names', () => {
    const env = { SystemRoot: win('C:', 'Windows') }
    expect(expandVariables(`%SYSTEMROOT%${B}system32;%NOPE%${B}x`, env)).toBe(`${win('C:', 'Windows', 'system32')};%NOPE%${B}x`)
  })

  it('appends only the folders the current PATH lacks, in order, ignoring case and a trailing slash', () => {
    const current = [win('C:', 'Windows', 'system32'), win('C:', 'Program Files', 'nodejs') + B].join(';')
    const additions = [win('c:', 'windows', 'System32') + B, win('C:', 'Program Files', 'nodejs'), win('C:', 'Users', 'u', 'gortex'), '',
      'relative' + B + 'bin', `%NOPE%${B}x`, win('C:', 'bro�ken'), `"${win('C:', 'Quoted')}"`, win('C:', 'Users', 'u', 'gortex')]
    const merged = mergePathLists(current, additions)
    expect(merged.added).toEqual([win('C:', 'Users', 'u', 'gortex'), win('C:', 'Quoted')])
    expect(merged.path).toBe([current, win('C:', 'Users', 'u', 'gortex'), win('C:', 'Quoted')].join(';'))
    expect(mergePathLists('', [win('D:', 'x')]).path).toBe(win('D:', 'x'))
  })

  it('decodes reg output with the OEM code page (Korean Windows prints CP949)', () => {
    const bytes = Buffer.from([0x20, 0xc7, 0xd1, 0xb1, 0xdb])
    expect(decodeRegistryOutput(bytes, '949')).toBe(' 한글')
    expect(decodeRegistryOutput(Buffer.from('plain'), '437')).toBe('plain')
  })

  it('adds a folder installed after the app started to the PATH new shells inherit', async () => {
    const env = { Path: win('C:', 'Windows'), SystemRoot: win('C:', 'Windows') }
    const query = vi.fn(async scope => scope === 'machine'
      ? { value: `%SystemRoot%;%SystemRoot%${B}System32`, expand: true }
      : { value: win('C:', 'Users', 'u', 'AppData', 'Local', 'Programs', 'gortex'), expand: false })
    const refresher = createPathRefresher({ platform: 'win32', env, query })
    expect((await refresher.refresh()).added).toEqual([win('C:', 'Windows', 'System32'), win('C:', 'Users', 'u', 'AppData', 'Local', 'Programs', 'gortex')])
    expect(env.Path.split(';')).toEqual([win('C:', 'Windows'), win('C:', 'Windows', 'System32'), win('C:', 'Users', 'u', 'AppData', 'Local', 'Programs', 'gortex')])
  })

  it('shares a read in flight, reuses a recent one and reads again later', async () => {
    let clock = 0
    const env = { PATH: win('C:', 'A') }
    let release
    const query = vi.fn(scope => scope === 'user' ? new Promise(resolve => { release = () => resolve({ value: win('C:', 'B'), expand: false }) }) : Promise.resolve(null))
    const refresher = createPathRefresher({ platform: 'win32', env, query, now: () => clock, maxAgeMs: 3000 })
    const first = refresher.refresh()
    const second = refresher.refresh()
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    release()
    await Promise.all([first, second])
    expect(query).toHaveBeenCalledTimes(2)
    expect(env.PATH).toBe(`${win('C:', 'A')};${win('C:', 'B')}`)
    clock = 1000
    await refresher.refresh()
    expect(query).toHaveBeenCalledTimes(2)
    clock = 5000
    const later = refresher.refresh()
    release()
    await later
    expect(query).toHaveBeenCalledTimes(4)
    expect(env.PATH).toBe(`${win('C:', 'A')};${win('C:', 'B')}`)
  })

  it('leaves the PATH alone when the registry cannot be read, and does nothing off Windows', async () => {
    const env = { Path: win('C:', 'A') }
    const failing = createPathRefresher({ platform: 'win32', env, query: async () => { throw new Error('reg failed') } })
    expect((await failing.refresh()).added).toEqual([])
    expect(env.Path).toBe(win('C:', 'A'))
    const query = vi.fn()
    const posix = createPathRefresher({ platform: 'linux', env: { PATH: '/usr/bin' }, query })
    expect((await posix.refresh()).added).toEqual([])
    expect(query).not.toHaveBeenCalled()
    const off = createPathRefresher({ platform: 'win32', env: { Path: win('C:', 'A') }, query, enabled: false })
    expect((await off.refresh()).added).toEqual([])
    expect(query).not.toHaveBeenCalled()
  })
})
