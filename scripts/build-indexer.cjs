// npm run build:indexer: the disk index service's executable (native/indexer, docs/plan/2026-12-01-disk-index-service.md),
// built in release mode and packaged by electron-builder (build.win.extraResources) as resources/ezshell-indexer.exe.
// Windows only: on another OS it says so and does nothing (the macOS build does not package it).
// cargo is looked up on PATH, then in ~/.cargo/bin (rustup puts it there, and a terminal opened before Rust
// was installed does not have it on PATH yet).
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const manifest = path.join(root, 'native', 'indexer', 'Cargo.toml')
const output = path.join(root, 'native', 'indexer', 'target', 'release', 'ezshell-indexer.exe')

if (process.platform !== 'win32') {
  console.log('build:indexer: Windows only, skipped')
  process.exit(0)
}

function findCargo() {
  const onPath = spawnSync('cargo', ['--version'], { stdio: 'ignore', windowsHide: true })
  if (onPath.status === 0) return 'cargo'
  const home = path.join(process.env.CARGO_HOME || path.join(os.homedir(), '.cargo'), 'bin', 'cargo.exe')
  return fs.existsSync(home) ? home : null
}

const cargo = findCargo()
if (!cargo) {
  console.error('build:indexer: cargo (Rust) was not found. Install it with "winget install Rustlang.Rustup", open a new terminal and run again.')
  process.exit(1)
}
const built = spawnSync(cargo, ['build', '--release', '--locked', '--manifest-path', manifest], { stdio: 'inherit', windowsHide: true })
if (built.status !== 0) process.exit(built.status ?? 1)
if (!fs.existsSync(output)) {
  console.error(`build:indexer: ${output} was not produced`)
  process.exit(1)
}
console.log(`build:indexer: ${path.relative(root, output)} (${Math.round(fs.statSync(output).size / 1024)} KB)`)
