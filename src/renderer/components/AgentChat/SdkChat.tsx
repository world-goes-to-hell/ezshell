import { useCallback, useEffect, useRef, useState } from 'react'
import { RiSendPlane2Line } from 'react-icons/ri'
import type { SdkAction, SdkState } from '../../lib/sdkChat'
import { ChatMarkdown } from './ChatMarkdown'
import { useCommandCompletion } from './useCommandCompletion'
import { useVoiceInput } from './useVoiceInput'
import { VoiceInputButton, VoiceInputLine } from './VoiceInput'
import './SdkChat.css'

const labels = { idle: '입력 대기', working: '작업 중', blocked: '응답 필요', error: '확인 필요' }

export function SdkChat({ shellId }: { shellId: string }) {
  const [state, setState] = useState<SdkState>()
  const [draft, setDraft] = useState('')
  const [error, setError] = useState(false)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const box = useRef<HTMLTextAreaElement>(null)
  // Commands go as text: this mode has no screen of the CLI's to open, so a pick only fills the name in
  const completion = useCommandCompletion({
    shellId, kind: state?.kind ?? null, draft, boxRef: box, disabled: !!state?.request, leading: 'text',
    place: (area, text, caret) => {
      area.value = text
      area.setSelectionRange(caret, caret)
      setDraft(text)
    }
  })
  const voice = useVoiceInput(box, (text, caret) => { completion.typed(caret); setDraft(text) }, 16000)
  const log = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const request = state?.request
  const busy = state?.status === 'working' || !!request
  const run = useCallback(async (action: SdkAction) => {
    const result = await window.electronAPI.sdkChat(shellId, action).catch(() => null)
    if (!result) { setError(true); return }
    setError(false)
    setState(old => !old || result.revision >= old.revision ? result : old)
    if (action.type === 'send') setDraft(value => value === action.text ? '' : value)
  }, [shellId])
  useEffect(() => {
    const off = window.electronAPI.onSdkChatChanged(id => { if (id === shellId) void run({ type: 'read' }) })
    void run({ type: 'read' })
    return off
  }, [run, shellId])
  useEffect(() => { setAnswers({}) }, [request?.key])
  useEffect(() => {
    if (log.current && follow.current) log.current.scrollTop = log.current.scrollHeight
  }, [state])
  const submit = () => {
    if (busy || !state || !draft.trim() || voice.busy) return
    follow.current = true
    void run({ type: 'send', text: draft })
  }
  const name = state?.kind === 'claude' ? 'Claude · stream-json' : 'Codex · App Server'
  return (
    <div className="agent-chat-cover sdk-chat" tabIndex={-1} role="region" aria-label="SDK 채팅">
      <div className="agent-chat-head">
        <strong>{state ? name : 'SDK'}</strong>
        <span className="sdk-folder" title={state?.cwd}>{state?.cwd}</span>
        <span role="status">{state ? labels[state.status] : '연결 중…'}</span>
      </div>
      <div className="agent-chat-log" ref={log} onScroll={event => {
        const el = event.currentTarget
        follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 50
      }}>
        {state?.messages.length === 0 && <p className="sdk-note">첫 메시지를 보내면 이 폴더에서 공식 CLI를 실행합니다. 신뢰하는 폴더인지 확인하세요.</p>}
        {state?.messages.map((m, i) => (
          <div key={i} className="agent-chat-row">
            {m.role === 'user' ? <div className="agent-chat-user-message"><div className="agent-chat-bubble">{m.text}</div></div>
              : m.role === 'assistant' ? <ChatMarkdown text={m.text} />
              : <div className="sdk-note">{m.text}</div>}
          </div>
        ))}
      </div>
      {error && <div role="alert">세션 요청을 처리하지 못했습니다. <button onClick={() => void run({ type: 'read' })}>다시 확인</button></div>}
      {request && <div className="sdk-request" key={request.key}>
        <strong>{request.label}</strong>
        <pre>{request.details}</pre>
        {request.questions?.map((q, i) => <div key={i}>
          <label>{q.text}
            <input value={answers[q.id] ?? ''} maxLength={4000} onChange={event => setAnswers({ ...answers, [q.id]: event.target.value })} />
          </label>
          {q.options?.map(option => <button key={option} type="button" className="btn-secondary" onClick={() => setAnswers({ ...answers, [q.id]: option })}>{option}</button>)}
        </div>)}
        <button type="button" className="btn-secondary" onClick={() => void run({ type: 'answer', key: request.key, allow: false, answers })}>거절</button>
        <button type="button" className="btn-primary" disabled={request.questions?.some(q => !answers[q.id]?.trim())}
          onClick={() => void run({ type: 'answer', key: request.key, allow: true, answers })}>{request.questions ? '답변 보내기' : '이번만 허용'}</button>
      </div>}
      <div className="agent-chat-composer" onKeyDown={voice.onEscape}>
        <VoiceInputLine voice={voice} />
        {completion.menu}
        <div className="agent-chat-composer-row">
          <textarea ref={box} className="agent-chat-input" id={'agent-chat-input-' + shellId} value={draft} rows={1} maxLength={16000}
            placeholder="메시지 입력 (Enter 전송, Shift+Enter 줄바꿈)" aria-label="SDK 메시지"
            onSelect={event => completion.moved(event.currentTarget.selectionStart)} {...completion.aria}
            onChange={event => { setDraft(event.target.value); completion.typed(event.target.selectionStart) }} onKeyDown={event => {
              if (voice.onKeyDown(event) || completion.onKeyDown(event)) return
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault()
                if (!event.repeat) submit()
              }
            }} />
          <VoiceInputButton voice={voice} />
          {busy ? <button className="btn-secondary agent-chat-stop" onClick={() => void run({ type: 'stop' })}>중지</button>
            : <button className="agent-chat-send" disabled={!state || !draft.trim() || voice.busy} onClick={submit} aria-label="보내기"><RiSendPlane2Line /></button>}
        </div>
      </div>
    </div>
  )
}
