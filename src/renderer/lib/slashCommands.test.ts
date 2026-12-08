import { describe, expect, it } from 'vitest'
import { allSlashCommands, completeSkill, draftFor, isSlashCommand, matchSkillCommands, matchSlashCommands, skillTokenAt } from './slashCommands'

describe('the chat composer\'s slash command list', () => {
  const commands = allSlashCommands('claude', [
    { name: '/q-copy', description: '질문 복사', source: 'user' },
    { name: '/compact', description: '덮어쓰지 않음', source: 'project' }
  ])

  it('keeps the CLI\'s own command over a user\'s of the same name', () => {
    expect(commands.filter(command => command.name === '/compact')).toHaveLength(1)
    expect(commands.find(command => command.name === '/compact')?.source).toBe('builtin')
    expect(commands.some(command => command.name === '/q-copy')).toBe(true)
  })

  it('shows while one word after "/" is typed: names that start with it, then contain it, then descriptions', () => {
    expect(matchSlashCommands('/', commands)?.length).toBeGreaterThan(10)
    const names = matchSlashCommands('/co', commands)?.map(command => command.name)
    expect(names?.slice(0, 4)).toEqual(['/compact', '/config', '/context', '/cost'])
    expect(matchSlashCommands('/복사', commands)?.map(command => command.name)).toEqual(['/q-copy'])
    expect(matchSlashCommands('/compact 요약', commands)).toBeNull()
    expect(matchSlashCommands('/tmp/a', commands)).toBeNull()
    expect(matchSlashCommands('안녕', commands)).toBeNull()
  })

  it('tells a command from a path, and fills a picked command for its value', () => {
    expect(isSlashCommand('/model sonnet')).toBe(true)
    expect(isSlashCommand('/status')).toBe(true)
    expect(isSlashCommand('/tmp/x 를 봐줘')).toBe(false)
    expect(draftFor({ name: '/model', description: '', source: 'builtin' })).toBe('/model ')
  })
})

describe('Codex skill completion', () => {
  const skill = { name: '$impeccable', description: 'UI 검토', source: 'user' } as const
  const commands = allSlashCommands('codex', [skill, { name: '/prompts:improve', description: '', source: 'user' }])

  it('lists skills separately from slash commands', () => {
    expect(matchSkillCommands('IMP', commands)).toEqual([skill])
    expect(matchSlashCommands('/', commands)?.some(command => command.name.startsWith('$'))).toBe(false)
    expect(matchSkillCommands('', commands)).toEqual([skill])
  })

  it('replaces the current partial token and preserves text on either side', () => {
    expect(completeSkill('$imp', skillTokenAt('$imp', 4)!, skill)).toEqual({ text: '$impeccable ', caret: 12 })
    const before = '이 화면 $imp'
    const draft = before + 'ecc 나머지 내용'
    expect(completeSkill(draft, skillTokenAt(draft, before.length)!, skill)).toEqual({
      text: '이 화면 $impeccable 나머지 내용', caret: '이 화면 $impeccable'.length
    })
    expect(skillTokenAt('$imp ', 5)).toBeNull()
    expect(skillTokenAt('prefix$imp', 10)).toBeNull()
  })
})
