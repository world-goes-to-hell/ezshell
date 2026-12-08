import { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { RiArrowDownSLine, RiArrowGoBackLine, RiChat3Line, RiCloseLine,
  RiAttachment2, RiExternalLinkLine, RiFileLine, RiPaletteLine, RiSearchLine, RiSendPlaneLine } from 'react-icons/ri'
import { formatBytes } from '../../lib/mcpLabels'
import { useThemeStore } from '../../stores/themeStore'
import { CHAT_PRESETS, chatAppearance, chatPickerAppThemes, chatThemeChoice, FOLLOW_APP_CHAT_THEME } from '../../themes/chatThemes'
import type { RocketChatAgentDraft, RocketChatMessage, RocketChatRoom, RocketChatRoomSync, RocketChatThreadRequest } from '../../types'
import { SelectMenu, type SelectMenuOption } from '../ui/SelectMenu'
import { TerminalContextMenu } from '../Terminal/TerminalContextMenu'
import { openBrowserLink, webLinkItems } from '../Terminal/TerminalWebLinkMenu'
import { RocketChatMessageMenu } from './RocketChatMessageMenu'
import { MessageTranscript, author, type MessageMenu } from './RocketChatTranscript'
import { RocketChatThread } from './RocketChatThread'
import { RocketChatMessageChangeDialog } from './RocketChatMessageChangeDialog'
import { RocketChatProfileDialog } from './RocketChatProfileDialog'
import { RocketChatMentionList, useRocketChatMentions } from './RocketChatMentions'
import { RocketChatSearch } from './RocketChatSearch'
import { RocketChatAttachmentPreview, type AttachmentPreview } from './RocketChatAttachment'
import { quickReactions, readReactionUsage, recordReactionUse } from './rocketChatReactions'

const MAX_SELECTION = 200
const MAX_DRAFT_LENGTH = 65_536
const MAX_FILES = 10
const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_TOTAL_BYTES = 50 * 1024 * 1024
const MAX_PREVIEW_BYTES = 10 * 1024 * 1024
const MIN_SPLIT_WIDTH = 640
const CHAT_THEME_KEY = 'ezshell.rocketchat.theme'
const PRESENCE_LABELS = { offline: '오프라인', online: '온라인', away: '자리 비움', busy: '다른 용무 중' }
const CHAT_THEME_OPTIONS: SelectMenuOption[] = [
  { value: FOLLOW_APP_CHAT_THEME, label: '앱 테마 따르기' },
  ...CHAT_PRESETS.map(({ id, name, colors }) => themeOption(id, name, colors.bgPrimary, colors.accent))
]

function themeOption(value: string, label: string, backgroundColor: string, color: string): SelectMenuOption {
  return { value, label, icon: <span className="rocketchat-theme-swatch" aria-hidden="true" style={{ backgroundColor, color }} /> }
}

type ScrollAnchor = { id: string; offset: number }
type LinkMenu = { x: number; y: number; href: string; trigger: HTMLButtonElement }
type RoomScroll = { list: HTMLUListElement; anchor: ScrollAnchor | null; top: number; bottom: boolean }
export const rocketRoomName = (room: RocketChatRoom) => room.displayName || room.name || '이름 없는 대화'
const nearBottom = (list: HTMLUListElement | null) => !list || list.scrollHeight - list.clientHeight - list.scrollTop <= 24
const byTime = (a: RocketChatMessage, b: RocketChatMessage) => a.ts.localeCompare(b.ts)

function captureScrollAnchor(list: HTMLUListElement | null): ScrollAnchor | null {
  if (!list) return null
  const top = list.getBoundingClientRect().top
  for (const row of list.querySelectorAll<HTMLElement>('[data-message-id]')) {
    const bounds = row.getBoundingClientRect()
    if (bounds.bottom > top && row.dataset.messageId) return { id: row.dataset.messageId, offset: bounds.top - top }
  }
  return null
}

function restoreScrollAnchor(list: HTMLUListElement, anchor: ScrollAnchor) {
  const row = list.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(anchor.id)}"]`)
  if (!row) return false
  list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - anchor.offset
  return true
}

