import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { customCommands } from './slashCommands.js'

let root

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'slash-commands-')) })
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

describe('the slash commands the user made', () => {
  it('lists Claude\'s commands and skills, the project\'s over the user\'s, without hidden skills', async () => {
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    write(path.join(home, '.claude', 'commands', 'q-copy.md'), '---\ndescription: "질문 복사"\n---\nbody')
    write(path.join(home, '.claude', 'commands', 'git', 'ship.md'), 'no front matter')
    write(path.join(home, '.claude', 'commands', 'plan.md'), '---\ndescription: |\n  계획을\n  세운다\nmodel: x\n---')
    write(path.join(home, '.claude', 'skills', 'browse', 'SKILL.md'), '---\nname: browse\ndescription: 브라우저\n  여러 줄\n---')
    write(path.join(home, '.claude', 'skills', 'inner', 'SKILL.md'), '---\nname: inner\nuser-invocable: false\n---')
    write(path.join(project, '.claude', 'commands', 'q-copy.md'), '---\ndescription: 프로젝트 것\n---')
    write(path.join(home, '.claude', 'commands', 'bad name.md'), '---\ndescription: x\n---')
    const list = await customCommands({ kind: 'claude', cwd: project, env: {}, home })
    expect(list).toEqual([
      { name: '/browse', description: '브라우저', source: 'user' },
      { name: '/git:ship', description: '', source: 'user' },
      { name: '/plan', description: '계획을 세운다', source: 'user' },
      { name: '/q-copy', description: '프로젝트 것', source: 'project' }
    ])
  })

  it('lists Codex\'s prompts as /prompts:<name>, from CODEX_HOME', async () => {
    const codexHome = path.join(root, 'codex')
    write(path.join(codexHome, 'prompts', 'review.md'), '---\ndescription: 리뷰\n---')
    expect(await customCommands({ kind: 'codex', cwd: null, env: { CODEX_HOME: codexHome }, home: root }))
      .toEqual([{ name: '/prompts:review', description: '리뷰', source: 'user' }])
  })

  it('discovers Codex user and project skills, with the nearest project taking precedence', async () => {
    const home = path.join(root, 'home')
    const repo = path.join(root, 'repo')
    const cwd = path.join(repo, 'module')
    const skill = (folder, name, description) => write(path.join(folder, '.agents', 'skills', name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${description}\n---\nInstructions stay on disk`)
    write(path.join(repo, '.git'), 'gitdir: fixture')
    skill(home, 'impeccable', 'UI 검토')
    skill(home, 'module-check', '사용자 버전')
    skill(repo, 'repo-check', '저장소 버전')
    skill(cwd, 'module-check', '작업 폴더 버전')
    skill(root, 'outside', '저장소 바깥')
    write(path.join(home, '.agents', 'skills', 'invalid', 'README.md'), 'not a skill')

    expect(await customCommands({ kind: 'codex', cwd, env: {}, home })).toEqual([
      { name: '$impeccable', description: 'UI 검토', source: 'user' },
      { name: '$module-check', description: '작업 폴더 버전', source: 'project' },
      { name: '$repo-check', description: '저장소 버전', source: 'project' }
    ])
  })

  it('reads no project folder that is not on this PC', async () => {
    expect(await customCommands({ kind: 'claude', cwd: '\\\\host\\share', env: {}, home: path.join(root, 'none') })).toEqual([])
    expect(await customCommands({ kind: 'codex', cwd: '\\\\host\\share', env: {}, home: path.join(root, 'none') })).toEqual([])
  })
})
