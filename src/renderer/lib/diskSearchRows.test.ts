import { describe, expect, it } from 'vitest'
import { diskQueryWords, EMPTY_DISK_SELECTION, fileHandoffText, keepDiskSelection, relativeFileTime, selectDiskPath, splitDiskPath } from './diskSearchRows'

describe('splitDiskPath', () => {
  it('splits a Windows path at its last backslash', () => {
    expect(splitDiskPath(String.raw`D:\DEV\PROJECT_ETC\MBRIS\개발용 자료\logo.png`)).toEqual({ name: 'logo.png', folder: String.raw`D:\DEV\PROJECT_ETC\MBRIS\개발용 자료` })
  })
  it('keeps the drive root readable for a file directly on a drive', () => {
    expect(splitDiskPath(String.raw`C:\hiberfil.sys`)).toEqual({ name: 'hiberfil.sys', folder: String.raw`C:\ ` .trim() })
  })
  it('also splits at a forward slash', () => {
    expect(splitDiskPath('C:/work/a.txt')).toEqual({ name: 'a.txt', folder: 'C:/work' })
  })
  it('leaves a bare name whole', () => {
    expect(splitDiskPath('a.txt')).toEqual({ name: 'a.txt', folder: '' })
  })
})

describe('diskQueryWords', () => {
  it('takes the first name word and the first path word as the service does', () => {
    expect(diskQueryWords(String.raw`  main.js  MBRIS\src  other`)).toEqual({ name: 'main.js', path: String.raw`MBRIS\src` })
    expect(diskQueryWords('C/MBRIS')).toEqual({ name: '', path: String.raw`C\MBRIS` })
    expect(diskQueryWords('logo')).toEqual({ name: 'logo', path: '' })
    expect(diskQueryWords('   ')).toEqual({ name: '', path: '' })
  })
})

describe('file selection and handoff', () => {
  const names = ['A', 'B', 'C', 'D']
  it('toggles and extends selection from the last explicit anchor in either direction', () => {
    const first = selectDiskPath(names, EMPTY_DISK_SELECTION, 'C', 'single')
    const multi = selectDiskPath(names, first, 'D', 'toggle')
    expect(multi.paths).toEqual(['C', 'D'])
    expect(selectDiskPath(names, multi, 'D', 'toggle').paths).toEqual(['C'])
    const range = selectDiskPath(names, first, 'A', 'range')
    expect(range).toEqual({ paths: ['A', 'B', 'C'], anchor: 'C' })
    expect(selectDiskPath(names, range, 'B', 'range').paths).toEqual(['B', 'C'])
    expect(selectDiskPath(names, EMPTY_DISK_SELECTION, 'D', 'range', 'B').paths).toEqual(['B', 'C', 'D'])
  })

  it('retains selection through a reorder and drops paths and anchors that disappeared', () => {
    const selection = { paths: ['B', 'D'], anchor: 'D' }
    expect(keepDiskSelection(selection, ['D', 'A', 'B'])).toBe(selection)
    expect(keepDiskSelection(selection, ['C', 'B'])).toEqual({ paths: ['B'], anchor: null })
  })

  it('prepares one message and keeps only whole paths that fit within 8000 code units', () => {
    const a = 'C:\\받은 자료\\회의.txt'
    const b = 'D:\\작업\\문서.pdf'
    const expected = `이 파일들을 확인해 주세요:\n- ${a}\n- ${b}`
    expect(fileHandoffText([a, b], 8000)).toEqual({ text: expected, omitted: 0 })
    expect(fileHandoffText([a, '길'.repeat(8000), b], expected.length)).toEqual({ text: expected, omitted: 1 })
    expect(fileHandoffText([a], 8000)).toEqual({ text: `이 파일을 확인해 주세요: ${a}`, omitted: 0 })
    expect(fileHandoffText([a, b], 4)).toEqual({ text: '', omitted: 2 })
  })

  it('formats relative times without negative elapsed time', () => {
    expect(relativeFileTime(10, 0)).toBe('방금')
    expect(relativeFileTime(0, 180000)).toBe('3분 전')
    expect(relativeFileTime(0, 3600000)).toBe('1시간 전')
    expect(relativeFileTime(0, 86400000)).toBe('1일 전')
  })
})
