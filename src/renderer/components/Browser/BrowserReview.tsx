import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ClipboardEvent, FormEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  RiArrowDownSLine, RiArrowLeftLine, RiArrowRightLine, RiBookmark3Line, RiCloseLine,
  RiCodeSSlashLine, RiCursorLine, RiGlobalLine, RiImageAddLine, RiInformationLine, RiKey2Line, RiRefreshLine, RiSendPlane2Line, RiToolsLine
} from 'react-icons/ri'
import type { BrowserReviewAction, BrowserReviewProjects, BrowserReviewState, LocalAgentStatus } from '../../types'
import { chooseProject, chooseRecipient } from '../../lib/browserReviewProjects'
import { BrowserAddressBar } from './BrowserAddressBar'
import { uncoveredBox } from '../../lib/browserViewClip'
import { hasBookmark, useBrowserBookmarkStore } from '../../stores/browserBookmarkStore'
import { useTerminalStore } from '../../stores/terminalStore'
import { BrowserReviewHistory } from './BrowserReviewHistory'
import { BrowserLoginsDialog } from './BrowserLoginsDialog'
import { BrowserDataImportDialog } from './BrowserDataImportDialog'
import { BrowserSavedPages } from './BrowserSavedPages'
import { BrowserAgentHelpBar, BrowserAgentStrip, focusBrowserPage } from './BrowserAgentControls'
import { BrowserExtraTabs } from './BrowserExtraTabs'
import { setBrowserAgentTab } from '../../stores/browserAgentControlStore'
import { toast } from '../../stores/toastStore'
import './BrowserReview.css'

const statusLabels: Record<LocalAgentStatus, string> = {
  unknown: '연결됨', starting: '시작 중', idle: '대기 중', working: '작업 중',
  blocked: '응답 필요', error: '오류', ended: '종료됨', sleeping: '잠듦'
}

const MAX_ADDRESS_LENGTH = 4096

const appOverlays = '.browser-address-suggestions, [role="menu"], [role="dialog"], [role="alertdialog"], .context-menu, .tab-context-menu, .command-palette-overlay, .modal-overlay, .batch-overlay'
/** Panels that slide over the tab from a side: the page narrows to give way instead of hiding */
const sidePanels = '.sidebar.rail.peek-open .sidebar-panel, .sidebar-popover, .mcp-activity-panel:not(.is-window)'

type BrowserTool = 'element-picker'

interface PageDraft {
  draft: string
  attachments: { id: string; url: string }[]
  /** `force`: the request waits in the inbox behind the user's text in the agent's composer; 강제로 알리기 erases it */
  feedback: { text: string; error?: boolean; force?: { agentId: string; messageId: string } } | null
  readingImages: boolean
  sending: boolean
}

const EMPTY_DRAFT: PageDraft = { draft: '', attachments: [], feedback: null, readingImages: false, sending: false }

// An agent in the project's own folder needs no path beside its name; one in a worktree or subfolder shows it
const trimFolder = (folder: string) => folder.replace(/[\\/]+$/, '').toLowerCase()
const sameFolder = (a: string, b: string) => trimFolder(a) === trimFolder(b)

