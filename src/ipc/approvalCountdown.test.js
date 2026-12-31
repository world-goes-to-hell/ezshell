import { describe, expect, it } from 'vitest'
import { withoutCountdown } from './approvalCountdown.js'

const rows = (...texts) => texts.map(text => ({ text, width: text.length }))
const same = (a, b) => expect(withoutCountdown(a).map(row => row.text)).toEqual(withoutCountdown(b).map(row => row.text))
const differ = (a, b) => expect(withoutCountdown(a).map(row => row.text)).not.toEqual(withoutCountdown(b).map(row => row.text))
const notice = (time, end = 'session') => rows(' │ npm test', ` ⚠ Claude Code will automatically block this request in ${time}, to `, ` avoid holding up an unattended ${end}`, '', ' Do you want to proceed?')

describe('withoutCountdown', () => {
  it.each([['1:32', '1:31'], ['1:00', '0:59'], ['1:00', '59s'], ['1m 5s', '9s'], ['1:00:00', '59:59']])('reads %s and %s as the same prompt', (a, b) => {
    same(notice(a), notice(b))
  })

  it('does not depend on where the sentence is folded, even inside the time or a word', () => {
    same(notice('1:32'), rows(' │ npm test', ' ⚠ Claude Code will', ' automatically block this req', 'uest in 1:', '31, to avoid holding up an', ' unattended session', '', ' Do you want to proceed?'))
  })

  it('keeps every other row: another command, another sentence, a time elsewhere', () => {
    differ(notice('1:32'), [{ text: ' │ npm publish', width: 14 }, ...notice('1:31').slice(1)])
    differ(notice('1:32'), notice('1:31', 'session. Also run 5'))
    differ(rows(' │ sleep 1:32'), rows(' │ sleep 1:31'))
    differ(rows(' ⚠ Deletes 1:32, to avoid holding up an unattended session'), rows(' ⚠ Deletes 1:31, to avoid holding up an unattended session'))
  })

  it('does not take the sentence inside a command for the dialog’s own', () => {
    const inside = time => rows(` │ echo "⚠ Claude Code will automatically block this request in ${time}, to avoid holding up an unattended session"`)
    differ(inside('1:32'), inside('1:31'))
  })

  it('knows the sentence while a notice box covers the end of its rows', () => {
    const covered = (...texts) => [{ text: ' │ npm test', width: 11 }, ...texts.map(text => ({ text, column: 60 })), { text: '', width: 0 }, { text: ' Do you want to proceed?', width: 24 }]
    same(notice('1:32'), covered(' ⚠ Claude Code will automatically block this request in 1:', ' avoid holding up an'))
    same(notice('1:32'), covered(' ⚠ Claude Code will automatically', ' 1:31, to avoid holding'))
    differ(notice('1:32'), covered(' ⚠ Claude Code will remove', ' avoid holding up an'))
  })
})
