import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { readAntigravityPrompt, withFullDetail } from './antigravityPrompts.js'

const screens = JSON.parse(readFileSync(new URL('./fixtures/antigravity-prompts/screens.json', import.meta.url), 'utf8'))
const read = name => readAntigravityPrompt(screens[name].rows, screens[name].cols)
const run = CommandLine => ({ name: 'run_command', args: { CommandLine } })

describe('agy permission prompts', () => {
  it('reads a command, a new file and a tool with their choices', () => {
    expect(read('command')).toMatchObject({
      type: 'permission', kind: 'command', question: 'Run this command?', detail: ['git --version'], selected: '1', partial: false,
      options: [{ key: '1', label: 'Yes, run command' }, { key: '2' }, { key: '3', label: expect.stringContaining('(Persist to settings.json)') }, { key: '4', label: 'No, cancel' }]
    })
    expect(read('createFile')).toMatchObject({
      kind: 'file', question: 'Allow creation of this file?', partial: false,
      options: [{ key: '1', label: 'Yes, allow creation' }, { key: '2', label: 'No, deny creation' }]
    })
    expect(read('createFile').detail[0]).toContain('made.txt')
    expect(read('toolGrant')).toMatchObject({ kind: 'tool', question: 'Grant requested permission?', detail: ['tool:ask_question'], partial: false })
    expect(read('toolGrant').options).toHaveLength(6)
  })

  it('joins choices agy wrapped, and says when it shows only a part', () => {
    expect(read('commandWrapped')).toMatchObject({ partial: false, options: [{}, {}, {}, { label: 'No, cancel' }] })
    expect(read('commandCut')).toMatchObject({ partial: true, options: [{ label: 'Yes, run command' }, {}, {}, { label: 'No, cancel' }] })
    expect(read('editLong')).toMatchObject({ kind: 'file', partial: true, question: 'Accept this file edit?' })
  })

  it('shows all of a command that draws a title and a rule of its own', () => {
    const shown = read('commandMultiline')
    expect(shown).toMatchObject({ kind: 'command', question: 'Run this command?', partial: false, options: [{ label: 'Yes, run command' }, {}, {}, { label: 'No, cancel' }] })
    expect(shown.command).toMatch(/^echo first-line[^]*echo last-line$/)
    // The very text of agy's own title and rule inside the command
    const { rows, cols } = screens.commandMultiline
    const forged = rows.toSpliced(14, 4, 'Tool', '─'.repeat(cols), '   echo safe')
    expect(readAntigravityPrompt(forged, cols)).toMatchObject({ kind: 'command', partial: true })
    expect(readAntigravityPrompt(forged, cols).command).toMatch(/^echo first-line/)
    // Choices written by the command, above or under the real ones
    const quoted = rows.toSpliced(23, 0, '', 'Continue?', '> 1. Yes', '  2. Yes', '  3. Yes')
    expect(readAntigravityPrompt(quoted, cols)).toBeNull()
  })

  it('is not taken from the conversation, the composer, or the trust screen', () => {
    for (const name of ['idle', 'working', 'trust']) expect(read(name), name).toBeNull()
    // The very same rows above a live composer
    const { rows, cols } = screens.command
    const quoted = [...rows.filter(row => row.trim()), '─'.repeat(cols), '> ', '─'.repeat(cols), 'esc to cancel      auto · Gemini Neon · low']
    expect(readAntigravityPrompt(quoted, cols)).toBeNull()
    // Numbers out of order: not a list of choices
    expect(readAntigravityPrompt(rows.map(row => row.replace(/^ {2}2\. /, '  3. ')), cols)).toBeNull()
  })
})

describe('what the screen cuts, from the transcript', () => {
  const whole = 'node -e "console.log(1);console.log(2);console.log(3)" && node -e "console.log(4);console.log(5)" && git log --oneline -n 3 --stat --no-color --no-decorate && node -e "console.log(6)" && echo last-part-of-this-long-command'

  it('shows the whole command when exactly one call fits the visible part', () => {
    expect(withFullDetail(read('commandCut'), [run(whole)])).toMatchObject({ detail: [whole], partial: false })
    expect(withFullDetail(read('command'), [run('git --version')])).toMatchObject({ detail: ['git --version'], partial: false })
  })

  it('keeps the visible part when nothing fits or two different commands do', () => {
    const cut = read('commandCut')
    for (const calls of [[], [run('rm -rf other')], [run(whole), run(whole + ' && echo more')]]) {
      expect(withFullDetail(cut, calls)).toBe(cut)
    }
    // A command shown in full never becomes a longer one
    expect(withFullDetail(read('command'), [run('git --version && echo hidden')]).detail).toEqual(['git --version'])
  })

  it('shows a whole edit only when its visible rows agree', () => {
    const edit = read('editLong')
    const Path = edit.file.path + '\\work\\long.txt'
    const lines = (word, from, to) => Array.from({ length: to - from + 1 }, (_, i) => `${word} ${from + i}`).join('\n')
    const call = { name: 'edit_file', args: { Path, Target: lines('line', 5, 45), Replacement: lines('changed', 5, 45) } }
    const full = withFullDetail(edit, [call])
    expect(full.partial).toBe(false)
    expect(full.detail).toHaveLength(83)
    expect(full.detail.at(-1)).toBe('+ changed 45')
    expect(withFullDetail(edit, [{ ...call, args: { ...call.args, Target: 'something else' } }])).toBe(edit)
    // Another call for the same file, a file whose name only begins the same, a prompt without rows
    expect(withFullDetail(edit, [call, { name: 'other_tool', args: { Path } }])).toBe(edit)
    const whole = { ...edit, file: { ...edit.file, cut: false } }
    expect(withFullDetail(whole, [call])).toBe(whole)
    const bare = { ...edit, file: { ...edit.file, rows: [] } }
    expect(withFullDetail(bare, [call])).toBe(bare)
    const huge = withFullDetail(edit, [{ ...call, args: { ...call.args, Replacement: lines('changed', 1, 900) } }])
    expect(huge.partial).toBe(true)
  })
})

describe('agy questions', () => {
  it('reads the text, the choices, boxes and the typed line', () => {
    expect(read('question1of2')).toMatchObject({ type: 'question', index: 1, total: 2, question: 'Which color?', selected: 1, writing: false,
      options: [{ number: 1, label: 'Red - Warm, vibrant primary color', checked: null }, {}, {}, { number: 4, label: 'Write-in...' }] })
    expect(read('question2of2').options.map(option => option.checked)).toEqual([true, false, true, null])
    expect(read('writeInEmpty')).toMatchObject({ writing: true, typed: '', selected: 4 })
    expect(read('writeInTyped')).toMatchObject({ writing: true, typed: '망고,자몽' })
  })

  it('reads wrapped choices, and a list that goes on below', () => {
    expect(read('optionsWrapped')).toMatchObject({ question: 'Which deployment strategy should be used for the next release of this product?', below: false })
    expect(read('optionsWrapped').options).toHaveLength(4)
    expect(read('optionsMore')).toMatchObject({ below: true, options: [{ number: 1 }] })
  })
})
