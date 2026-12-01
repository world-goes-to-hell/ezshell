// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { DEFAULT_PREFACE, formatForAgent, maskSecrets, MAX_TEXT_LENGTH } from './format.js'

const room = { id: 'r1', type: 'c', name: 'AI-4', displayName: 'AI-4' }
const message = (id, text, extra = {}) => ({
  id, ts: '2026-11-30T05:02:00.000Z', user: 'hong', name: '홍길동', text, system: null, threadId: null, attachments: [], ...extra
})

describe('maskSecrets', () => {
  it('hides password-like assignments, bearer tokens, keys, url passwords and resident numbers', () => {
    expect(maskSecrets('password: hunter2 입니다')).toBe('password: *** 입니다')
    expect(maskSecrets('비밀번호=abc123!')).toBe('비밀번호=***')
    expect(maskSecrets('Authorization: Bearer abcdefghijklmnop1234')).toContain('Bearer ***')
    expect(maskSecrets('jdbc 접속 mysql://admin:p4ss@db.local/x')).toBe('jdbc 접속 mysql://admin:***@db.local/x')
    expect(maskSecrets('-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY-----')).toBe('[개인 키 가림]')
    expect(maskSecrets('주민번호 960618-1234567')).toBe('주민번호 ******-*******')
  })
  it('leaves ordinary sentences and long class names alone', () => {
    expect(maskSecrets('비밀번호가 안 바뀌어요')).toBe('비밀번호가 안 바뀌어요')
    expect(maskSecrets('AbstractAutowireCapableBeanFactory 에서 오류')).toBe('AbstractAutowireCapableBeanFactory 에서 오류')
    expect(maskSecrets('mytoken 이 만료')).toBe('mytoken 이 만료')
  })
})

describe('formatForAgent', () => {
  it('writes the room, senders, preface and one line per message with the Seoul time', () => {
    const { text, included, dropped } = formatForAgent({
      room,
      messages: [message('a', '로그인이 안되는 것 같아요'), message('b', '확인해주세요', { user: 'kim', ts: '2026-11-30T05:03:00.000Z' })]
    })
    expect(text).toContain('[로켓챗 요청] #AI-4 (채널)')
    expect(text).toContain('보낸 사람: hong, kim')
    expect(text).toContain(DEFAULT_PREFACE)
    expect(text).toContain('[2026-11-30 14:02] hong: 로그인이 안되는 것 같아요')
    expect(text).toContain('[2026-11-30 14:03] kim: 확인해주세요')
    expect(included).toEqual(['a', 'b'])
    expect(dropped).toBe(0)
  })

  it('names a direct message by the other person', () => {
    const { text } = formatForAgent({ room: { id: 'd', type: 'd', name: 'hong', displayName: '홍길동' }, messages: [message('a', 'hi')] })
    expect(text).toContain('홍길동 님과의 대화 (DM)')
  })

  it('skips system messages, marks thread replies and attachments, indents extra lines, masks secrets', () => {
    const { text, included } = formatForAgent({
      room,
      messages: [
        message('s', '', { system: 'uj' }),
        message('a', '에러 로그\nNPE at Foo.java:10\npassword: hunter2', { threadId: 't1', attachments: [{ title: 'error.png', kind: 'image', link: '' }] })
      ]
    })
    expect(included).toEqual(['a'])
    expect(text).toContain('hong: (스레드) 에러 로그\n  NPE at Foo.java:10\n  password: *** [첨부: error.png]')
    expect(text).not.toContain('hunter2')
  })

  it('can drop the preface', () => {
    const { text } = formatForAgent({ room, messages: [message('a', 'x')], preface: '' })
    expect(text).not.toContain('원인을 분석')
    expect(text.startsWith('[로켓챗 요청]')).toBe(true)
  })

  it('stays within the limit by dropping the oldest messages and says how many', () => {
    const messages = Array.from({ length: 200 }, (_, i) => message(`m${i}`, `메시지 번호 ${i} ${'가'.repeat(60)}`))
    const { text, included, dropped } = formatForAgent({ room, messages })
    expect(text.length).toBeLessThanOrEqual(MAX_TEXT_LENGTH)
    expect(dropped).toBeGreaterThan(0)
    expect(dropped).toBe(200 - included.length)
    expect(included.at(-1)).toBe('m199')
    expect(included[0]).toBe(`m${200 - included.length}`)
    expect(text).toContain(`(길이 제한으로 앞의 ${dropped}건을 뺐습니다)`)
    expect(text).toContain('메시지 번호 199')
  })

  it('cuts a single message that alone is too long, keeping the end marker', () => {
    const { text, included } = formatForAgent({ room, messages: [message('big', '나'.repeat(20000))] })
    expect(text.length).toBeLessThanOrEqual(MAX_TEXT_LENGTH)
    expect(included).toEqual(['big'])
    expect(text).toContain('…')
    expect(text.endsWith('--- 끝 ---')).toBe(true)
  })
})
