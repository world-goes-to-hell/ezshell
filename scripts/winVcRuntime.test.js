import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

// require, not import: the default import of a CommonJS file with exports.default is that function
const vc = createRequire(import.meta.url)('./win-vc-runtime.cjs')

const { newestFirst, fromVisualStudio, findVcRuntime, isX64Dll, placeVcRuntime } = vc
const addVcRuntime = vc.default

/** A minimal PE header: MZ, e_lfanew = 0x40, PE\0\0, machine */
function peFile(machine) {
  const bytes = Buffer.alloc(0x80)
  bytes.writeUInt16LE(0x5a4d, 0)
  bytes.writeUInt32LE(0x40, 0x3c)
  bytes.writeUInt32LE(0x00004550, 0x40)
  bytes.writeUInt16LE(machine, 0x44)
  return bytes
}

let dir
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcrt-'))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function write(file, bytes = peFile(0x8664)) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, bytes)
  return file
}

function packedApp() {
  const app = path.join(dir, 'win-unpacked')
  write(path.join(app, 'resources', 'app.asar.unpacked', 'node_modules', '@ngrok', 'ngrok-win32-x64-msvc', 'ngrok.win32-x64-msvc.node'))
  return app
}

describe('newestFirst', () => {
  it('orders toolset folders by number, not text, and skips other names', () => {
    expect(newestFirst(['14.9.1', '14.44.35112', 'v143', '14.38.33135', '14.44.35208'])).toEqual(['14.44.35208', '14.44.35112', '14.38.33135', '14.9.1'])
  })
})

describe('fromVisualStudio', () => {
  it('takes the x64 copy of the newest toolset that has one', () => {
    const vs = path.join(dir, 'BuildTools')
    const msvc = path.join(vs, 'VC', 'Redist', 'MSVC')
    write(path.join(msvc, '14.38.33135', 'x64', 'Microsoft.VC143.CRT', 'vcruntime140.dll'))
    write(path.join(msvc, '14.44.35112', 'x86', 'Microsoft.VC143.CRT', 'vcruntime140.dll'), peFile(0x14c))
    const newest = write(path.join(msvc, '14.40.33807', 'x64', 'Microsoft.VC143.CRT', 'vcruntime140.dll'))

    expect(fromVisualStudio(vs)).toBe(newest)
  })

  it('finds nothing in an install without the redist folder', () => {
    expect(fromVisualStudio(path.join(dir, 'nothing'))).toBeNull()
  })
})

describe('findVcRuntime', () => {
  it('prefers a Visual Studio redist copy over System32', () => {
    const vs = path.join(dir, 'VS')
    const redist = write(path.join(vs, 'VC', 'Redist', 'MSVC', '14.44.35112', 'x64', 'Microsoft.VC143.CRT', 'vcruntime140.dll'))
    write(path.join(dir, 'Windows', 'System32', 'vcruntime140.dll'))

    expect(findVcRuntime({ installs: [path.join(dir, 'empty'), vs], env: { SystemRoot: path.join(dir, 'Windows') } })).toBe(redist)
  })

  it('falls back to System32, and to null when that has none either', () => {
    const system = write(path.join(dir, 'Windows', 'System32', 'vcruntime140.dll'))
    expect(findVcRuntime({ installs: [], env: { SystemRoot: path.join(dir, 'Windows') } })).toBe(system)
    expect(findVcRuntime({ installs: [], env: { SystemRoot: path.join(dir, 'NoWindows') } })).toBeNull()
  })
})

describe('isX64Dll', () => {
  it('accepts an x64 image and refuses x86, arm64 and non-PE files', () => {
    expect(isX64Dll(write(path.join(dir, 'x64.dll')))).toBe(true)
    expect(isX64Dll(write(path.join(dir, 'x86.dll'), peFile(0x14c)))).toBe(false)
    expect(isX64Dll(write(path.join(dir, 'arm64.dll'), peFile(0xaa64)))).toBe(false)
    expect(isX64Dll(write(path.join(dir, 'text.dll'), Buffer.from('not a dll')))).toBe(false)
  })
})

describe('placeVcRuntime', () => {
  it('copies the runtime next to the ngrok module in the unpacked folder', () => {
    const app = packedApp()
    const source = write(path.join(dir, 'src', 'vcruntime140.dll'))

    const copy = placeVcRuntime(app, source)

    expect(copy).toBe(path.join(app, 'resources', 'app.asar.unpacked', 'node_modules', '@ngrok', 'ngrok-win32-x64-msvc', 'vcruntime140.dll'))
    expect(fs.readFileSync(copy)).toEqual(fs.readFileSync(source))
  })

  it('fails the build when the module is not unpacked, the runtime is missing or not x64', () => {
    const source = write(path.join(dir, 'src', 'vcruntime140.dll'))
    expect(() => placeVcRuntime(path.join(dir, 'bare'), source)).toThrow(/asarUnpack/)

    const app = packedApp()
    expect(() => placeVcRuntime(app, null)).toThrow(/Visual C\+\+/)
    expect(() => placeVcRuntime(app, write(path.join(dir, 'x86', 'vcruntime140.dll'), peFile(0x14c)))).toThrow(/64-bit/)
  })
})

describe('afterPack step', () => {
  it('does nothing for the macOS build', async () => {
    await expect(addVcRuntime({ electronPlatformName: 'darwin', appOutDir: path.join(dir, 'missing') })).resolves.toBeUndefined()
  })
})