function DraftFile({ file, disabled, onRemove }: { file: File; disabled: boolean; onRemove: () => void }) {
  const [preview, setPreview] = useState<string>()
  useEffect(() => {
    if (file.size > MAX_PREVIEW_BYTES || !/^image\/(?:png|jpeg|webp|gif|bmp|avif)$/i.test(file.type)) return
    const url = URL.createObjectURL(file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  return <li className="rocketchat-draft-file">
    {preview ? <img src={preview} alt="" onError={() => setPreview(undefined)} /> : <RiFileLine size={17} aria-hidden="true" />}
    <span className="rocketchat-draft-file-name" title={file.name}>{file.name}</span>
    <small>{formatBytes(file.size)}</small>
    <button type="button" className="modal-close-btn" aria-label={`${file.name} 첨부 제거`} title="첨부 제거"
      onClick={onRemove} disabled={disabled}><RiCloseLine size={16} aria-hidden="true" /></button>
  </li>
}

export function RoomMessages({ room, onCompose, menuContainer, theme, themeOptions, onTheme, detached = false, active = true, onDetach, onDirectRoom, onOpenBrowser }: {
  room: RocketChatRoom
  onCompose: (draft: RocketChatAgentDraft) => void
  menuContainer: HTMLElement | null
  theme: string
  themeOptions: SelectMenuOption[]
  onTheme: (theme: string) => void
  detached?: boolean
  active?: boolean
  onDetach?: () => void
  onDirectRoom?: (roomId: string) => void
  onOpenBrowser?: () => void
}) {
  const Heading = detached ? 'h2' : Dialog.Title
  const [messages, setMessages] = useState<RocketChatMessage[]>([])
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [selectedSender, setSelectedSender] = useState<RocketChatMessage | null>(null)
  const [loading, setLoading] = useState(true)
  const [ready, setReady] = useState(false)
  const [draft, setDraft] = useState('')
  const [files, setFiles] = useState<{ id: string; file: File }[]>([])
  const [replyTo, setReplyTo] = useState<RocketChatMessage | null>(null)
  const [missingReplyId, setMissingReplyId] = useState<string>()
  const [draftError, setDraftError] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [highlightedId, setHighlightedId] = useState<string>()
  const [removedSearchIds, setRemovedSearchIds] = useState<ReadonlySet<string>>(new Set())
  const [searchContext, setSearchContext] = useState<RocketChatMessage[] | null>(null)
  const [attachmentPreview, setAttachmentPreview] = useState<AttachmentPreview | null>(null)
  const [thread, setThread] = useState<{ request: RocketChatThreadRequest; rootId: string; trigger: HTMLElement } | null>(null)
  const [visitedThreadRoots, setVisitedThreadRoots] = useState<ReadonlyMap<string, RocketChatMessage>>(() => new Map())
  const threadRoots = useMemo(() => {
    const roots = new Map(visitedThreadRoots)
    for (const message of searchContext ?? []) if (!message.threadId) roots.set(message.id, message)
    for (const message of messages) if (!message.threadId) roots.set(message.id, message)
    return roots
  }, [visitedThreadRoots, searchContext, messages])
  const [canSplit, setCanSplit] = useState(false)
  const [threadPosting, setThreadPosting] = useState(false)
  const threadPanelId = useId()
  const conversation = useRef<HTMLDivElement>(null)
  const threadDrafts = useRef(new Map<string, string>())
  const [profile, setProfile] = useState<{ message: RocketChatMessage; trigger: HTMLButtonElement } | null>(null)
  const showingSearchContext = searchContext !== null
  const roomHidden = Boolean(thread && !canSplit)
  const searchInput = useRef<HTMLInputElement>(null)
  const searchButton = useRef<HTMLButtonElement>(null)
  const contextList = useRef<HTMLUListElement>(null)
  const contextRequest = useRef(0)
  const searchReturnTop = useRef<number | null>(null)
  const jumpTo = useRef<string | null>(null)
  const [menu, setMenu] = useState<MessageMenu | null>(null)
  const [linkMenu, setLinkMenu] = useState<LinkMenu | null>(null)
  const [messageChange, setMessageChange] = useState<{ kind: 'edit' | 'delete'; message: RocketChatMessage; row: HTMLElement } | null>(null)
  const [reactionUsage, setReactionUsage] = useState(readReactionUsage)
  const [reacting, setReacting] = useState(false)
  const [reactionError, setReactionError] = useState('')
  const [posting, setPosting] = useState(false)
  const [postError, setPostError] = useState('')
  const [retrySeconds, setRetrySeconds] = useState(0)
  const [composing, setComposing] = useState(false)
  const [limited, setLimited] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [syncError, setSyncError] = useState('')
  const [awayFromLatest, setAwayFromLatest] = useState(false)
  const [newMessages, setNewMessages] = useState<ReadonlySet<string>>(new Set())
  const [typing, setTyping] = useState<string[]>([])
  const [error, setError] = useState('')
  const view = useRef<{ id: string; started: boolean; pending: boolean; done: boolean } | null>(null)
  const attachmentScope = ready && view.current ? { roomId: room.id, viewId: view.current.id } : undefined
  const showProfile = active && attachmentScope && room.type !== 'd'
    ? (message: RocketChatMessage, trigger: HTMLButtonElement) => setProfile({ message, trigger }) : undefined
  const last = useRef<string | null>(null)
  const selectionFocus = useRef<string | null>(null)
  const list = useRef<HTMLUListElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const keepBottom = useRef(false)
  const scrollAfterUpdate = useRef(true)
  const scrollAnchor = useRef<ScrollAnchor | null>(null)
  const roomScroll = useRef<RoomScroll | null>(null)
  const previousScrollTop = useRef(0)
  const draftId = useRef<string | null>(null)
  const postInFlight = useRef(false)
  const retryUntil = useRef(0)
  const reactionInFlight = useRef(false)
  const composeInFlight = useRef(false)
  const menuTarget = menu && messages.find(message => message.id === menu.id)
  const latestMessageId = messages[messages.length - 1]?.id
  const coolingDown = retrySeconds > 0
  const postBlocked = room.encrypted ? '종단간 암호화가 설정된 방입니다. 로켓챗에서 메시지를 보내 주세요.'
    : room.archived ? '보관된 방입니다.' : ''
  const canPost = !missingReplyId && Boolean(draft.trim() || files.length)
  const mentions = useRocketChatMentions(input, active && !roomHidden && !selecting && !posting && !postBlocked ? attachmentScope : undefined,
    updateDraft, MAX_DRAFT_LENGTH)

  const receiveRoomSync = useEffectEvent((change: RocketChatRoomSync) => {
    if (view.current?.id !== change.viewId || 'threadId' in change) return
    if ('typing' in change) {
      setTyping(change.typing)
      return
    }
    if ('draftError' in change) {
      setDraftError(change.draftError)
      return
    }
    if ('error' in change) {
      setSyncError(change.error)
      return
    }
    setSyncError('')
    const { added, updated, removed } = change
    if (!added.length && !updated.length && !removed.length) return
    const deleted = new Set(removed)
    const edited = new Map(updated.map(message => [message.id, message]))
    setVisitedThreadRoots(roots => {
      if (!roots.size) return roots
      const next = new Map(roots)
      let changed = false
      for (const id of deleted) if (next.delete(id)) changed = true
      for (const [id, message] of edited) {
        if (!next.has(id)) continue
        next.set(id, message)
        changed = true
      }
      return changed ? next : roots
    })
    const follow = !roomHidden && !searchContext && nearBottom(list.current)
    if (follow) scrollAfterUpdate.current = true
    setMessages(value => {
      const changed = value.filter(message => !deleted.has(message.id)).map(message => edited.get(message.id) ?? message)
      if (!added.length) return changed
      const known = new Set(changed.map(message => message.id))
      return [...changed, ...added.filter(message => !known.has(message.id))].sort(byTime)
    })
    if (follow) clearNewMessages()
    else if (added.length || deleted.size) {
      const incoming = added.filter(message => !message.mine && !message.system).map(message => message.id)
      setNewMessages(current => new Set([...current].filter(id => !deleted.has(id)).concat(incoming)))
    }
    if (deleted.size) {
      if (searchOpen) setRemovedSearchIds(ids => new Set([...ids, ...deleted]))
      if (highlightedId && deleted.has(highlightedId)) {
        contextRequest.current++
        setHighlightedId(undefined)
      }
      setSelected(current => new Set([...current].filter(id => !deleted.has(id))))
      if (last.current && deleted.has(last.current)) last.current = null
      if (selectedSender && deleted.has(selectedSender.id)) setSelectedSender(null)
      if (menu && deleted.has(menu.id)) setMenu(null)
      if (replyTo && deleted.has(replyTo.id)) {
        changeReply(null)
        setPostError('답글을 달 메시지가 삭제되었습니다.')
      }
    }
    const editedReply = replyTo && edited.get(replyTo.id)
    if (editedReply) setReplyTo(editedReply)
    if (searchContext) setSearchContext(context => context?.filter(message => !deleted.has(message.id))
      .map(message => edited.get(message.id) ?? message) ?? null)
  })

  const loadInitialHistory = useEffectEvent(() => { void loadHistory() })
  useEffect(() => {
    const id = crypto.randomUUID()
    view.current = { id, started: false, pending: false, done: false }
    const unsubscribe = window.electronAPI.onRocketChatRoomSync(change => receiveRoomSync(change))
    loadInitialHistory()
    return () => {
      view.current = null
      unsubscribe()
      void window.electronAPI.rocketChatHistoryClose(id).catch(() => {})
    }
  }, [room.id])

  const stopTyping = useEffectEvent(() => sendTyping(false))
  useEffect(() => {
    if (active) return
    stopTyping()
    setMenu(null)
    setLinkMenu(null)
    setMessageChange(null)
    setAttachmentPreview(null)
  }, [active])

  async function loadHistory() {
    const opened = view.current
    if (!opened || opened.pending || opened.done) return
    opened.pending = true
    setLoading(true)
    setLoadError('')
    try {
      const result = await window.electronAPI.rocketChatHistory({ roomId: room.id, viewId: opened.id, start: !opened.started })
      if (view.current !== opened) return
      if (!result.success) {
        setLoadError(result.error)
        return
      }
      if (result.messages.length) {
        if (opened.started) scrollAnchor.current = captureScrollAnchor(list.current)
        setMessages(value => {
          const known = new Set(value.map(message => message.id))
          return [...result.messages.filter(message => !known.has(message.id)), ...value].sort(byTime)
        })
      }
      opened.started = true
      opened.done = result.done
      if (result.roomDraft) {
        draftId.current = result.roomDraft.id
        setDraft(result.roomDraft.text)
        setReplyTo(result.roomDraft.reply)
        setMissingReplyId(result.roomDraft.missingReplyId)
      }
      setReady(true)
    } catch {
      if (view.current === opened) setLoadError('대화를 읽지 못했습니다.')
    } finally {
      opened.pending = false
      if (view.current === opened) setLoading(false)
    }
  }

  function handleTopReached() {
    if (ready && !loadError) void loadHistory()
  }

  function updateLatestPosition(transcript: HTMLUListElement) {
    const away = !nearBottom(transcript)
    setAwayFromLatest(away)
    if (!away) clearNewMessages()
  }

  function handleTranscriptScroll() {
    const transcript = list.current
    if (!transcript || roomHidden || searchContext) return
    const previous = previousScrollTop.current
    previousScrollTop.current = transcript.scrollTop
    updateLatestPosition(transcript)
    if (transcript.scrollTop <= 1 && previous > 1) handleTopReached()
  }

  function rememberRoomScroll() {
    const transcript = showingSearchContext ? contextList.current : list.current
    if (roomHidden || !transcript?.clientHeight) return
    const bottom = !showingSearchContext && nearBottom(transcript)
    roomScroll.current = { list: transcript, anchor: bottom ? null : captureScrollAnchor(transcript), top: transcript.scrollTop, bottom }
  }

  const updateWidth = useEffectEvent((width: number) => {
    const fits = width >= MIN_SPLIT_WIDTH
    if (fits === canSplit) return
    if (thread) rememberRoomScroll()
    setCanSplit(fits)
  })
  useLayoutEffect(() => {
    const element = conversation.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => updateWidth(entry.contentRect.width))
    observer.observe(element)
    updateWidth(element.clientWidth)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (roomHidden || !roomScroll.current) return
    const saved = roomScroll.current
    roomScroll.current = null
    const transcript = showingSearchContext ? contextList.current : list.current
    if (transcript !== saved.list) return
    if (saved.bottom) transcript.scrollTop = transcript.scrollHeight
    else if (!saved.anchor || !restoreScrollAnchor(transcript, saved.anchor)) transcript.scrollTop = saved.top
    if (!showingSearchContext) {
      previousScrollTop.current = transcript.scrollTop
      updateLatestPosition(transcript)
    }
  }, [thread, roomHidden, showingSearchContext])

  useLayoutEffect(() => {
    const transcript = list.current
    if (!transcript || showingSearchContext || roomHidden) return
    const returnTop = searchReturnTop.current
    searchReturnTop.current = null
    const anchor = scrollAnchor.current
    scrollAnchor.current = null
    if (scrollAfterUpdate.current && messages.length) {
      transcript.scrollTop = transcript.scrollHeight
      scrollAfterUpdate.current = false
    } else if (returnTop !== null) {
      transcript.scrollTop = returnTop
    } else if (anchor) restoreScrollAnchor(transcript, anchor)
    if (returnTop !== null || anchor || nearBottom(transcript)) previousScrollTop.current = transcript.scrollTop
    updateLatestPosition(transcript)
  }, [messages, showingSearchContext, roomHidden])

  useLayoutEffect(() => {
    const id = jumpTo.current
    const transcript = searchContext ? contextList.current : list.current
    if (!transcript || !id) return
    const row = transcript.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)
    if (!row) return
    jumpTo.current = null
    row.scrollIntoView({ block: 'center' })
    row.focus({ preventScroll: true })
    if (!searchContext) {
      previousScrollTop.current = transcript.scrollTop
      updateLatestPosition(transcript)
    }
  }, [highlightedId, searchContext])

  const handleChatShortcut = useEffectEvent((event: KeyboardEvent) => {
      if (event.key === 'Escape' && event.target === input.current && mentions.open) return
      if (detached && event.key === 'Escape' && !event.defaultPrevented) {
        const target = event.target instanceof HTMLElement ? event.target : null
        if (target?.closest('.rocketchat-composer')?.querySelector('.rocketchat-mention-popup')) return
        if (thread && (roomHidden || !searchOpen || target?.closest('.rocketchat-thread-panel'))) {
          event.preventDefault()
          if (!threadPosting) closeThread()
          return
        }
        if (searchOpen) {
          event.preventDefault()
          closeSearch()
          return
        }
      }
      if (roomHidden) return
      if (!(event.ctrlKey || event.metaKey) || (event.code !== 'KeyF' && event.key.toLowerCase() !== 'f') ||
          event.altKey || event.shiftKey || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      if (searchInput.current) searchInput.current.focus()
      else setSearchOpen(true)
  })
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => handleChatShortcut(event)
    menuContainer?.addEventListener('keydown', shortcut, true)
    return () => menuContainer?.removeEventListener('keydown', shortcut, true)
  }, [menuContainer])

  useEffect(() => {
    const opened = view.current
    const transcript = list.current
    if (!active || !ready || !opened || !transcript || roomHidden || showingSearchContext || !latestMessageId || (!room.unread && !room.mentions && !room.alert)) return
    const readTarget = { roomId: room.id, viewId: opened.id, messageId: latestMessageId }
    let stopped = false
    let timer: number
    const canRead = () => view.current === opened && document.visibilityState === 'visible' &&
      document.hasFocus() && nearBottom(transcript)
    function scheduleRead(delay = 250) {
      window.clearTimeout(timer)
      if (!canRead()) return
      timer = window.setTimeout(async () => {
        if (!canRead()) return
        try {
          const result = await window.electronAPI.rocketChatReadRoom(readTarget)
          if (!stopped && result.success && result.retryIn) scheduleRead(result.retryIn)
        } catch { /* Retry after another visible update or focus. */ }
      }, delay)
    }
    const refresh = () => scheduleRead()
    scheduleRead()
    transcript.addEventListener('scroll', refresh)
    window.addEventListener('focus', refresh)
    window.addEventListener('blur', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      transcript.removeEventListener('scroll', refresh)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('blur', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [active, ready, latestMessageId, room.id, room.unread, room.mentions, room.alert, room.updatedAt, showingSearchContext, roomHidden])

  useEffect(() => {
    if (!coolingDown) return
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((retryUntil.current - Date.now()) / 1000))
      setRetrySeconds(remaining)
      if (!remaining) setPostError('')
    }, 200)
    return () => window.clearInterval(timer)
  }, [coolingDown])

  useLayoutEffect(() => {
    const transcript = list.current
    if (!transcript) return
    let previousHeight = transcript.clientHeight
    const observer = new ResizeObserver(() => {
      if (transcript.hidden) return
      const height = transcript.clientHeight
      if (height < previousHeight && transcript.scrollHeight - previousHeight - transcript.scrollTop < 3) {
        transcript.scrollTop = transcript.scrollHeight
      }
      previousHeight = height
      updateLatestPosition(transcript)
    })
    observer.observe(transcript)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (!replyTo || selecting) return
    const frame = window.requestAnimationFrame(() => input.current?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [replyTo, selecting])

  useLayoutEffect(() => {
    if (keepBottom.current && list.current) list.current.scrollTop = list.current.scrollHeight
    keepBottom.current = false
  }, [replyTo, selecting])

  useLayoutEffect(() => {
    const id = selectionFocus.current
    if (!id) return
    selectionFocus.current = null
    const row = list.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)
    const target = selecting ? row?.querySelector('input') : row
    ;(target ?? list.current)?.focus({ preventScroll: true })
  }, [selecting])

  function select(ids: string[], include: boolean) {
    const next = new Set(selected)
    let capped = false
    for (const id of ids) {
      if (!include) next.delete(id)
      else if (next.size < MAX_SELECTION) next.add(id)
      else if (!next.has(id)) capped = true
    }
    setSelected(next)
    setLimited(capped)
    setError('')
  }

  function toggle(message: RocketChatMessage, shift: boolean) {
    let ids = [message.id]
    if (shift && last.current) {
      const from = messages.findIndex(message => message.id === last.current)
      const to = messages.findIndex(item => item.id === message.id)
      if (from >= 0 && to >= 0) ids = messages.slice(Math.min(from, to), Math.max(from, to) + 1).map(message => message.id)
    }
    const include = !selected.has(message.id)
    last.current = message.id
    setSelectedSender(include && message.user ? message : null)
    select(ids, include)
  }

  function clearSelection() {
    selectionFocus.current = last.current
    changeSelectionMode(false)
    last.current = null
    setSelectedSender(null)
    select([...selected], false)
  }

  function rememberTranscriptBottom() {
    const transcript = list.current
    keepBottom.current = Boolean(transcript && transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop < 3)
  }

  function changeSelectionMode(next: boolean) {
    rememberTranscriptBottom()
    if (next) sendTyping(false)
    setSelecting(next)
  }

  function selectFromMenu(message: RocketChatMessage) {
    if (!selecting) {
      selectionFocus.current = message.id
      changeSelectionMode(true)
    }
    toggle(message, false)
  }

  function clearNewMessages() {
    setNewMessages(current => current.size ? new Set() : current)
  }

  function showLatest() {
    if (searchContext) {
      contextRequest.current++
      jumpTo.current = null
      setSearchContext(null)
      setHighlightedId(undefined)
      scrollAfterUpdate.current = true
    }
    clearNewMessages()
    setAwayFromLatest(false)
    if (list.current) list.current.scrollTop = list.current.scrollHeight
  }

  function closeSearch() {
    contextRequest.current++
    jumpTo.current = null
    setSearchContext(null)
    setHighlightedId(undefined)
    setRemovedSearchIds(new Set())
    setSearchOpen(false)
    searchButton.current?.focus({ preventScroll: true })
  }

  async function openMatch(message: RocketChatMessage) {
    const request = ++contextRequest.current
    const opened = view.current
    if (!opened?.started) return
    jumpTo.current = message.id
    setHighlightedId(message.id)
    if (messages.some(item => item.id === message.id)) {
      setSearchContext(null)
      const row = list.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(message.id)}"]`)
      if (!searchContext && row) {
        row.scrollIntoView({ block: 'center' })
        row.focus({ preventScroll: true })
        if (list.current) previousScrollTop.current = list.current.scrollTop
        jumpTo.current = null
      }
      return
    }
    if (!searchContext) searchReturnTop.current = list.current?.scrollTop ?? null
    setSearchContext([message])
    try {
      const result = await window.electronAPI.rocketChatSearchContext({ roomId: room.id, viewId: opened.id, messageId: message.id })
      if (request !== contextRequest.current || opened !== view.current || !result.success) return
      const context = result.messages
      jumpTo.current = message.id
      setSearchContext((context.some(item => item.id === message.id) ? context : [...context, message]).sort(byTime))
    } catch { /* The search hit remains visible. */ }
  }

  function saveDraft(text: string, replyToId: string | null) {
    const opened = view.current
    if (!opened?.started) return
    const content = text || replyToId ? { id: draftId.current ??= crypto.randomUUID(), text, replyToId } : null
    void window.electronAPI.rocketChatRoomDraft({ roomId: room.id, viewId: opened.id, draft: content }).then(result => {
      if (view.current === opened) setDraftError(result.success ? '' : result.error)
    }).catch(() => { if (view.current === opened) setDraftError('초안을 저장하지 못했습니다.') })
  }

  function sendTyping(active: boolean) {
    const opened = view.current
    if (opened?.started) void window.electronAPI.rocketChatTyping({ roomId: room.id, viewId: opened.id, active }).catch(() => {})
  }

  function updateDraft(text: string) {
    setDraft(text)
    sendTyping(Boolean(text.trim()))
    draftId.current = null
    saveDraft(text, replyTo?.id ?? missingReplyId ?? null)
    setPostError('')
  }

  function changeReply(message: RocketChatMessage | null) {
    rememberTranscriptBottom()
    if (message?.id !== (replyTo?.id ?? missingReplyId)) draftId.current = null
    setReplyTo(message ? { ...message } : null)
    setMissingReplyId(undefined)
    saveDraft(draft, message?.id ?? null)
    setPostError('')
  }

  async function react(message: RocketChatMessage, emoji: string) {
    const opened = view.current
    if (!opened?.started || postBlocked || reactionInFlight.current) return
    reactionInFlight.current = true
    setReacting(true)
    setReactionError('')
    const shouldReact = !message.reactions.some(reaction => reaction.emoji === emoji && reaction.mine)
    try {
      const result = await window.electronAPI.rocketChatReact({
        roomId: room.id, viewId: opened.id, messageId: message.id, emoji, shouldReact
      })
      if (opened !== view.current) return
      if (result.success) {
        if (shouldReact && result.message.reactions.some(reaction => reaction.emoji === emoji && reaction.mine)) {
          setReactionUsage(recordReactionUse(reactionUsage, emoji))
        }
        setMessages(value => value.map(item => item.id === message.id ? result.message : item))
      } else {
        setReactionError(result.error)
      }
    } catch {
      if (opened === view.current) setReactionError('리액션을 업데이트하지 못했습니다.')
    } finally {
      reactionInFlight.current = false
      if (opened === view.current) setReacting(false)
    }
  }

  function addFiles(incoming: File[]) {
    if (!incoming.length || !ready || postBlocked || postInFlight.current) return
    if (incoming.some(file => file.size > MAX_FILE_BYTES)) {
      setPostError('파일 하나당 20 MB까지 보낼 수 있습니다.')
      return
    }
    const totalBytes = files.reduce((total, { file }) => total + file.size, 0) + incoming.reduce((total, file) => total + file.size, 0)
    if (files.length + incoming.length > MAX_FILES || totalBytes > MAX_TOTAL_BYTES) {
      setPostError('한 번에 최대 10개, 전체 50 MB까지 첨부할 수 있습니다.')
      return
    }
    setFiles([...files, ...incoming.map(file => ({ id: crypto.randomUUID(), file }))])
    setPostError('')
    input.current?.focus()
  }

  function appendPosted(posted: RocketChatMessage[]) {
    setMessages(value => {
      const existing = new Set(value.map(message => message.id))
      return [...value, ...posted.filter(message => !existing.has(message.id))].sort(byTime)
    })
    showLatest()
    scrollAfterUpdate.current = true
  }

  async function postDraft() {
    const opened = view.current
    if (!opened?.started || postBlocked || !canPost || coolingDown || postInFlight.current) return
    mentions.close()
    sendTyping(false)
    draftId.current ??= crypto.randomUUID()
    postInFlight.current = true
    setPosting(true)
    setPostError('')
    try {
      const destination = { roomId: room.id, viewId: opened.id, text: draft, replyToId: replyTo?.id }
      if (files.length) {
        const selected = await Promise.all(files.map(async ({ id, file }) => ({
          id, name: file.name, type: file.type, data: await file.arrayBuffer()
        }))).catch(() => null)
        if (opened !== view.current) return
        if (!selected) {
          setPostError('첨부파일을 읽지 못했습니다. 파일을 다시 선택해 주세요.')
          return
        }
        const result = await window.electronAPI.rocketChatSendAttachments({ ...destination, files: selected })
        if (opened !== view.current) return
        if (result.success && result.sent.length) {
          const delivered = new Set(result.sent.map(item => item.id))
          appendPosted(result.sent.map(item => item.message))
          setFiles(current => current.filter(file => !delivered.has(file.id)))
          draftId.current = null
          setDraft('')
          saveDraft('', result.error ? replyTo?.id ?? null : null)
        }
        if (!result.success) postFailure(result.error, result.retryIn)
        else if (result.error) setPostError(result.error)
        else if (result.success) setReplyTo(null)
        return
      }
      const result = await window.electronAPI.rocketChatSendMessage({
        ...destination, draftId: draftId.current
      })
      if (opened !== view.current) return
      if (!result.success) {
        postFailure(result.error, result.retryIn)
        return
      }
      appendPosted([result.message])
      draftId.current = null
      setDraft('')
      setReplyTo(null)
      saveDraft('', null)
    } catch {
      if (opened === view.current) setPostError('전송 결과를 확인하지 못했습니다. 같은 내용을 다시 보내면 기존 전송도 확인합니다.')
    } finally {
      postInFlight.current = false
      if (opened === view.current) setPosting(false)
    }
  }

  function postFailure(reason: string, wait?: number) {
    setPostError(reason)
    if (wait && wait > 0) {
      retryUntil.current = Date.now() + wait
      setRetrySeconds(Math.ceil(wait / 1000))
    }
  }

  async function compose(messageIds: string[]) {
    const opened = view.current
    if (!ready || !opened || !messageIds.length || composeInFlight.current) return
    composeInFlight.current = true
    setComposing(true)
    setError('')
    try {
      const result = await window.electronAPI.rocketChatCompose({ roomId: room.id, viewId: opened.id, messageIds })
      if (opened !== view.current) {
        if (result.success) void window.electronAPI.rocketChatDiscardDraft(result.id).catch(() => {})
        return
      }
      if (result.success) onCompose(result)
      else setError(result.error)
    } catch {
      if (opened === view.current) setError('보낼 내용을 만들지 못했습니다.')
    } finally {
      composeInFlight.current = false
      if (opened === view.current) setComposing(false)
    }
  }

  const historyStatus = loading ? (ready ? '이전 글 불러오는 중…' : '대화를 불러오는 중…')
    : composing && !selecting ? '요청 준비 중…' : null

  function openThread(message: RocketChatMessage, trigger: HTMLElement) {
    if (!attachmentScope || room.encrypted || selecting || threadPosting) return
    const rootId = message.threadId || message.id
    setMenu(null)
    if (thread?.rootId === rootId) {
      const panel = document.getElementById(threadPanelId)
      ;(panel?.querySelector('textarea') ?? panel?.querySelector('button'))?.focus({ preventScroll: true })
      return
    }
    rememberRoomScroll()
    mentions.close()
    sendTyping(false)
    setThread({ request: { ...attachmentScope, messageId: message.id }, rootId, trigger })
  }

  function closeThread() {
    if (!thread) return
    rememberRoomScroll()
    setThread(null)
    window.requestAnimationFrame(() => {
      const transcript = showingSearchContext ? contextList.current : list.current
      const target = thread.trigger.isConnected ? thread.trigger : transcript
      target?.focus({ preventScroll: true })
    })
  }

  function showLinkMenu(event: MouseEvent<HTMLDivElement>) {
    if (selecting || !(event.target instanceof Element)) return
    const trigger = event.target.closest<HTMLButtonElement>('.rocketchat-markdown-link')
    const href = trigger?.dataset.href
    if (!href || !trigger || !event.currentTarget.contains(trigger)) return
    const bounds = trigger.getBoundingClientRect()
    setLinkMenu({ href, trigger, x: event.detail ? event.clientX : bounds.left, y: event.detail ? event.clientY : bounds.bottom })
  }

  return <>
    <header className="rocketchat-picker-header">
      <Heading className="modal-title">
        <RiChat3Line size={19} aria-hidden="true" />
        <span title={rocketRoomName(room)}>{rocketRoomName(room)}</span>
      </Heading>
      {room.presence && <span className="rocketchat-room-presence" data-presence={room.presence}>{PRESENCE_LABELS[room.presence]}</span>}
      <button type="button" ref={searchButton} className="modal-close-btn" aria-label="대화 검색" title="대화 검색 (Ctrl+F)"
        disabled={roomHidden} aria-pressed={searchOpen} onClick={() => { if (searchOpen) closeSearch(); else setSearchOpen(true) }}>
        <RiSearchLine size={17} aria-hidden="true" />
      </button>
      <SelectMenu ariaLabel="채팅 테마" value={theme} options={themeOptions} onChange={onTheme}
        icon={<RiPaletteLine size={16} aria-hidden="true" />} iconOnly size="compact" portalContainer={menuContainer} />
      {onDetach && <button type="button" className="modal-close-btn" aria-label="별도 창에서 열기" title="별도 창에서 열기" onClick={onDetach}>
        <RiExternalLinkLine size={17} aria-hidden="true" />
      </button>}
      {!detached && <Dialog.Close className="modal-close-btn" aria-label="대화 닫기" title="닫기"><RiCloseLine size={18} aria-hidden="true" /></Dialog.Close>}
    </header>
    <div className="rocketchat-conversation" ref={conversation} onClick={showLinkMenu} data-thread-open={Boolean(thread) || undefined}
      data-split={Boolean(thread && canSplit) || undefined}>
      {active && !selecting && linkMenu && <TerminalContextMenu
        key={`${linkMenu.href}:${linkMenu.x}:${linkMenu.y}`} className="rocketchat-link-menu"
        position={linkMenu} portalContainer={menuContainer} top={[]}
        target={{ name: linkMenu.href, hint: '웹 주소', items: webLinkItems(linkMenu.href, async destination => {
          if (await openBrowserLink(linkMenu.href, destination) && destination === 'internal') onOpenBrowser?.()
        }, {
          labels: { internal: 'ezShell 브라우저로 이동', external: '기본 브라우저로 이동', copy: '복사' },
          copyOnly: !/^https?:\/\//i.test(linkMenu.href) || linkMenu.href.length > 4096
        }) }}
        onClose={() => {
          setLinkMenu(null)
          if (linkMenu.trigger.isConnected && !linkMenu.trigger.closest('[inert], [hidden]')) {
            linkMenu.trigger.focus({ preventScroll: true })
          }
        }} />}
      <div className="rocketchat-room-content" hidden={roomHidden}>
        {searchOpen && <RocketChatSearch roomId={room.id} viewId={ready ? view.current?.id : undefined} encrypted={room.encrypted}
          messages={messages} removed={removedSearchIds} input={searchInput} onClose={closeSearch} onSelect={message => void openMatch(message)} />}
        {syncError && <div className="rocketchat-picker-tools rocketchat-history-error" role="status">{syncError}</div>}
        {!selecting && error && <div className="rocketchat-picker-tools rocketchat-history-error">
          <span className="rocketchat-error" role="alert">{error}</span>
        </div>}
        {loadError && <div className="rocketchat-picker-tools rocketchat-history-error">
          <span className="rocketchat-error" role="alert">{loadError}</span>
          <button type="button" className="btn-secondary" onClick={() => void loadHistory()}>다시 불러오기</button>
        </div>}
        <div className="rocketchat-transcript">
          {historyStatus && <span className="rocketchat-history-loading" role="status">{historyStatus}</span>}
          <MessageTranscript messages={messages} list={list} selecting={selecting} selected={selected}
            hidden={showingSearchContext} highlightedId={highlightedId} emptyMessage={loading || loadError ? undefined : '표시할 메시지가 없습니다.'}
            composing={composing} onToggle={toggle} canReact={!postBlocked && !reacting} onReact={(message, emoji) => void react(message, emoji)}
            attachmentScope={attachmentScope} onAttachmentPreview={setAttachmentPreview} onProfile={showProfile}
            onMenu={setMenu} onScroll={handleTranscriptScroll} onReachTop={handleTopReached}
            onOpenThread={ready && !room.encrypted ? openThread : undefined} openThreadId={thread?.rootId} threadPanelId={threadPanelId}
            threadRoots={threadRoots} />
          {searchContext && <MessageTranscript messages={searchContext} list={contextList} selecting={false} selected={selected}
            composing={false} canReact={false} preview highlightedId={highlightedId}
            attachmentScope={attachmentScope} onAttachmentPreview={setAttachmentPreview} onProfile={showProfile}
            onOpenThread={ready && !room.encrypted ? openThread : undefined} openThreadId={thread?.rootId} threadPanelId={threadPanelId}
            threadRoots={threadRoots} />}
          {active && (showingSearchContext || awayFromLatest) && <button type="button"
            className={`rocketchat-jump-latest ${newMessages.size ? 'btn-primary' : 'btn-secondary'}`} onClick={() => {
              showLatest()
              window.requestAnimationFrame(() => list.current?.focus({ preventScroll: true }))
            }}>
            <RiArrowDownSLine size={16} aria-hidden="true" />
            <span aria-live="polite">{newMessages.size ? '최신 글로 이동' : '마지막으로 이동'}</span>
          </button>}
        </div>
        {active && attachmentPreview && <RocketChatAttachmentPreview preview={attachmentPreview} onClose={() => setAttachmentPreview(null)} />}
        {active && profile && attachmentScope && <RocketChatProfileDialog name={author(profile.message)} username={profile.message.user}
          avatarRequest={{ ...attachmentScope, messageId: profile.message.id }}
          trigger={profile.trigger} onClose={() => setProfile(null)} onOpenDirect={async () => {
            const result = await window.electronAPI.rocketChatOpenDirectRoom({ ...attachmentScope, messageId: profile.message.id })
            if (result.success && !result.opened) onDirectRoom?.(result.roomId)
            return result
          }} />}
        {!showingSearchContext && !selecting && !postBlocked && <div className="rocketchat-typing" role="status">
          {typing.length === 1 ? `${typing[0]}님이 입력 중…` : typing.length > 1 ? `${typing.length}명이 입력 중…` : null}
        </div>}
        {active && menu && menuTarget && <RocketChatMessageMenu
          key={`${menu.id}:${menu.x}:${menu.y}`} position={menu} portalContainer={menuContainer}
          message={menuTarget} quick={quickReactions(reactionUsage)}
          reacting={reacting || selecting || Boolean(postBlocked)} replyingDisabled={posting || selecting || Boolean(postBlocked)}
          selected={selected.has(menuTarget.id)} selectionDisabled={posting || composing} changeDisabled={!ready || selecting || Boolean(postBlocked)}
          quickTaskDisabled={!ready || composing} onQuickTask={() => void compose([menuTarget.id])}
          onSelectMessage={() => selectFromMenu(menuTarget)}
          onOpenThread={ready && !room.encrypted && !selecting && !threadPosting ? () => openThread(menuTarget, menu.row) : undefined}
          onChange={kind => { setMenu(null); setMessageChange({ kind, message: menuTarget, row: menu.row }) }}
          onClose={() => {
            setMenu(null)
            const target = menu.row.querySelector('input') ?? menu.row
            target.focus({ preventScroll: true })
          }}
          onReply={() => changeReply(menuTarget)} onReact={emoji => void react(menuTarget, emoji)} />}
        {active && attachmentScope && messageChange && <RocketChatMessageChangeDialog
          kind={messageChange.kind} message={messageChange.message} maxLength={MAX_DRAFT_LENGTH}
          onSave={change => window.electronAPI.rocketChatChangeMessage({ ...attachmentScope, messageId: messageChange.message.id, ...change })}
          onRestoreFocus={() => {
            const target = messageChange.row.isConnected ? messageChange.row : list.current
            if (!target?.closest('[inert]')) target?.focus({ preventScroll: true })
          }}
          onClose={() => setMessageChange(null)} />}
        {reactionError && <div className="rocketchat-picker-tools rocketchat-history-error">
          <span className="rocketchat-error" role="alert">{reactionError}</span>
        </div>}
        {!selecting && (postBlocked ? <div className="rocketchat-composer rocketchat-composer-notice">{postBlocked}</div>
          : <form className="rocketchat-composer" onSubmit={event => { event.preventDefault(); void postDraft() }}
              onDragOver={event => {
                if (!event.dataTransfer.types.includes('Files')) return
                event.preventDefault()
                event.dataTransfer.dropEffect = ready && !posting ? 'copy' : 'none'
              }}
              onDrop={event => {
                if (!event.dataTransfer.types.includes('Files')) return
                event.preventDefault()
                addFiles(Array.from(event.dataTransfer.files))
              }}>
            <input ref={fileInput} type="file" hidden multiple aria-label="첨부할 파일 선택"
              onChange={event => {
                addFiles(Array.from(event.currentTarget.files ?? []))
                event.currentTarget.value = ''
              }} />
            <div className="rocketchat-compose-box">
              {(replyTo || missingReplyId) && <div className="rocketchat-reply">
                <RiArrowGoBackLine size={15} aria-hidden="true" />
                <div>
                  <strong>{replyTo ? `${author(replyTo)}에게 답글` : '답글 원문을 찾을 수 없습니다.'}</strong>
                  <span>{replyTo ? replyTo.text || replyTo.attachments[0]?.title || '첨부 메시지' : '계속 작성하려면 답글 대상을 해제해 주세요.'}</span>
                </div>
                <button type="button" className="modal-close-btn" aria-label="답글 취소" disabled={posting}
                  onClick={() => { changeReply(null); input.current?.focus() }}><RiCloseLine size={16} aria-hidden="true" /></button>
              </div>}
              {files.length > 0 && <ul className="rocketchat-draft-files" aria-label="보낼 첨부파일">
                {files.map(({ id, file }) => <DraftFile key={id} file={file} disabled={posting}
                  onRemove={() => { setFiles(current => current.filter(item => item.id !== id)); setPostError('') }} />)}
              </ul>}
              <textarea ref={input} aria-label="로켓챗 메시지" placeholder={replyTo ? '답글 쓰기' : '메시지 쓰기'} rows={1} maxLength={MAX_DRAFT_LENGTH}
                disabled={!ready} readOnly={posting} value={draft}
                aria-autocomplete="list" aria-controls={mentions.open ? mentions.id : undefined}
                aria-activedescendant={mentions.open && mentions.highlighted >= 0 ? `${mentions.id}-${mentions.highlighted}` : undefined}
                aria-describedby={postError || coolingDown || draftError ? 'rocketchat-compose-help rocketchat-compose-error' : 'rocketchat-compose-help'}
                onChange={event => {
                  updateDraft(event.currentTarget.value)
                  mentions.sync(event.currentTarget)
                }}
                onSelect={event => mentions.sync(event.currentTarget)}
                onCompositionStart={mentions.startComposition} onCompositionEnd={event => mentions.endComposition(event.currentTarget)}
                onBlur={() => { sendTyping(false); mentions.close() }}
                onPaste={event => {
                  const pasted = Array.from(event.clipboardData.files)
                  if (!pasted.length) return
                  event.preventDefault()
                  addFiles(pasted)
                }}
                onKeyDown={event => {
                  if (mentions.onKeyDown(event)) return
                  if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey ||
                    event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                  event.preventDefault()
                  if (!event.repeat) void postDraft()
                }} />
              {mentions.open && <RocketChatMentionList {...mentions} />}
              <div className="rocketchat-compose-actions">
                <button type="button" className="btn-secondary rocketchat-attach" aria-label="파일 첨부" title="이미지 또는 파일 첨부"
                  disabled={!ready || posting} onClick={() => fileInput.current?.click()}>
                  <RiAttachment2 size={16} aria-hidden="true" />첨부
                </button>
                <div className="rocketchat-compose-shortcuts" id="rocketchat-compose-help">
                  <span><kbd>Enter</kbd> {mentions.open && (mentions.members.length > 0 || mentions.loading) ? '선택' : '전송'}</span>
                  <span><kbd>Shift+Enter</kbd> 줄바꿈</span>
                </div>
                <button type="submit" className="btn-primary rocketchat-post" disabled={!ready || posting || coolingDown || !canPost}>
                  <RiSendPlaneLine size={15} aria-hidden="true" />{posting ? (files.length ? '첨부 보내는 중…' : '보내는 중…') : replyTo ? '답글 보내기' : '보내기'}
                </button>
              </div>
            </div>
            {(postError || coolingDown || draftError) && <p className="rocketchat-composer-error rocketchat-error" id="rocketchat-compose-error" role="alert">
              {coolingDown ? `전송이 제한되었습니다. ${retrySeconds}초 후 다시 보낼 수 있습니다.` : postError || draftError}
            </p>}
          </form>)}
        {selecting && <footer className="rocketchat-selection-bar">
          <div className="rocketchat-picker-tools">
            <span className="rocketchat-selection-count" aria-live="polite">{selected.size}개 선택</span>
            <button type="button" className="btn-secondary" disabled={composing}
              onClick={clearSelection}>{selected.size ? '선택 해제' : '선택 종료'}</button>
            {selectedSender && <button type="button" className="rocketchat-select-person btn-secondary" disabled={composing}
              onClick={() => select(messages.filter(item => item.user === selectedSender.user).reverse().map(item => item.id), true)}>
              {author(selectedSender)}의 불러온 글 모두 선택
            </button>}
          </div>
          {limited && <p className="rocketchat-note" role="status">한 번에 메시지 200개까지 선택할 수 있습니다.</p>}
          {error && <p className="rocketchat-error" role="alert">{error}</p>}
          <button type="button" className="modal-btn btn-primary rocketchat-send" disabled={composing || !selected.size}
            onClick={() => void compose([...selected])}>{composing ? '내용 만드는 중…' : '에이전트에게 보내기'}</button>
        </footer>}
      </div>
      {thread && <RocketChatThread key={thread.rootId} id={threadPanelId} request={thread.request} rootId={thread.rootId} active={active} postBlocked={postBlocked}
        drafts={threadDrafts.current} onClose={closeThread} onPostingChange={setThreadPosting} onAttachmentPreview={setAttachmentPreview}
        onRoot={message => setVisitedThreadRoots(roots => new Map(roots).set(message.id, message))}
        onPosted={message => {
          if (!roomHidden && !showingSearchContext && nearBottom(list.current)) scrollAfterUpdate.current = true
          setMessages(value => value.some(row => row.id === message.id) ? value : [...value, message].sort(byTime))
        }} />}
    </div>
  </>
}

