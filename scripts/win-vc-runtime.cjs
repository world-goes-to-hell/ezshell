// electron-builder afterPack step for the Windows app: puts vcruntime140.dll next to the ngrok SDK's
// native module (app.asar.unpacked/node_modules/@ngrok/ngrok-win32-x64-msvc/), so the AI assistant
// API's ngrok mode works on a PC without the Microsoft Visual C++ redistributable.
//
// The module imports VCRUNTIME140.dll; Electron does not ship it and not every Windows has it.
// Windows loads a .node's dependencies from the .node's own folder first (checked in Electron 45 in
// both the app and ELECTRON_RUN_AS_NODE: the copy there wins over System32), so the file only
// enters the process when the ngrok module is loaded. Microsoft allows apps to ship this file
// next to themselves (app-local deployment of the VC++ redistributable).
//
// Where the file comes from, first found:
//   1. a Visual Studio install's redist folder (VC\Redist\MSVC\<newest>\x64\Microsoft.VC*.CRT): the
//      windows-latest runner that builds the portable exe has one
//   2. %SystemRoot%\System32: what the VC++ redistributable installed (or Windows itself)
// No file, or not a 64-bit DLL: the build fails, better than an installer whose ngrok mode does not start.

const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const DLL = 'vcruntime140.dll'
const NGROK_DIR = ['node_modules', '@ngrok', 'ngrok-win32-x64-msvc']
const NGROK_MODULE = 'ngrok.win32-x64-msvc.node'

/** Version folder names (14.44.35112) newest first */
function newestFirst(names) {
  const parts = name => name.split('.').map(n => Number(n) || 0)
  return [...names].filter(name => /^\d+(\.\d+)*$/.test(name)).sort((a, b) => {
    const x = parts(a)
    const y = parts(b)
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0)
    }
    return 0
  })
}

function listDir(dir) {
  try {
    return fs.readdirSync(dir)
  } catch {
    return []
  }
}

/** vcruntime140.dll in a Visual Studio install folder's x64 redist, newest toolset first */
function fromVisualStudio(installPath) {
  const msvc = path.join(installPath, 'VC', 'Redist', 'MSVC')
  for (const version of newestFirst(listDir(msvc))) {
    const x64 = path.join(msvc, version, 'x64')
    const crt = listDir(x64).filter(name => /^Microsoft\.VC\d+\.CRT$/i.test(name)).sort().reverse()
    for (const folder of crt) {
      const file = path.join(x64, folder, DLL)
      if (fs.existsSync(file)) return file
    }
  }
  return null
}

/** Install folders of Visual Studio (any edition, Build Tools included), from vswhere */
function visualStudioInstalls(env = process.env) {
  const vswhere = path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
  if (!fs.existsSync(vswhere)) return []
  try {
    const out = execFileSync(vswhere, ['-all', '-products', '*', '-property', 'installationPath'], { encoding: 'utf8', windowsHide: true })
    return out.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  } catch {
    return []
  }
}

/** The file to ship: a Visual Studio redist copy, else System32's, else null */
function findVcRuntime({ installs = visualStudioInstalls(), env = process.env } = {}) {
  for (const install of installs) {
    const file = fromVisualStudio(install)
    if (file) return file
  }
  const system = path.join(env.SystemRoot || 'C:\\Windows', 'System32', DLL)
  return fs.existsSync(system) ? system : null
}

/** True when the file is a PE image built for x64 (machine 0x8664) */
function isX64Dll(file) {
  const bytes = fs.readFileSync(file)
  if (bytes.length < 0x40 || bytes.readUInt16LE(0) !== 0x5a4d) return false // MZ
  const pe = bytes.readUInt32LE(0x3c)
  if (pe + 6 > bytes.length || bytes.readUInt32LE(pe) !== 0x00004550) return false // PE\0\0
  return bytes.readUInt16LE(pe + 4) === 0x8664
}

