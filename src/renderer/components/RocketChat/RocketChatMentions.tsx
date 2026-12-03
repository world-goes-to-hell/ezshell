import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import type { RocketChatMentionMember } from '../../types'
import { rocketChatMentionRanges } from '../../lib/rocketChatMentionText'

type Scope = { roomId: string; viewId: string }
type Mention = { start: number; end: number; query: string }
type Search = { query: string; viewId: string; members: RocketChatMentionMember[]; failed: boolean }

function mentionAtCaret(input: HTMLTextAreaElement): Mention | null {
  const caret = input.selectionStart
  if (caret !== input.selectionEnd) return null
  const left = input.value.slice(Math.max(0, caret - 66), caret)
  const match = /(?:^|[\s([{“‘"'])@([\p{L}\p{N}\p{M}_.-]{0,64})$/u.exec(left)
  if (!match) return null
  const query = match[1]
  const tail = /^[\p{L}\p{N}\p{M}_.-]+/u.exec(input.value.slice(caret))?.[0] ?? ''
  return { start: caret - query.length - 1, end: caret + tail.replace(/\.+$/, '').length, query }
}

export function useRocketChatMentions(input: RefObject<HTMLTextAreaElement | null>, scope: Scope | undefined,
  onDraft: (text: string) => void, maxLength: number) {
  const id = useId()
  const [mention, setMention] = useState<Mention | null>(null)
  const [search, setSearch] = useState<Search | null>(null)
  const [highlight, setHighlight] = useState(0)
  const composing = useRef(false)
  const dismissed = useRef<{ text: string; caret: number } | null>(null)
  const pendingCaret = useRef<number | null>(null)
  const query = mention?.query
  const roomId = scope?.roomId
  const viewId = scope?.viewId
  const open = scope !== undefined && mention !== null
  const result = open && search?.viewId === viewId && search?.query === query ? search : null
  const members = result?.members ?? []
  const highlighted = Math.min(highlight, members.length - 1)

  useEffect(() => {
    if (roomId === undefined || viewId === undefined || query === undefined) return
    let current = true
    const timeout = window.setTimeout(() => {
      const finish = (items: RocketChatMentionMember[], failed: boolean) => {
        if (current) setSearch({ viewId, query, members: items, failed })
      }
      void window.electronAPI.rocketChatMentionMembers({ roomId, viewId, query }).then(reply => {
        if (reply.success) finish(reply.members, false)
        else finish([], true)
      }).catch(() => finish([], true))
    }, 160)
    return () => { current = false; window.clearTimeout(timeout) }
  }, [roomId, viewId, query])

  useLayoutEffect(() => {
    const caret = pendingCaret.current
    const field = input.current
    if (caret === null || !field) return
    pendingCaret.current = null
    field.focus({ preventScroll: true })
    field.setSelectionRange(caret, caret)
  })

  function sync(field: HTMLTextAreaElement) {
    if (!scope || pendingCaret.current !== null || composing.current || document.activeElement !== field) return
    if (dismissed.current?.text === field.value && dismissed.current.caret === field.selectionStart) return
    dismissed.current = null
    const next = mentionAtCaret(field)
    if (next?.start === mention?.start && next?.end === mention?.end && next?.query === mention?.query) return
    if (next?.query !== mention?.query) { setSearch(null); setHighlight(0) }
    setMention(next)
  }

  function close() {
    const field = input.current
    if (field) dismissed.current = { text: field.value, caret: field.selectionStart }
    setMention(null)
    setSearch(null)
    setHighlight(0)
  }

  function pick(member: RocketChatMentionMember) {
    const field = input.current
    if (!field || !scope || !mention || !members.includes(member)) return
    const current = mentionAtCaret(field)
    if (!current || current.start !== mention.start || current.query !== mention.query) return
    const tail = field.value.slice(current.end)
    const separator = /^[\s.,!?;:)\]}]/u.test(tail) ? '' : ' '
    const prefix = field.value.slice(0, current.start) + `@${member.username}` + separator
    const text = prefix + tail
    if (text.length > maxLength) return
    close()
    dismissed.current = { text, caret: prefix.length }
    pendingCaret.current = prefix.length
    onDraft(text)
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open || composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return false
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
      return true
    }
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false
    if (members.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setHighlight((highlighted + step + members.length) % members.length)
      return true
    }
    if (event.key !== 'Enter' || (result && !members.length)) return false
    event.preventDefault()
    if (!event.repeat && members[highlighted]) pick(members[highlighted])
    return true
  }

  return {
    id, open, members, highlighted, sync, close, pick, onKeyDown,
    loading: result === null,
    status: !result ? '참여자를 찾는 중…' : result.failed ? '참여자를 불러오지 못했습니다.' : '일치하는 참여자가 없습니다.',
    startComposition: () => { composing.current = true; close() },
    endComposition: (field: HTMLTextAreaElement) => { composing.current = false; sync(field) }
  }
}

export function RocketChatMentionList({ id, members, highlighted, status, pick }: ReturnType<typeof useRocketChatMentions>) {
  const list = useRef<HTMLUListElement>(null)
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [highlighted])
  return <div className="rocketchat-mention-popup">
    <ul id={id} ref={list} role="listbox" aria-label="멘션할 참여자">
      {members.map((member, index) => <li key={member.username} id={`${id}-${index}`} role="option"
        aria-selected={index === highlighted} onMouseDown={event => event.preventDefault()} onClick={() => pick(member)}>
        <strong>{member.name || `@${member.username}`}</strong>
        {member.name && <span>@{member.username}</span>}
      </li>)}
    </ul>
    {members.length === 0 && <p role="status">{status}</p>}
  </div>
}

export function RocketChatMentionText({ text, usernames }: { text: string; usernames?: string[] }) {
  if (!usernames?.length) return text
  const confirmed = new Set(usernames.map(username => username.toLowerCase()))
  const parts = []
  let cursor = 0
  for (const { start, end } of rocketChatMentionRanges(text, confirmed)) {
    parts.push(text.slice(cursor, start), <span key={start} className="rocketchat-message-mention">{text.slice(start, end)}</span>)
    cursor = end
  }
  return [...parts, text.slice(cursor)]
}
