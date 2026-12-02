import { useEffect, useRef, useState, type RefObject } from 'react'
import { RiCloseLine } from 'react-icons/ri'
import type { RocketChatMessage } from '../../types'

const MAX_QUERY = 200
const time = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Seoul' })

function excerpt(message: RocketChatMessage, query: string) {
  const text = message.text.replace(/\s+/g, ' ')
  const index = text.toLowerCase().indexOf(query.toLowerCase())
  const start = Math.max(0, index - 50)
  const end = start + 160
  return (!text && message.attachments.map(file => file.title).join(', ')) ||
    (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '')
}

export function RocketChatSearch({ roomId, viewId, encrypted, messages, removed, input, onClose, onSelect }: {
  roomId: string
  viewId: string | undefined
  encrypted: boolean
  messages: RocketChatMessage[]
  removed: ReadonlySet<string>
  input: RefObject<HTMLInputElement | null>
  onClose: () => void
  onSelect: (message: RocketChatMessage) => void
}) {
  const [query, setQuery] = useState('')
  const [remote, setRemote] = useState<RocketChatMessage[]>([])
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [searched, setSearched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const revision = useRef(0)
  const pending = useRef(false)
  const term = query.trim()
  const needle = term.toLowerCase()
  const local = term ? messages.filter(message => message.text.toLowerCase().includes(needle)) : []
  const loaded = new Set(messages.map(message => message.id))
  const matches = [...local, ...remote.filter(message => !loaded.has(message.id) && !removed.has(message.id))]
    .sort((a, b) => b.ts.localeCompare(a.ts))

  useEffect(() => { input.current?.focus() }, [input])

  async function search(offset = 0) {
    if (!viewId || !term || encrypted || pending.current) return
    const request = revision.current
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const result = await window.electronAPI.rocketChatSearch({ roomId, viewId, query: term, offset })
      if (request !== revision.current) return
      if (!result.success) {
        setError(result.error)
        return
      }
      setSearched(true)
      setNextOffset(result.nextOffset)
      setRemote(current => offset ? [...new Map([...current, ...result.messages].map(message => [message.id, message])).values()] : result.messages)
    } catch {
      if (request === revision.current) setError('이전 기록을 검색하지 못했습니다.')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return <section className="rocketchat-search" aria-label="대화 검색">
    <form role="search" onSubmit={event => {
      event.preventDefault()
      if (!searched || nextOffset !== null) void search(nextOffset ?? 0)
    }}>
      <input ref={input} type="search" aria-label="메시지 검색어" placeholder="대화 내용 검색" value={query}
        maxLength={MAX_QUERY} onChange={event => {
          revision.current++
          setQuery(event.target.value)
          setRemote([])
          setNextOffset(null)
          setSearched(false)
          setError('')
        }} />
      {!encrypted && <button type="submit" className="btn-secondary"
        disabled={!viewId || !term || busy || (searched && nextOffset === null)}>
        {busy ? '검색 중…' : !searched ? '이전 기록까지 검색' : nextOffset === null ? '이전 기록 검색 완료' : '다음 결과'}
      </button>}
      <button type="button" className="modal-close-btn" aria-label="검색 닫기" onClick={onClose}><RiCloseLine size={16} /></button>
    </form>
    {error && <p className="rocketchat-error" role="alert">{error}</p>}
    {term && <>
      <p className="rocketchat-search-count" role="status">{matches.length ? `검색 결과 ${matches.length}개` : '일치하는 메시지가 없습니다.'}</p>
      {matches.length > 0 && <ul aria-label="메시지 검색 결과">
        {matches.map(message => <li key={message.id}>
          <button type="button" onClick={() => onSelect(message)}>
            <strong>{message.name || message.user}</strong>
            <span>{excerpt(message, term)}</span>
            <time dateTime={message.ts}>{time.format(new Date(message.ts))}</time>
          </button>
        </li>)}
      </ul>}
    </>}
  </section>
}