export function useRocketChatTheme() {
  const customThemes = useThemeStore(state => state.customThemes)
  const [savedTheme, setSavedTheme] = useState(() => localStorage.getItem(CHAT_THEME_KEY))
  const appThemes = useMemo(() => chatPickerAppThemes(customThemes), [customThemes])
  const themeOptions = useMemo(() => [
    ...CHAT_THEME_OPTIONS,
    ...appThemes.map(({ id, name, preview }) => themeOption(id, name, preview.primary, preview.accent))
  ], [appThemes])
  const choice = chatThemeChoice(savedTheme ?? FOLLOW_APP_CHAT_THEME)
  const theme = themeOptions.some(option => option.value === choice) ? choice : FOLLOW_APP_CHAT_THEME
  const appearance = useMemo(() => {
    const appearance = chatAppearance(theme, customThemes)
    const colors = appThemes.find(option => option.id === theme)?.colors
    if (!appearance || !colors) return appearance
    return {
      ...appearance,
      style: {
        ...appearance.style,
        '--accent-hover': colors.accentHover,
        '--accent-active': colors.accentActive,
        '--bg-active': colors.bgActive,
        '--bg-modifier-hover': colors.bgModifierHover,
        '--bg-modifier-selected': colors.bgModifierSelected,
        '--info': colors.info
      }
    }
  }, [appThemes, customThemes, theme])

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === CHAT_THEME_KEY || event.key === null) setSavedTheme(localStorage.getItem(CHAT_THEME_KEY))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  function selectTheme(next: string) {
    localStorage.setItem(CHAT_THEME_KEY, next)
    setSavedTheme(next)
  }
  return { theme, themeOptions, appearance, selectTheme }
}

