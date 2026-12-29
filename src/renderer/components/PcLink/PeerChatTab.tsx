// A tab that continues an agent running on a linked PC: its conversation, a line to send (with pictures),
// its numbered questions, Claude's question card and stop. Only that: the shell is the other PC's, and
// nothing of its files opens here.
import { Fragment, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { RiCloseLine, RiImageAddLine } from 'react-icons/ri'
import { turnUsageSpots, turnUsageText } from '../../lib/agentTurnUsage'
import { answerableAskItem, pendingAskItem } from '../../lib/askQuestion'
import { addPeerEcho, applyPeerFrame, emptyPeerChat, type PeerChatFrame } from '../../lib/peerChat'
import { copyToClipboard } from '../../lib/terminalClipboard'
import { useAskQuestionStore } from '../../stores/askQuestionStore'
import { toast } from '../../stores/toastStore'
import type { AgentAskAnswer, AgentChatItem, AgentChatSubagent } from '../../types'
import { AskQuestionCard, AskQuestionSummary } from '../AgentChat/AskQuestionCard'
import { ChatMarkdown } from '../AgentChat/ChatMarkdown'
import { useApprovalArming, isApprovalClick } from '../AgentChat/useApprovalArming'
import '../AgentChat/AgentChat.css'
import './PeerChat.css'
import { usePeerImages } from './usePeerImages'

export interface PeerChatTarget {
  peerId: string
  peerName: string
  shellId: string
  agentName: string
}

const STATUS_LABELS = new Map([['idle', '대기'], ['working', '작업 중'], ['blocked', '확인 필요'], ['starting', '시작 중'], ['error', '오류']])
const SUBAGENT_LABELS: Record<AgentChatSubagent['status'], string> = { starting: '시작 중', running: '작업 중', completed: '완료', error: '오류', stopped: '중지', unknown: '확인 중' }

/** What the agent handed to others: who is still on it, and what each one answered */
function Subagents({ agents }: { agents: AgentChatSubagent[] }) {
  const running = agents.filter(agent => agent.status === 'starting' || agent.status === 'running').length
  return (
    <details className="peer-chat-subagents">
      <summary>하위 에이전트 {agents.length}{running > 0 && ` · 작업 중 ${running}`}</summary>
      <ul>
        {agents.map(agent => (
          <li key={agent.id}>
            <details className="peer-chat-fold" data-error={agent.status === 'error' || undefined}>
              <summary><strong>{agent.name || '하위 에이전트'}</strong> {SUBAGENT_LABELS[agent.status]}</summary>
              {agent.task && <pre>{agent.task}</pre>}
              {agent.result && <pre>{agent.result}</pre>}
            </details>
          </li>
        ))}
      </ul>
    </details>
  )
}

// A link in the other PC's conversation names that PC's files or a page: following it here would take
// this window away or open a file of this PC. Its address is copied instead.
function copyLink(event: MouseEvent<HTMLDivElement>) {
  const link = event.target instanceof Element ? event.target.closest('a') : null
  if (!link) return
  event.preventDefault()
  event.stopPropagation()
  const href = link.getAttribute('href')
  if (href) void copyToClipboard(href).then(copied => { if (copied) toast.info('링크 주소를 복사했습니다', href) })
}

function Item({ item }: { item: AgentChatItem }) {
  if (item.kind === 'user') return <div className="peer-chat-user">{item.text ?? (item.hasImage ? '(이미지)' : '')}</div>
  if (item.kind === 'assistant') return <ChatMarkdown text={item.text ?? ''} />
  if (item.kind === 'thinking') return <details className="peer-chat-fold"><summary>생각</summary><pre>{item.text}</pre></details>
  if (item.kind === 'tool' && item.tool?.question) return <AskQuestionSummary tool={item.tool} />
  if (item.kind === 'tool' && item.tool) {
    const { name, summary, input, result, diff, isError } = item.tool
    return (
      <details className="peer-chat-fold" data-error={isError || undefined}>
        <summary><strong>{name}</strong> {summary}</summary>
        <pre>{diff?.length ? diff.join('\n') : input}</pre>
        {result && <pre>{result}</pre>}
      </details>
    )
  }
  return <pre className="peer-chat-note" data-error={item.isError || undefined}>{item.text}</pre>
}

function Question({ approval, disabled, onAnswer }: {
  approval: NonNullable<PeerChatFrame['approval']>
  disabled: boolean
  onAnswer: (key: string) => void
}) {
  // A question that just appeared (or a window just focused) does not take a click
  const { armed, canActivate } = useApprovalArming()
  return (
    <div className="peer-chat-question" role="group" aria-label="확인 요청">
      <p>{approval.question ?? '에이전트가 확인을 요청했습니다.'}</p>
      {approval.detail.length > 0 && <pre>{approval.detail.join('\n')}</pre>}
      {approval.partial && <p className="peer-chat-hint">내용이 길어 일부만 보입니다. 전체 내용은 상대 PC 에서 확인해 주세요.</p>}
      {/* A question of the CLI's own screen (Claude's choices) comes without options: it is answered there */}
      {approval.terminalOnly || approval.options.length === 0 ? <p className="peer-chat-hint">이 질문은 상대 PC 에서 답해 주세요.</p> : (
        <div className="peer-chat-options">
          {approval.options.map(option => (
            <button key={option.key} type="button" className="btn-secondary" disabled={!armed || disabled || option.phoneBlocked}
              title={option.phoneBlocked ? '상대 PC 에서 골라 주세요' : undefined}
              onClick={event => { if (isApprovalClick(event) && canActivate()) onAnswer(option.key) }}>
              {option.key}. {option.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function PeerChatTab({ target }: { target: PeerChatTarget }) {
  const api = window.electronAPI
  const [view, setView] = useState(emptyPeerChat)
  const [closed, setClosed] = useState<string | null>(null)
  const [isOpen, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [isSending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const chatIdRef = useRef<string | null>(null)
  const { images, add: addImages, remove: removeImage, upload: uploadImages, clear: clearImages, forget: forgetImages } = usePeerImages()
  const pickerRef = useRef<HTMLInputElement>(null)
  const logRef = useRef<HTMLDivElement>(null)
  const isAtBottomRef = useRef(true)

  useEffect(() => {
    const chatId = crypto.randomUUID()
    chatIdRef.current = chatId
    setView(emptyPeerChat())
    setClosed(null)
    setError(null)
    setOpen(false)
    forgetImages()
    const stop = api.onPcLinkChatEvent?.(event => {
      if (event.chatId !== chatId) return
      if (event.type === 'frame') return setView(current => applyPeerFrame(current, event.frame))
      // The reason comes before the channel closes: keep the first one
      setClosed(current => current ?? event.error ?? '상대 PC 와의 연결이 끊어졌습니다.')
    })
    api.pcLinkChatOpen?.(target.peerId, target.shellId, chatId)
      .then(result => {
        if (chatIdRef.current !== chatId) return
        if (result.success) setOpen(true)
        else setClosed(current => current ?? result.error)
      })
      .catch(() => { if (chatIdRef.current === chatId) setClosed('상대 PC 의 채팅을 열지 못했습니다.') })
    return () => {
      stop?.()
      chatIdRef.current = null
      void api.pcLinkChatClose?.(chatId)
    }
  }, [api, target.peerId, target.shellId, attempt, forgetImages])

  useEffect(() => {
    const log = logRef.current
    if (log && isAtBottomRef.current) log.scrollTop = log.scrollHeight
  }, [view.items, view.approval])

  const isLive = isOpen && closed === null
  const usageSpots = useMemo(() => turnUsageSpots(view.items), [view.items])

  // Claude's question screen: the same card as the PC's own chat, its answers carried to the other PC
  const askKey = `peer:${target.peerId}:${target.shellId}`
  const askSending = useAskQuestionStore(state => state.sending.get(askKey))
  const askOnOtherPc = useAskQuestionStore(state => state.inTerminal.get(askKey))
  const answerableAsk = answerableAskItem(view.items, view.approval ?? null)
  const pendingAsk = pendingAskItem(view.items)
  // Kept while its answer is on the way: the screen moves through the questions meanwhile
  const askCard = closed !== null ? null
    : answerableAsk && answerableAsk.id !== askOnOtherPc ? answerableAsk
      : askSending && pendingAsk?.id === askSending.itemId ? pendingAsk : null

  async function answerQuestions(itemId: string, answers: AgentAskAnswer[]) {
    const chatId = chatIdRef.current
    if (!chatId || !api.pcLinkChatAct) return { ok: false, error: '상대 PC 와의 연결이 끊어졌습니다.' }
    const result = await api.pcLinkChatAct({ chatId, action: 'questions', itemId, answers })
      .catch(() => ({ success: false as const, error: '요청하지 못했습니다.' }))
    return result.success ? { ok: result.ok, reason: result.reason, error: result.error } : { ok: false, error: result.error }
  }

  /** The other PC's answer when it did what was asked; else null, with the reason shown */
  async function ask(action: 'send' | 'image' | 'answer' | 'interrupt' | 'older', details: { text?: string; key?: string; signature?: string; data?: string; imageIds?: string[] } = {}) {
    const chatId = chatIdRef.current
    if (!chatId || !api.pcLinkChatAct) return null
    setError(null)
    const result = await api.pcLinkChatAct({ chatId, action, ...details }).catch(() => ({ success: false as const, error: '요청하지 못했습니다.' }))
    if (chatIdRef.current !== chatId) return null
    if (result.success && result.ok) return result
    setError(result.error ?? '요청을 처리하지 못했습니다.')
    return null
  }
  const act = (...args: Parameters<typeof ask>) => ask(...args).then(Boolean)

  const canSend = isLive && !isSending && !askCard && (Boolean(draft.trim()) || images.length > 0)

  async function send() {
    const text = draft.trim()
    if (!canSend) return
    setSending(true)
    isAtBottomRef.current = true
    const imageIds = await uploadImages(async data => (await ask('image', { data }))?.imageId ?? null)
    if (imageIds && await act('send', { text, ...(imageIds.length && { imageIds }) })) {
      setDraft('')
      clearImages()
      setView(current => addPeerEcho(current, text, imageIds.length > 0))
    } else if (imageIds) {
      // The other PC may no longer hold them: the next try sends them over again
      forgetImages()
    }
    setSending(false)
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = [...event.clipboardData.files].filter(file => file.type.startsWith('image/'))
    if (!files.length) return
    event.preventDefault()
    addImages(files)
  }

  function onFileDrag(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    event.stopPropagation()
    if (event.type === 'drop' && isLive) addImages(event.dataTransfer.files)
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    void send()
  }

  return (
    <section className="peer-chat" aria-label={`${target.peerName} 의 ${target.agentName}`} onDragOver={onFileDrag} onDrop={onFileDrag}>
      <header className="peer-chat-head">
        <strong>{view.title ?? target.agentName}</strong>
        <span>{view.title ? `${target.peerName} · ${target.agentName}` : target.peerName}</span>
        {view.status && STATUS_LABELS.has(view.status) && <span className="peer-chat-status" data-status={view.status}>{STATUS_LABELS.get(view.status)}</span>}
        {view.status === 'working' && isLive && <button type="button" className="btn-secondary" onClick={() => void act('interrupt')}>중지</button>}
      </header>
      {view.subagents.length > 0 && <Subagents agents={view.subagents} />}
      <div ref={logRef} className="peer-chat-log" onClick={copyLink} onAuxClick={copyLink}
        onScroll={event => {
          const log = event.currentTarget
          isAtBottomRef.current = log.scrollHeight - log.scrollTop - log.clientHeight < 40
        }}>
        {view.hasOlder && isLive && <button type="button" className="btn-secondary peer-chat-older" onClick={() => void act('older')}>이전 대화 더 보기</button>}
        {view.items.length === 0 && closed === null && <p className="peer-chat-hint">{view.state ? '대화가 시작되면 여기에 보입니다.' : '상대 PC 에서 대화를 가져오는 중…'}</p>}
        {view.items.map(item => {
          const usage = usageSpots.get(item.id)
          const line = usage && turnUsageText(usage)
          return (
            <Fragment key={item.id}>
              <Item item={item} />
              {line && <p className="peer-chat-usage" title={line.title}>{line.text}</p>}
            </Fragment>
          )
        })}
        {view.state === 'ended' && <p className="peer-chat-hint">이 셸의 에이전트가 끝났습니다.</p>}
      </div>
      {closed !== null && (
        <div className="peer-chat-closed" role="alert">
          <span>{closed}</span>
          <button type="button" className="btn-secondary" onClick={() => setAttempt(value => value + 1)}>다시 연결</button>
        </div>
      )}
      {askCard && <AskQuestionCard key={askCard.id} shellId={askKey} item={askCard} agentName={askCard.tool?.name === 'AskUserQuestion' ? 'Claude' : 'Antigravity'} onAnswer={answerQuestions} />}
      {view.approval && !askCard && closed === null && (
        <Question key={view.approval.signature} approval={view.approval} disabled={!isLive} onAnswer={key => void act('answer', { key, signature: view.approval!.signature })} />
      )}
      {error && <p className="peer-chat-error" role="alert">{error}</p>}
      {images.length > 0 && (
        <ul className="peer-chat-images" aria-label="첨부한 이미지">
          {images.map(image => (
            <li key={image.key}>
              <img src={image.url} alt={image.file.name || '붙여넣은 이미지'} />
              <button type="button" aria-label="이미지 빼기" title="빼기" disabled={isSending} onClick={() => removeImage(image.key)}><RiCloseLine size={14} /></button>
            </li>
          ))}
        </ul>
      )}
      <div className="peer-chat-composer">
        <input ref={pickerRef} type="file" accept="image/png,image/jpeg" multiple hidden
          onChange={event => { addImages(event.target.files ?? []); event.target.value = '' }} />
        <button type="button" className="btn-secondary peer-chat-attach" aria-label="이미지 첨부" title="이미지 첨부 (붙여넣기·끌어 놓기도 됩니다)"
          disabled={!isLive || isSending} onClick={() => pickerRef.current?.click()}>
          <RiImageAddLine size={16} />
        </button>
        <textarea value={draft} rows={2} maxLength={32000} disabled={!isLive} aria-label="보낼 글" onPaste={onPaste}
          placeholder={isLive ? '상대 PC 의 에이전트에게 보내기 (Enter 보내기, Shift+Enter 줄 바꿈)' : ''}
          onChange={event => setDraft(event.target.value)} onKeyDown={onKeyDown} />
        <button type="button" className="btn-primary" disabled={!canSend} onClick={() => void send()}>{isSending ? '보내는 중…' : '보내기'}</button>
      </div>
    </section>
  )
}
