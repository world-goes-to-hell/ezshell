import { describe, expect, it } from 'vitest'
import { allSlashCommands, commandAt, completeCommand, isSlashCommand, matchSkillCommands, matchSlashCommands, skillTokenAt } from './slashCommands'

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

  it('tells a command from a path', () => {
    expect(isSlashCommand('/model sonnet')).toBe(true)
    expect(isSlashCommand('/status')).toBe(true)
    expect(isSlashCommand('/tmp/x 를 봐줘')).toBe(false)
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
    expect(completeCommand('$imp', skillTokenAt('$imp', 4)!, skill)).toEqual({ text: '$impeccable ', caret: 12 })
    const before = '이 화면 $imp'
    const draft = before + 'ecc 나머지 내용'
    expect(completeCommand(draft, skillTokenAt(draft, before.length)!, skill)).toEqual({
      text: '이 화면 $impeccable 나머지 내용', caret: '이 화면 $impeccable'.length
    })
    expect(skillTokenAt('$imp ', 5)).toBeNull()
    expect(skillTokenAt('prefix$imp', 10)).toBeNull()
  })
})

describe('Claude skills in the middle of a message', () => {
  const custom = [
    { name: '/product-management:brainstorm', description: '제품', source: 'synced' },
    { name: '/superpowers:brainstorming', description: '설계', source: 'plugin' },
    { name: '/q-copy', description: '질문 복사', source: 'user' },
    { name: '/clear', description: '대화 지우기', source: 'builtin', control: true }
  ] as const
  const offered = (draft: string, caret = draft.length, leading?: 'command' | 'text' | 'none') =>
    commandAt(draft, caret, 'claude', leading)?.match(allSlashCommands('claude', custom), custom).map(command => command.name)

  it('offers skills at the caret, also by the name after the plugin, and none of the CLI\'s switches', () => {
    expect(offered('이거 /brain')).toEqual(['/product-management:brainstorm', '/superpowers:brainstorming'])
    expect(offered('첫 줄\n/')).toEqual(['/product-management:brainstorm', '/superpowers:brainstorming', '/q-copy'])
    expect(offered('이거 /cle')).toEqual([])
    expect(offered('이거 /복사')).toEqual([])
    expect(offered('/compact 요약 /q')).toEqual(['/q-copy'])
  })

  it('leaves paths, addresses and words alone', () => {
    for (const draft of ['src/lib', '/tmp/a', '이 /tmp/a', 'https://a', '그리고/또는', '이거 /q-copy 해줘']) expect(offered(draft)).toBeUndefined()
    expect(offered('이 /tmp/a', 6)).toBeUndefined()
  })

  it('offers every command in front of a message, unless something goes before it', () => {
    expect(offered('/clea 이어서', 5)).toEqual(['/clear'])
    expect(offered('/cl', 3, 'text')).toEqual([])
    expect(offered('/q', 2, 'text')).toEqual(['/q-copy'])
    expect(offered('/q', 2, 'none')).toBeUndefined()
  })

  it('replaces the word at the caret and keeps the rest', () => {
    const draft = '이거 /supbrain 로 해줘'
    expect(completeCommand(draft, commandAt(draft, 7, 'claude')!, custom[1])).toEqual({ text: '이거 /superpowers:brainstorming 로 해줘', caret: 29 })
    expect(completeCommand('/q', commandAt('/q', 2, 'claude')!, custom[2])).toEqual({ text: '/q-copy ', caret: 8 })
  })
})
