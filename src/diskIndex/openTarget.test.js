import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import openTarget from './openTarget.js'

const { classifyLocalPath } = openTarget
const temporary = []
afterEach(async () => { await Promise.all(temporary.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true }))) })

async function fixture() {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ezshell-open-')))
  temporary.push(dir)
  return dir
}

test('text, images and PDFs open in ezShell; binaries and folders do not', async () => {
  const dir = await fixture()
  const write = (name, bytes) => fs.writeFile(path.join(dir, name), bytes)
  await write('notes.md', '# 회의\nline two\n')
  await write('config.unknownext', 'key=value\n')
  await write('photo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]))
  await write('manual.pdf', '%PDF-1.4\n')
  await write('tool.exe', Buffer.from([0x4d, 0x5a, 0x90, 0, 3, 0]))
  await write('sheet.xlsx', Buffer.from([0x50, 0x4b, 3, 4, 0x14, 0, 6, 0]))
  await write('empty.txt', '')
  await fs.mkdir(path.join(dir, 'folder'))
  const kind = name => classifyLocalPath(path.join(dir, name)).then(result => result.kind)
  expect(await kind('notes.md')).toBe('viewable')
  expect(await kind('config.unknownext')).toBe('viewable')
  expect(await kind('photo.png')).toBe('viewable')
  expect(await kind('manual.pdf')).toBe('viewable')
  expect(await kind('empty.txt')).toBe('viewable')
  expect(await kind('tool.exe')).toBe('binary')
  expect(await kind('sheet.xlsx')).toBe('binary')
  expect(await kind('folder')).toBe('folder')
  expect(await kind('missing.txt')).toBe('missing')
})

test('paths that are not plain local paths are refused without opening anything', async () => {
  for (const value of ['\\\\server\\share\\a.txt', '\\\\.\\pipe\\x', 'C:\\Windows\\CON', 'relative.txt', 42]) {
    expect((await classifyLocalPath(value)).kind, String(value)).toBe('refused')
  }
})