/** Copies the runtime next to the ngrok module in a packed Windows app folder; returns the copy's path */
function placeVcRuntime(appOutDir, source) {
  const target = path.join(appOutDir, 'resources', 'app.asar.unpacked', ...NGROK_DIR)
  // build.asarUnpack must keep @ngrok outside app.asar: a .node inside the archive has no folder of its own
  if (!fs.existsSync(path.join(target, NGROK_MODULE))) {
    throw new Error(`${NGROK_MODULE} is not in ${target}: is node_modules/@ngrok/** still in build.asarUnpack?`)
  }
  if (!source) throw new Error(`${DLL} was not found (no Visual Studio redist folder, nothing in System32): install the Microsoft Visual C++ redistributable (x64)`)
  if (!isX64Dll(source)) throw new Error(`${source} is not a 64-bit DLL`)
  const copy = path.join(target, DLL)
  fs.copyFileSync(source, copy)
  return copy
}

// The speech engine of the agent chat's microphone (src/voiceInput) needs three runtime files, 14.40 or newer:
// with an older set its process crashes at start (transcribe-cpp's README).
const VOICE_DIR = ['node_modules', '@transcribe-cpp', 'win32-x64-cpu-vulkan']
const VOICE_DLLS = ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']
const VOICE_MIN = [14, 40]

/** The folder with the newest full set in the Visual Studio installs, or null when none is new enough */
function findVoiceRuntime(installs = visualStudioInstalls()) {
  const found = []
  for (const install of installs) {
    const msvc = path.join(install, 'VC', 'Redist', 'MSVC')
    for (const version of newestFirst(listDir(msvc))) {
      const [major, minor = 0] = version.split('.').map(Number)
      if (major < VOICE_MIN[0] || (major === VOICE_MIN[0] && minor < VOICE_MIN[1])) continue
      const x64 = path.join(msvc, version, 'x64')
      for (const name of listDir(x64).filter(entry => /^Microsoft\.VC\d+\.CRT$/i.test(entry))) {
        const folder = path.join(x64, name)
        if (VOICE_DLLS.every(dll => fs.existsSync(path.join(folder, dll)))) found.push({ version, folder })
      }
    }
  }
  const newest = newestFirst(found.map(item => item.version))[0]
  return found.find(item => item.version === newest)?.folder ?? null
}

/** Copies the runtime next to the speech engine's DLLs, where Windows looks first; returns that folder */
function placeVoiceRuntime(appOutDir, source) {
  const target = path.join(appOutDir, 'resources', 'app.asar.unpacked', ...VOICE_DIR)
  if (!fs.existsSync(path.join(target, 'transcribe.dll'))) {
    throw new Error(`transcribe.dll is not in ${target}: is node_modules/@transcribe-cpp/** still in build.asarUnpack?`)
  }
  if (!source) throw new Error('No Visual C++ runtime 14.40 or newer in a Visual Studio redist folder: install or update the Visual Studio Build Tools')
  for (const dll of VOICE_DLLS) {
    if (!isX64Dll(path.join(source, dll))) throw new Error(`${path.join(source, dll)} is not a 64-bit DLL`)
    fs.copyFileSync(path.join(source, dll), path.join(target, dll))
  }
  return target
}

exports.default = async function addVcRuntime(context) {
  if (context.electronPlatformName !== 'win32') return
  const source = findVcRuntime()
  const copy = placeVcRuntime(context.appOutDir, source)
  console.log(`  • ${DLL} from ${source} -> ${path.relative(context.appOutDir, copy)} (${Math.round(fs.statSync(copy).size / 1024)} KB)`)
  const voiceSource = findVoiceRuntime()
  console.log(`  • Visual C++ runtime from ${voiceSource} -> ${path.relative(context.appOutDir, placeVoiceRuntime(context.appOutDir, voiceSource))}`)
}

Object.assign(exports, { newestFirst, fromVisualStudio, findVcRuntime, isX64Dll, placeVcRuntime, findVoiceRuntime, placeVoiceRuntime })