function BrowserPageAlert({ alert, onDismiss }: { alert: NonNullable<BrowserReviewState['alert']>; onDismiss: () => void }) {
  const confirm = useRef<HTMLButtonElement>(null)
  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onDismiss() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay browser-page-alert-overlay" />
        <Dialog.Content role="alertdialog" className="modal-content browser-page-alert"
          onPointerDownOutside={event => event.preventDefault()}
          onOpenAutoFocus={event => { event.preventDefault(); confirm.current?.focus() }}>
          <div className="browser-page-alert-header">
            <RiInformationLine size={21} aria-hidden="true" />
            <div>
              <Dialog.Title className="modal-title">페이지 알림</Dialog.Title>
              {alert.source && <p className="browser-page-alert-source" title={alert.source} dir="auto">{alert.source}</p>}
            </div>
          </div>
          <Dialog.Description className="browser-page-alert-message" tabIndex={0} dir="auto">{alert.message}</Dialog.Description>
          <div className="modal-actions">
            <button ref={confirm} type="button" className="btn-primary modal-btn" onClick={onDismiss}>확인</button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export default function BrowserReview({ tabId, isVisible, onActivate }: {
  tabId: string
  isVisible: boolean
  onActivate: () => void
}) {
  const api = window.electronAPI
  const browserRoot = useRef<HTMLElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const recipientField = useRef<HTMLSelectElement>(null)
  const bookmarksButton = useRef<HTMLButtonElement>(null)
  const importButton = useRef<HTMLButtonElement>(null)
  const loginsButton = useRef<HTMLButtonElement>(null)
  const [state, setState] = useState<BrowserReviewState | null>(null)
  const isActive = useTerminalStore(store => store.activeTerminalId === tabId)
  const focusSeq = useTerminalStore(store => store.focusRequest?.sessionId === tabId ? store.focusRequest.seq : 0)
  const seenFocusSeq = useRef(0)
  const [agentId, setAgentId] = useState('')
  const [newSessionKind, setNewSessionKind] = useState<'claude' | 'codex' | null>(null)
  // The agents by project (main groups a repository's worktrees), and the project the request goes to
  const [grouped, setGrouped] = useState<BrowserReviewProjects | null>(null)
  const [projectFolder, setProjectFolder] = useState('')
  // The same choice for the regrouping effect, which runs on agent changes, not on this choice
  const chosenProject = useRef('')
  const [drafts, setDrafts] = useState<ReadonlyMap<string, PageDraft>>(() => new Map())
  const previewUrls = useRef(new Map<string, { url: string; pageId: string }>())
  const draftBusy = useRef(new Set<string>())
  const [browserError, setBrowserError] = useState('')
  const [bookmarksOpen, setBookmarksOpen] = useState(false)
  const [expandedBookmarkFolders, setExpandedBookmarkFolders] = useState<ReadonlySet<string>>(() => new Set())
  const [importOpen, setImportOpen] = useState(false)
  const [loginsOpen, setLoginsOpen] = useState<boolean | { profileId?: string }>(false)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [resizingExtraTabs, setResizingExtraTabs] = useState(false)
  const [openTool, setOpenTool] = useState<BrowserTool | null>(null)
  const bookmarks = useBrowserBookmarkStore(store => store.bookmarks)
  const toggleBookmark = useBrowserBookmarkStore(store => store.toggleBookmark)
  const recordVisit = useBrowserBookmarkStore(store => store.recordVisit)
  const bookmarksId = useId()
  const toolsId = useId()
  const elementPickerId = `${toolsId}-element-picker`
  const agentFieldId = `${elementPickerId}-agent`
  const projectFieldId = `${elementPickerId}-project`
  const draftFieldId = `${elementPickerId}-draft`
  const url = state?.url ?? ''
  const alert = isVisible && isActive ? state?.alert : null
  const agentControl = state?.agentControl
  const pageId = state?.group?.activePageId ?? tabId
  const { draft, attachments, feedback, readingImages, sending } = drafts.get(pageId) ?? EMPTY_DRAFT
  const pageIds = state?.group?.pages.map(page => page.pageId) ?? [pageId]
  const livePageIds = useRef(new Set(pageIds))
  livePageIds.current = new Set(pageIds)
  const pageKeys = pageIds.join('|')
  const helpPage = state?.group?.pages.find(page => page.agentControl?.help)
  const helpControl = agentControl?.help ? agentControl : helpPage?.agentControl
  const helpPageId = agentControl?.help ? pageId : helpPage?.pageId ?? pageId
  const help = helpControl?.help
  const agentBusy = !help && !!agentControl?.busy
  const localFile = state?.localFile
  const localPreview = localFile !== undefined
  const selection = state?.selection
  const agents = state?.agents ?? []
  const project = grouped?.projects.find(item => item.folder === projectFolder)
  // Without the grouping (still loading, or it failed) every agent is offered as before
  const projectAgents = grouped ? agents.filter(agent => project?.agentIds.includes(agent.id)) : agents
  const recipient = projectAgents.find(agent => agent.id === agentId)
  const elementPickerOpen = toolsOpen && openTool === 'element-picker'
  const agentsKey = agents.map(agent => `${agent.id} ${agent.cwd}`).join('|')
  const canPick = Boolean(!localPreview && url && !state?.loading && !state?.error)
  const bookmarked = hasBookmark(bookmarks, url)

  useEffect(() => {
    let mounted = true
    let received = false
    const update = (next: BrowserReviewState) => {
      setState(next)
      setBrowserAgentTab(tabId, next)
    }
    const off = api.onBrowserReviewState((id, next) => {
      if (id !== tabId) return
      received = true
      update(next)
    })
    void api.browserReviewState(tabId).then(next => {
      if (mounted && !received && next) update(next)
    }).catch(() => { if (mounted) setBrowserError('브라우저 상태를 불러올 수 없습니다.') })
    return () => { mounted = false; off(); setBrowserAgentTab(tabId, null) }
  }, [api, tabId])

  // Pages shown here are what the address bar suggests later (the history used to hold imported visits only)
  useEffect(() => {
    if (localPreview || !url || state?.loading || state?.error) return
    recordVisit({ url, title: state?.title ?? '' })
  }, [localPreview, url, state?.loading, state?.error, state?.title, recordVisit])

  // Group again whenever an agent comes, goes or moves; status changes alone keep the grouping
  useEffect(() => {
    if (!elementPickerOpen) return
    let live = true
    void api.browserReviewProjects(tabId).then(next => {
      if (!live) return
      setGrouped(next)
      if (!next) return
      const folder = chooseProject(next, chosenProject.current)
      chosenProject.current = folder
      setProjectFolder(folder)
      setAgentId(agent => chooseRecipient(next.projects.find(item => item.folder === folder), agent))
    }).catch(() => { if (live) setGrouped(null) })
    return () => { live = false }
  }, [api, tabId, pageId, elementPickerOpen, agentsKey])
  useEffect(() => { if (!isVisible) setLoginsOpen(false) }, [isVisible])
  useLayoutEffect(() => {
    if (!isVisible || !isActive || focusSeq <= seenFocusSeq.current) return
    let frame: number
    const focus = () => {
      const selector = agentBusy ? '.browser-agent-direct-toggle' : '.browser-review-address input'
      browserRoot.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true })
      seenFocusSeq.current = focusSeq
    }
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(focus) })
    return () => cancelAnimationFrame(frame)
  }, [focusSeq, isVisible, isActive, agentBusy])

  const releaseAttachment = useCallback((id: string, ownerPage?: string) => {
    const preview = previewUrls.current.get(id)
    if (preview) URL.revokeObjectURL(preview.url)
    previewUrls.current.delete(id)
    api.browserReviewRemoveImage(tabId, id, preview?.pageId ?? ownerPage)
  }, [api, tabId])

  useEffect(() => {
    const urls = previewUrls.current
    return () => { for (const id of urls.keys()) releaseAttachment(id) }
  }, [releaseAttachment])

  useEffect(() => {
    const live = livePageIds.current
    for (const [id, preview] of previewUrls.current) if (!live.has(preview.pageId)) releaseAttachment(id)
    setDrafts(current => [...current.keys()].every(id => live.has(id)) ? current
      : new Map([...current].filter(([id]) => live.has(id))))
  }, [pageKeys, releaseAttachment])

  function updateDraft(change: (current: PageDraft) => Partial<PageDraft>) {
    setDrafts(current => {
      if (!livePageIds.current.has(pageId)) return current
      const saved = current.get(pageId) ?? EMPTY_DRAFT
      return new Map(current).set(pageId, { ...saved, ...change(saved) })
    })
  }
  const setDraft = (draft: string) => updateDraft(() => ({ draft }))
  const setFeedback = (feedback: PageDraft['feedback']) => updateDraft(() => ({ feedback }))

  useEffect(() => api.onBrowserReviewFocus((id, focusControls) => {
    if (id !== tabId || !isVisible) return
    if (focusControls) useTerminalStore.getState().focusTerminal(tabId)
    else onActivate()
  }), [api, isVisible, onActivate, tabId])

  useLayoutEffect(() => {
    const element = viewport.current
    if (!element || !isVisible || resizingExtraTabs) {
      api.browserReviewBounds(tabId, null)
      return
    }
    let frame = 0
    let lastBounds: string | undefined
    const report = () => {
      frame = 0
      // The page has a native view above this renderer. Hide it while the app draws a popup over it.
      const blocked = !element.isConnected || !element.checkVisibility({ visibilityProperty: true })
        || Array.from(document.querySelectorAll(appOverlays)).some(overlay => overlay.checkVisibility({ visibilityProperty: true }))
      const panels = Array.from(document.querySelectorAll(sidePanels)).filter(panel => panel.checkVisibility({ visibilityProperty: true }))
      // A panel still sliding in has no final edge yet: hide the page until it settles (transitionend)
      const sliding = panels.some(panel => panel.getAnimations().some(animation => animation.playState === 'running'))
      const { x, y, width, height } = element.getBoundingClientRect()
      const titleTip = document.querySelector('.browser-tab-title-tooltip.is-visible')?.getBoundingClientRect()
      const overlapsPage = (box: DOMRect) => box.left < x + width && box.right > x && box.top < y + height && box.bottom > y
      const toastOverPage = [...document.querySelectorAll('.toast[data-browser-overlay]')]
        .some(toast => toast.checkVisibility({ visibilityProperty: true }) && overlapsPage(toast.getBoundingClientRect()))
      const bounds = blocked || sliding || (titleTip && overlapsPage(titleTip)) || toastOverPage
        ? null : uncoveredBox({ x, y, width, height }, panels.map(panel => panel.getBoundingClientRect()))
      const key = bounds ? [bounds.x, bounds.y, bounds.width, bounds.height].join(',') : ''
      if (lastBounds === key) return
      lastBounds = key
      api.browserReviewBounds(tabId, bounds)
    }
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(report)
    }
    const resize = new ResizeObserver(schedule)
    resize.observe(element)
    const layout = new MutationObserver(schedule)
    layout.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'data-state', 'hidden'] })
    window.addEventListener('resize', schedule)
    document.addEventListener('transitionend', schedule, true)
    document.addEventListener('transitioncancel', schedule, true)
    schedule()
    return () => {
      resize.disconnect()
      layout.disconnect()
      window.removeEventListener('resize', schedule)
      document.removeEventListener('transitionend', schedule, true)
      document.removeEventListener('transitioncancel', schedule, true)
      window.cancelAnimationFrame(frame)
      api.browserReviewBounds(tabId, null)
    }
  }, [api, isVisible, pageId, resizingExtraTabs, tabId])

  async function act(action: BrowserReviewAction) {
    setBrowserError('')
    try {
      const result = await api.browserReviewAction(tabId, action)
      if (!result.success) setBrowserError(result.error)
    } catch {
      setBrowserError('브라우저 동작을 완료할 수 없습니다.')
    }
  }

  async function resumeAgent() {
    setBrowserError('')
    try {
      const result = await api.browserAgentResume({ tabId: pageId })
      if (!result.success) setBrowserError(result.error)
    } catch {
      setBrowserError('에이전트에게 브라우저 탭을 다시 맡기지 못했습니다.')
    }
  }

  async function setDirectInput(enabled: boolean) {
    if (!agentControl) return
    try {
      const result = await api.browserAgentDirectInput({ tabId, pageId, agentId: agentControl.agentId, enabled })
      if (!result.success) toast.error(result.error)
    } catch {
      toast.error('브라우저의 직접 조작 상태를 바꾸지 못했습니다.')
    }
  }

  function closeBookmarks() {
    setBookmarksOpen(false)
    bookmarksButton.current?.focus({ preventScroll: true })
  }

  function toggleTools() {
    if (toolsOpen) {
      if (elementPickerOpen) void act({ type: 'cancel' })
      setOpenTool(null)
    }
    setToolsOpen(!toolsOpen)
  }

  function toggleElementPicker() {
    if (elementPickerOpen) {
      setOpenTool(null)
      void act({ type: 'cancel' })
      return
    }
    setOpenTool('element-picker')
    if (canPick && !selection) {
      setFeedback(null)
      void act({ type: 'pick' })
    }
  }

  async function addImages(source: 'files' | 'clipboard') {
    if (draftBusy.current.has(pageId)) return
    const mountedViewport = viewport.current
    draftBusy.current.add(pageId)
    updateDraft(() => ({ readingImages: true, feedback: null }))
    try {
      const result = await api.browserReviewAddImages(tabId, source, pageId)
      if (viewport.current !== mountedViewport || !livePageIds.current.has(pageId)) {
        if (result.ok && result.kind === 'images') {
          for (const { id } of result.images) releaseAttachment(id, pageId)
        }
        return
      }
      if (!result.ok) {
        setFeedback({ text: result.error, error: true })
      } else if (result.kind === 'images') {
        const added = result.images.map(({ id, preview }) => {
          const url = URL.createObjectURL(new Blob([preview], { type: 'image/png' }))
          previewUrls.current.set(id, { url, pageId })
          return { id, url }
        })
        if (added.length) updateDraft(current => ({ attachments: [...current.attachments, ...added] }))
      } else {
        setFeedback({ text: '붙여넣을 이미지를 읽을 수 없습니다.', error: true })
      }
    } catch {
      setFeedback({ text: '첨부할 이미지를 읽을 수 없습니다.', error: true })
    } finally {
      draftBusy.current.delete(pageId)
      updateDraft(() => ({ readingImages: false }))
    }
  }

  function pasteImage(event: ClipboardEvent<HTMLTextAreaElement>) {
    const { clipboardData } = event
    if (clipboardData.getData('text/plain') || !Array.from(clipboardData.items).some(item => item.type.startsWith('image/'))) return
    event.preventDefault()
    void addImages('clipboard')
  }

  async function forceNotify(force: { agentId: string; messageId: string }) {
    if (draftBusy.current.has(pageId)) return
    draftBusy.current.add(pageId)
    updateDraft(() => ({ sending: true }))
    try {
      const result = await api.browserReviewAction(tabId, { type: 'force-notify', ...force })
      setFeedback(result.success ? { text: `${force.agentId}에게 수정 요청을 알렸습니다.` } : { text: result.error, error: true })
    } catch {
      setFeedback({ text: '알리지 못했습니다. 에이전트의 터미널에서 입력칸을 확인해 주세요.', error: true })
    } finally {
      draftBusy.current.delete(pageId)
      updateDraft(() => ({ sending: false }))
    }
  }

  async function send(event: FormEvent) {
    event.preventDefault()
    const text = draft.trim()
    if (!selection || (!text && !attachments.length) || draftBusy.current.has(pageId)) return
    if (!newSessionKind && !recipient) {
      setFeedback({ text: '받을 에이전트를 선택해 주세요.', error: true })
      recipientField.current?.focus()
      return
    }
    draftBusy.current.add(pageId)
    updateDraft(() => ({ sending: true, feedback: null }))
    try {
      const body = { selectionId: selection.id, text, imageIds: attachments.map(image => image.id) }
      const result = await api.browserReviewAction(tabId, newSessionKind
        ? { ...body, type: 'send-new', kind: newSessionKind, projectFolder: project?.folder }
        : { ...body, type: 'send', agentId })
      if (result.success) {
        for (const { id } of attachments) releaseAttachment(id)
        const waiting = !newSessionKind && result.draftBlocked && result.messageId
        updateDraft(() => ({ attachments: [], draft: '', feedback: newSessionKind
          ? { text: '새 세션에 수정 요청을 등록했습니다.' }
          : waiting
            ? {
                text: `${agentId}의 받은편지함에 넣었지만, 에이전트 입력칸에 쓰던 글이 있어 아직 알리지 못했습니다. 입력칸을 비우면 알립니다.`,
                ...(result.canForce ? { force: { agentId, messageId: result.messageId! } } : {})
              }
            : { text: `${agentId}에게 수정 요청을 보냈습니다.` } }))
      } else if (!result.cancelled) {
        setFeedback({ text: result.error, error: true })
      }
    } catch {
      setFeedback({ text: '수정 요청을 보내지 못했습니다.', error: true })
    } finally {
      draftBusy.current.delete(pageId)
      updateDraft(() => ({ sending: false }))
    }
  }

  return (
    <section ref={browserRoot} className="browser-review" data-browser-tab-id={tabId} aria-label="브라우저">
      {alert && <BrowserPageAlert key={alert.id} alert={alert}
        onDismiss={() => void act({ type: 'dismiss-alert', alertId: alert.id })} />}
      <header className="browser-review-toolbar">
        <div className="browser-review-navigation">
          <button type="button" title="뒤로" aria-label="뒤로" disabled={!state?.canGoBack} onClick={() => void act({ type: 'back' })}>
            <RiArrowLeftLine />
          </button>
          <button type="button" title="앞으로" aria-label="앞으로" disabled={!state?.canGoForward} onClick={() => void act({ type: 'forward' })}>
            <RiArrowRightLine />
          </button>
          <button type="button" title="새로고침" aria-label="새로고침" disabled={!url || state?.loading} onClick={() => void act({ type: 'reload' })}>
            <RiRefreshLine className={state?.loading ? 'browser-review-spinning' : ''} />
          </button>
        </div>
        <BrowserAddressBar key={pageId} url={url} localFile={localFile} disabledBookmark={!bookmarked && (!canPick || url.length > MAX_ADDRESS_LENGTH)}
          bookmarked={bookmarked} onToggleBookmark={() => state && toggleBookmark(state)}
          onNavigate={address => void act({ type: 'navigate', address })} />
        {!localPreview && <>
          <button ref={bookmarksButton} type="button" className="browser-review-bookmarks-toggle" title="즐겨찾기 및 방문 기록"
            aria-label="즐겨찾기 및 방문 기록" aria-expanded={bookmarksOpen} aria-controls={bookmarksId}
            onClick={() => setBookmarksOpen(open => !open)}>
            <RiBookmark3Line aria-hidden="true" />
          </button>
          <button ref={loginsButton} type="button" className="browser-review-logins" title="로그인 정보" aria-label="로그인 정보"
            aria-haspopup="dialog" aria-expanded={!!loginsOpen} onClick={() => setLoginsOpen(true)}>
            <RiKey2Line aria-hidden="true" />
          </button>
        </>}
        {/* The page's own developer tools, in a window of their own (F12 / Ctrl+Shift+I in the page too) */}
        <button type="button" className="browser-review-devtools" disabled={!url}
          title={state?.devToolsOpen ? '개발자 도구 닫기 (F12)' : '개발자 도구 열기 (F12)'} aria-label="개발자 도구"
          aria-pressed={!!state?.devToolsOpen} onClick={() => void act({ type: 'devtools' })}>
          <RiCodeSSlashLine aria-hidden="true" />
        </button>
        {!localPreview && <button type="button" className="browser-review-tools-toggle" title="브라우저 부가기능" aria-label="브라우저 부가기능"
          aria-expanded={toolsOpen} aria-controls={toolsId} onClick={toggleTools}>
          <RiToolsLine aria-hidden="true" />
        </button>}
      </header>
      {isVisible && loginsOpen && <BrowserLoginsDialog tabId={tabId} origin={state?.loginOrigin ?? null}
        trigger={loginsButton.current} importOptions={typeof loginsOpen === 'object' ? loginsOpen : undefined}
        onClose={() => setLoginsOpen(false)} />}
      {isVisible && importOpen && <BrowserDataImportDialog tabId={tabId} trigger={importButton.current} onClose={() => setImportOpen(false)}
        onShowPasswords={profileId => { setImportOpen(false); setLoginsOpen({ profileId }) }} />}
      {bookmarksOpen && (
        <BrowserSavedPages id={bookmarksId} importTrigger={importButton} expandedFolders={expandedBookmarkFolders}
          onExpandedFoldersChange={setExpandedBookmarkFolders} onImport={() => setImportOpen(true)} onClose={closeBookmarks}
          onNavigate={address => { closeBookmarks(); void act({ type: 'navigate', address }) }} />
      )}
      {browserError && <p className="browser-review-error" role="alert">{browserError}</p>}
      <div className={`browser-review-workspace${toolsOpen ? ' has-tools' : ''}`}>
        <div className="browser-review-pages">
          <div className="browser-review-page browser-work-effect" data-agent-work={agentBusy && isVisible ? 'working' : undefined}
            data-agent-control={help ? 'help' : agentControl ? agentControl.paused ? 'paused' : 'assigned' : undefined}>
            {help && helpControl ? <BrowserAgentHelpBar key={help.id} help={help}
              agentName={helpControl.role || helpControl.agentId} pageId={helpPageId} otherPage={helpPageId !== pageId}
              onShowBrowser={helpPageId === pageId ? undefined : () => void focusBrowserPage(tabId, helpPageId, false)} />
              : agentControl && <BrowserAgentStrip key={pageId} pageId={pageId} control={agentControl}
                onResume={resumeAgent} onDirectInput={setDirectInput} />}
            <div className="browser-review-viewport" ref={viewport}>
              {(!url || state?.error) && <div className="browser-review-placeholder">
                <RiGlobalLine aria-hidden="true" />
                <p role={state?.error ? 'alert' : undefined}>{state?.error || '주소를 입력해 웹페이지를 열어 주세요.'}</p>
              </div>}
            </div>
          </div>
          {state?.group && <BrowserExtraTabs key={state.group.id} tabId={tabId} group={state.group} visible={isVisible}
            resizing={resizingExtraTabs} onResizingChange={setResizingExtraTabs} />}
        </div>
        {toolsOpen && (
          <aside className="browser-review-tools" id={toolsId} aria-label="브라우저 부가기능">
            <div className="browser-review-tool">
              <button type="button" className="browser-review-tool-toggle" aria-expanded={elementPickerOpen}
                aria-controls={elementPickerId} onClick={toggleElementPicker}>
                <RiCursorLine aria-hidden="true" />
                <span>요소 선택</span>
                <RiArrowDownSLine className="browser-review-tool-chevron" aria-hidden="true" />
              </button>
              {elementPickerOpen && (
                <form className="browser-review-compose" id={elementPickerId} onSubmit={send}>
                  <div className="browser-review-compose-head">
                    <h1>요소 수정 요청</h1>
                    <button type="button" className="browser-review-pick" aria-pressed={Boolean(state?.picking)}
                      aria-label={state?.picking ? '선택 취소' : '페이지에서 요소 선택'}
                      title={state?.picking ? '선택 취소' : '페이지에서 요소 선택'}
                      disabled={!canPick}
                      onClick={() => { setFeedback(null); void act({ type: state?.picking ? 'cancel' : 'pick' }) }}>
                      <RiCursorLine aria-hidden="true" />
                    </button>
                  </div>
                  {selection ? (
                    <div className="browser-review-selection" aria-label="선택된 요소">
                      <span className="browser-review-selection-tag">{selection.tag}</span>
                      <code title={selection.selector}>{selection.selector}</code>
                      {(selection.text || selection.label) && <span className="browser-review-selection-label">{selection.text || selection.label}</span>}
                      {selection.classes.length > 0 && <span className="browser-review-selection-label" title={selection.classes.join(' ')}>{selection.classes.join(' ')}</span>}
                      {(selection.component || selection.componentFile) && (
                        <span className="browser-review-component" title={selection.componentFile}>{selection.component ?? selection.componentFile}</span>
                      )}
                    </div>
                  ) : (
                    <div className="browser-review-selection browser-review-selection-empty">
                      {state?.picking ? '페이지에서 수정할 요소를 클릭하세요. Esc로 취소할 수 있습니다.'
                        : canPick ? '요소 선택 버튼을 눌러 수정할 곳을 고르세요.' : '페이지를 열면 요소를 선택할 수 있습니다.'}
                    </div>
                  )}
                  {grouped && grouped.projects.length > 0 && <>
                    <label htmlFor={projectFieldId}>프로젝트</label>
                    <select id={projectFieldId} className="browser-review-project" value={project?.folder ?? ''} disabled={sending}
                      title={project?.folder}
                      onChange={event => {
                        const folder = event.target.value
                        chosenProject.current = folder
                        setProjectFolder(folder)
                        setAgentId(chooseRecipient(grouped.projects.find(item => item.folder === folder), agentId))
                        setFeedback(null)
                      }}>
                      <option value="" disabled>프로젝트 선택</option>
                      {grouped.projects.map(item => <option key={item.folder} value={item.folder}>{item.name}</option>)}
                    </select>
                  </>}
                  <label htmlFor={agentFieldId}>받는 에이전트</label>
                  <select id={agentFieldId} ref={recipientField} className="browser-review-agent" disabled={sending}
                    value={newSessionKind ? `new:${newSessionKind}` : recipient?.id ?? ''}
                    onChange={event => {
                      const value = event.target.value
                      if (value === 'new:claude' || value === 'new:codex') {
                        setNewSessionKind(value === 'new:claude' ? 'claude' : 'codex')
                      } else {
                        setNewSessionKind(null)
                        setAgentId(value)
                      }
                      setFeedback(null)
                    }}>
                    <option value="">에이전트 선택</option>
                    {projectAgents.map(agent => (
                      <option key={agent.id} value={agent.id}>
                        {agent.id} · {statusLabels[agent.status]}{project && sameFolder(agent.cwd, project.folder) ? '' : ` · ${agent.cwd}`}
                      </option>
                    ))}
                    <optgroup label="새 세션에 요청">
                      <option value="new:claude">Claude Code 새 세션</option>
                      <option value="new:codex">Codex 새 세션</option>
                    </optgroup>
                  </select>
                  <label htmlFor={draftFieldId}>수정 요청</label>
                  <textarea id={draftFieldId} value={draft} maxLength={4000} disabled={sending}
                    placeholder="예: 이 버튼의 문구를 ‘저장’으로 바꿔줘."
                    onPaste={pasteImage}
                    onChange={event => { setDraft(event.target.value); setFeedback(null) }} />
                  {attachments.length > 0 && (
                    <ul className="browser-review-attachments" aria-label="첨부 이미지">
                      {attachments.map(({ id, url }, index) => (
                        <li key={id}>
                          <img src={url} alt={`첨부 이미지 ${index + 1}`} />
                          <button type="button" aria-label={`이미지 ${index + 1} 첨부 제거`} title="이미지 첨부 제거"
                            disabled={sending || readingImages} onClick={() => {
                              releaseAttachment(id)
                              updateDraft(current => ({ attachments: current.attachments.filter(image => image.id !== id), feedback: null }))
                            }}><RiCloseLine aria-hidden="true" /></button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <button type="button" className="browser-review-add-image" disabled={sending || readingImages}
                    title="이미지 파일을 선택하거나 수정 요청란에 스크린샷을 붙여넣으세요." onClick={() => void addImages('files')}>
                    <RiImageAddLine aria-hidden="true" />{readingImages ? '이미지 읽는 중…' : '이미지 첨부'}
                  </button>
                  <button type="submit" className="browser-review-send"
                    disabled={!selection || (!draft.trim() && !attachments.length) || sending || readingImages}>
                    <RiSendPlane2Line /> {sending ? '보내는 중…' : newSessionKind ? '작업 폴더 선택 및 보내기' : '에이전트에게 보내기'}
                  </button>
                  {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'browser-review-compose-error' : 'browser-review-feedback'}>
                    {feedback.text}
                  </p>}
                  {feedback?.force && (
                    <button type="button" className="browser-review-add-image" disabled={sending}
                      title="Claude 입력칸에 쓰던 글을 지우고, 이 수정 요청을 지금 읽으라는 알림을 넣습니다"
                      onClick={() => void forceNotify(feedback.force!)}>
                      강제로 알리기 (쓰던 글 지움)
                    </button>
                  )}
                  <BrowserReviewHistory />
                </form>
              )}
            </div>
          </aside>
        )}
      </div>
    </section>
  )
}
