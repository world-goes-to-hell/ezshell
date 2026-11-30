import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createPortableExplorerMenu, portableExecutable } from './portableExplorerMenu.js'

const EXE = 'D:\\Tools\\ezShell 2.42.8-portable.exe'
const KEY = 'HKCU\\Software\\Classes\\*\\shell\\ezShell.Portable.Open'
let dir

afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }) })

// A fake reg.exe: the keys it holds and every call it got
function fakeReg() {
  const keys = new Map()
  const calls = []
  const run = async args => {
    calls.push(args)
    const [verb, key] = args
    if (verb === 'add') {
      const values = keys.get(key) ?? {}
      const name = args.includes('/ve') ? '' : args[args.indexOf('/v') + 1]
      keys.set(key, { ...values, [name]: args[args.indexOf('/d') + 1] })
      return { code: 0 }
    }
    if (verb === 'query') return { code: keys.has(key) ? 0 : 1 }
    if (verb === 'delete') {
      const had = [...keys.keys()].filter(item => item === key || item.startsWith(key + '\\'))
      for (const item of had) keys.delete(item)
      return { code: had.length ? 0 : 1 }
    }
    return { code: 1 }
  }
  return { keys, calls, run }
}

function setup({ env = { PORTABLE_EXECUTABLE_FILE: EXE }, platform = 'win32', reg = fakeReg() } = {}) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-explorer-'))
  const menu = createPortableExplorerMenu({ platform, env, exists: file => file === EXE || file === 'E:\\usb\\ezShell.exe', run: reg.run, stateFile: path.join(dir, 'state.json') })
  return { menu, reg }
}

describe('portableExecutable', () => {
  it('is the portable file electron-builder names, when it is a local .exe that exists', () => {
    const exists = file => file === EXE
    expect(portableExecutable({ PORTABLE_EXECUTABLE_FILE: EXE }, exists)).toBe(EXE)
    expect(portableExecutable({}, exists)).toBeNull()
    expect(portableExecutable({ PORTABLE_EXECUTABLE_FILE: 'ezShell.exe' }, () => true)).toBeNull()
    expect(portableExecutable({ PORTABLE_EXECUTABLE_FILE: '\\\\server\\share\\ezShell.exe' }, () => true)).toBeNull()
    expect(portableExecutable({ PORTABLE_EXECUTABLE_FILE: 'D:\\Tools\\ezShell.bat' }, () => true)).toBeNull()
    expect(portableExecutable({ PORTABLE_EXECUTABLE_FILE: EXE }, () => false)).toBeNull()
  })
})

describe('createPortableExplorerMenu', () => {
  it('is not offered outside a portable run or outside Windows', async () => {
    expect(await setup({ env: {} }).menu.status()).toEqual({ portable: false, registered: false, current: false })
    expect(await setup({ platform: 'darwin' }).menu.status()).toEqual({ portable: false, registered: false, current: false })
    await expect(setup({ env: {} }).menu.register()).rejects.toThrow()
  })

  it('registers the same verb as the installer under its own name, for this user, with the portable file', async () => {
    const { menu, reg } = setup()
    expect(await menu.status()).toEqual({ portable: true, registered: false, current: false })
    expect(await menu.register()).toEqual({ portable: true, registered: true, current: true })
    expect(reg.keys.get(KEY)).toEqual({ MUIVerb: 'ezShell로 열기 (포터블)', Icon: `${EXE},0` })
    expect(reg.keys.get(`${KEY}\\command`)).toEqual({ '': `"${EXE}" --open-explorer-file="%1"` })
    expect(reg.calls.every(args => !args.some(arg => /HKLM|ezShell\.Open(?!\w)/.test(arg) && !arg.includes('Portable')))).toBe(true)
  })

  it('takes the verb away again, also when it was already gone', async () => {
    const { menu, reg } = setup()
    await menu.register()
    expect(await menu.unregister()).toEqual({ portable: true, registered: false, current: false })
    expect(reg.keys.size).toBe(0)
    expect(await menu.unregister()).toEqual({ portable: true, registered: false, current: false })
  })

  it('points the verb at the portable file again after it was moved, and leaves it alone otherwise', async () => {
    const reg = fakeReg()
    const first = setup({ reg })
    await first.menu.register()
    const state = fs.readFileSync(path.join(dir, 'state.json'), 'utf8')
    // Same state file, the copy now runs from a USB stick
    const moved = createPortableExplorerMenu({ platform: 'win32', env: { PORTABLE_EXECUTABLE_FILE: 'E:\\usb\\ezShell.exe' },
      exists: () => true, run: reg.run, stateFile: path.join(dir, 'state.json') })
    expect(await moved.status()).toEqual({ portable: true, registered: true, current: false })
    expect(await moved.refresh()).toBe(true)
    expect(reg.keys.get(`${KEY}\\command`)).toEqual({ '': '"E:\\usb\\ezShell.exe" --open-explorer-file="%1"' })
    expect(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).not.toBe(state)
    expect(await moved.refresh()).toBe(false)
    // Not registered: a start never adds it by itself
    await moved.unregister()
    expect(await moved.refresh()).toBe(false)
    expect(reg.keys.size).toBe(0)
  })

  it('takes a test key only under the per-user software branch', () => {
    const run = async () => ({ code: 0 })
    expect(() => createPortableExplorerMenu({ env: { EZSHELL_TEST_EXPLORER_KEY: 'HKCU\\Software\\ezShell-e2e\\verb' }, run })).not.toThrow()
    expect(() => createPortableExplorerMenu({ env: { EZSHELL_TEST_EXPLORER_KEY: 'HKLM\\Software\\Classes\\*\\shell\\x' }, run })).toThrow()
  })
})