export function RocketChatPicker({ room, onClose, onCompose, onDetach, onDirectRoom }: {
  room: RocketChatRoom
  onClose: () => void
  onCompose: (draft: RocketChatAgentDraft) => void
  onDetach: () => void
  onDirectRoom: (roomId: string) => void
}) {
  const { theme, themeOptions, appearance, selectTheme } = useRocketChatTheme()
  const [menuContainer, setMenuContainer] = useState<HTMLDivElement | null>(null)

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content ref={setMenuContainer} className="modal-content rocketchat-picker" aria-describedby={undefined}
          onEscapeKeyDown={event => {
            if (event.target instanceof HTMLTextAreaElement && event.target.closest('.rocketchat-composer')?.querySelector('.rocketchat-mention-popup')) {
              event.preventDefault()
              return
            }
            const thread = menuContainer?.querySelector<HTMLButtonElement>('.rocketchat-thread-panel [aria-label="스레드 닫기"]')
            const close = menuContainer?.querySelector<HTMLButtonElement>('.rocketchat-room-content:not([hidden]) .rocketchat-search [aria-label="검색 닫기"]')
            const inThread = event.target instanceof HTMLElement && event.target.closest('.rocketchat-thread-panel')
            if (thread && (!close || inThread) && !event.defaultPrevented) { event.preventDefault(); thread.click(); return }
            if (close && !event.defaultPrevented) { event.preventDefault(); close.click() }
          }}
          data-chat-theme={theme} style={appearance?.style}>
          <RoomMessages key={room.id} room={room} onCompose={onCompose} menuContainer={menuContainer} onDetach={onDetach} onDirectRoom={onDirectRoom} onOpenBrowser={onClose}
            theme={theme} themeOptions={themeOptions} onTheme={selectTheme} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
