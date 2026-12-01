// 프로젝트 검색 (docs/plan/2026-11-26-project-search.md): Shift twice finds a file by name, Ctrl+Shift+F finds
// text in the files of the focused local terminal or file editor's project. Enter opens the file in the
// file window, a content result at its line. The text stays for the
// next opening, and the searches whose result was opened are listed in the empty box and complete what is typed.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { RiCloseLine, RiComputerLine, RiFileCopyLine, RiFileLine, RiFileSearchLine, RiFolder3Line, RiHistoryLine, RiSearchLine } from 'react-icons/ri'
import { useProjectSearchStore, type ProjectSearchMode } from '../../stores/projectSearchStore'
import { useShortcutsStore } from '../../stores/shortcutsStore'
import { useWorkspaceDirectory } from '../../hooks/useWorkspaceDirectory'
import { matchesBinding } from '../../lib/shortcutMatch'
import { contentRows, createDoubleShift, highlightParts, highlightRanges, splitPath } from '../../lib/projectSearch'
import { completeSearch } from '../../lib/projectSearchHistory'
import { findQueryFromSelection } from '../../lib/terminalText'
import { openWorkspaceFile } from '../Workspace/WorkspaceDetails'
import type { WorkspaceContentSearchResult, WorkspaceDirectorySearchResult, WorkspaceSearchRange, WorkspaceSearchScope } from '../../types'
import { useDiskSearch } from './useDiskSearch'
import { DiskSearchNotice } from './DiskSearchNotice'
import './ProjectSearch.css'

const FILE_DELAY_MS = 120
const CONTENT_DELAY_MS = 300
const CONTENT_MIN = 2
const REGEX_EXAMPLES = { file: '\\.tsx$', content: 'TODO|FIXME' }

function invalidPattern(query: string): boolean {
  try { new RegExp(query, 'u'); return false } catch { return true }
}

const marked = (parts: ReturnType<typeof highlightParts>) => parts.map((part, at) => part.hit ? <mark key={at}>{part.text}</mark> : part.text)

/** The text selected on the page (a chat, a file list), one line, as the query to start from */
const selectedText = () => findQueryFromSelection(window.getSelection()?.toString() ?? '', 200)

/**
 * Listens for the two keys everywhere in the window, also in a terminal or a text box: on the window, before
 * the element (capture), so xterm does not send them to the shell. Mounted while the app is unlocked.
 */
export function ProjectSearchKeys({ editorSelection }: { editorSelection?: () => string } = {}) {
  useEffect(() => {
    const doubleShift = createDoubleShift()
    const query = () => findQueryFromSelection(editorSelection?.() ?? '', 200) || selectedText()
    const onKey = (event: KeyboardEvent) => {
      if (doubleShift(event)) {
        useProjectSearchStore.getState().show('file', query())
        return
      }
      if (event.type !== 'keydown' || event.repeat) return
      if (!matchesBinding(event, useShortcutsStore.getState().getEffectiveKeys('project-content-search'))) return
      event.preventDefault()
      event.stopPropagation()
      useProjectSearchStore.getState().show('content', query())
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
    }
  }, [editorSelection])
  return null
}

type FileHit = { path: string; ranges?: WorkspaceSearchRange[] }
/** The tabs: the project's files, their text, and every file name on this PC (src/diskIndex) */
type PanelMode = ProjectSearchMode | 'disk'
const MODES: PanelMode[] = ['file', 'content', 'disk']
const NO_HISTORY: string[] = []

export function ProjectSearch({ docId }: { docId?: string } = {}) {
  const open = useProjectSearchStore(state => state.open)
  const close = useProjectSearchStore(state => state.close)
  const keep = useProjectSearchStore(state => state.keep)
  const record = useProjectSearchStore(state => state.record)
  const forget = useProjectSearchStore(state => state.forget)
  const { folder, isLoading } = useWorkspaceDirectory(Boolean(open) && !docId)
  const [project, setProject] = useState<{ docId?: string; root: string } | { docId: string; error: string } | null>(null)
  const root = project?.docId === docId && project && 'root' in project ? project.root : null
  const scope = useMemo<WorkspaceSearchScope | null>(() => root && (docId ? { docId } : root), [root, docId])
  const [mode, setMode] = useState<PanelMode>('file')
  const [query, setQuery] = useState('')
  const [regex, setRegex] = useState(false)
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [includeAll, setIncludeAll] = useState(false)
  const [diskFolders, setDiskFolders] = useState(false)
  const [files, setFiles] = useState<FileHit[]>([])
  const [content, setContent] = useState<WorkspaceContentSearchResult | null>(null)
  const [truncated, setTruncated] = useState(false)
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const request = useRef(0)
  // The completed part of the text, selected so typing on replaces it (as the browser tab's address bar)
  const pendingSelection = useRef<[number, number] | null>(null)
  // Each completion renders again: the next letter of the same completion leaves the text as it was
  const [completions, setCompletions] = useState(0)
  const history = useProjectSearchStore(state => mode === 'disk' ? NO_HISTORY : (regex ? state.regexHistory : state.history)[mode])
  const disk = useDiskSearch(Boolean(open) && mode === 'disk', query, diskFolders)
  const patternError = regex && mode !== 'disk' && !!query.trim() && invalidPattern(query)
  // Where the keys were (a terminal, a chat): focused again when the search closes
  const returnFocus = useRef<HTMLElement | null>(null)

  // Each opening: its mode and starting text, the text selected for a new search
  useEffect(() => {
    if (!open) {
      const back = returnFocus.current
      returnFocus.current = null
      if (back?.isConnected) back.focus()
      return
    }
    if (!returnFocus.current && document.activeElement instanceof HTMLElement && !document.activeElement.closest('.project-search')) {
      returnFocus.current = document.activeElement
    }
    setMode(open.mode)
    setQuery(open.query)
    setRegex(open.regex)
    setSelected(0)
    window.setTimeout(() => { inputRef.current?.focus(); inputRef.current?.select() }, 0)
  }, [open])

  useEffect(() => { if (open) keep(query, regex) }, [open, query, regex, keep])

  useLayoutEffect(() => {
    const range = pendingSelection.current
    pendingSelection.current = null
    if (range && inputRef.current === document.activeElement) inputRef.current?.setSelectionRange(range[0], range[1])
  }, [query, completions])

  // The history is stored by every window that can open the dialog.
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === useProjectSearchStore.persist.getOptions().name) void useProjectSearchStore.persist.rehydrate()
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  useEffect(() => {
    if (!open) { setProject(null); return }
    let current = true
    if (docId) {
      setProject(null)
      const read = async () => {
        try {
          const result = await window.electronAPI.remoteFileProjectRoot?.(docId)
          if (!current) return
          if (result?.success) setProject({ docId, root: result.root })
          else setProject({ docId, error: result?.error ?? '프로젝트 폴더를 확인하지 못했습니다.' })
        } catch {
          if (current) setProject({ docId, error: '프로젝트 폴더를 확인하지 못했습니다.' })
        }
      }
      void read()
    } else {
      setProject(folder ? { root: folder } : null)
      if (folder) void window.electronAPI.localProjectInspect?.(folder).then(result => {
        if (current && result.success && result.repo) setProject({ root: result.repo.root })
      }).catch(() => undefined)
    }
    return () => { current = false }
  }, [open, folder, docId])

  // The name search keeps its list current from the first search on: start it as soon as the project is known
  useEffect(() => {
    if (open && scope) void window.electronAPI.workspaceDirectoryPrepare?.(scope, false, includeAll).catch(() => undefined)
  }, [open, scope, includeAll])

  useEffect(() => {
    if (!open || !scope || mode === 'disk') return
    const text = query
    const ready = text.trim().length >= (mode === 'content' && !regex ? CONTENT_MIN : 1)
    const id = ++request.current
    setFiles([])
    setContent(null)
    setTruncated(false)
    setError(null)
    if (!ready || patternError) {
      setSearching(false)
      return
    }
    setSearching(true)
    const timer = window.setTimeout(async () => {
      try {
        if (mode === 'file') {
          const result = await window.electronAPI.workspaceDirectorySearch?.(scope, regex ? text : text.trim(), includeAll, regex)
          if (id !== request.current) return
          if (!result?.success) { setError(result?.error ?? '파일을 찾지 못했습니다.'); setFiles([]); return }
          const found = (result as WorkspaceDirectorySearchResult).entries.filter(entry => entry.kind === 'file')
          setFiles(found)
          setTruncated(result.truncated)
        } else {
          const result = await window.electronAPI.workspaceContentSearch?.(scope, text, caseSensitive, regex)
          if (id !== request.current) return
          if (!result?.success) { setError(result?.error ?? '내용을 검색하지 못했습니다.'); setContent(null); return }
          setContent(result)
          setTruncated(result.truncated)
        }
        setError(null)
        setSelected(0)
      } catch {
        if (id === request.current) setError('검색하지 못했습니다.')
      } finally {
        if (id === request.current) setSearching(false)
      }
    }, mode === 'file' ? FILE_DELAY_MS : CONTENT_DELAY_MS)
    return () => { window.clearTimeout(timer); request.current++ }
  }, [open, scope, mode, query, regex, patternError, caseSensitive, includeAll])

  const rows = useMemo(() => (content ? contentRows(content.files) : []), [content])
  const lineRows = useMemo(() => rows.filter(row => row.kind === 'line'), [rows])
  // The empty box lists the searches of this mode whose result was opened
  const available = mode === 'disk' || (docId ? Boolean(scope) : Boolean(folder))
  const recent = query.trim() || !available ? [] : history
  const count = recent.length ? recent.length : mode === 'disk' ? disk.hits.length : mode === 'file' ? files.length : lineRows.length

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [selected, mode])

  if (!open) return null

  const complete = (value: string) => {
    if (regex) return
    const full = completeSearch(value, history)
    if (!full) return
    pendingSelection.current = [value.length, full.length]
    setCompletions(current => current + 1)
    setQuery(full)
  }

  const change = (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value
    const native = event.nativeEvent as InputEvent
    setQuery(value)
    setSelected(0)
    // Only typing on at the end: deleting must not bring the completion back, and an IME completes once its
    // composition ends
    if (event.target.selectionStart === value.length && native.inputType?.startsWith('insert') && !native.isComposing) complete(value)
  }

  const chooseRecent = (index: number) => {
    const text = recent[index]
    if (text === undefined) return
    setQuery(text)
    setSelected(0)
    inputRef.current?.focus()
  }

  const pick = (index: number) => {
    if (mode === 'disk') { const hit = disk.hits[index]; if (hit) disk.reveal(hit.path); return }
    if (!scope) return
    if (recent.length) { chooseRecent(index); return }
    if (searching || patternError || error) return
    const text = mode === 'file' && !regex ? query.trim() : query
    if (mode === 'file') {
      const hit = files[index]
      if (!hit) return
      record(mode, text, regex)
      close()
      void openWorkspaceFile(scope, hit.path, splitPath(hit.path).name)
    } else {
      const row = lineRows[index]
      if (!row || row.kind !== 'line') return
      record(mode, text, regex)
      close()
      void openWorkspaceFile(scope, row.path, `${splitPath(row.path).name}:${row.line}`, { line: row.line })
    }
  }

  const copyPath = (path?: string) => { if (path) void navigator.clipboard.writeText(path).catch(() => undefined) }

  const toggleRegex = () => {
    if (mode === 'disk') return
    setRegex(value => !value)
    setSelected(0)
    inputRef.current?.focus()
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.code === 'KeyR') {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) toggleRegex()
      return
    }
    if (event.target !== inputRef.current && (event.key === 'Enter' || event.key === ' ')) return
    if (event.key === 'Escape') { event.preventDefault(); close(); return }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (count) setSelected(index => (index + (event.key === 'ArrowDown' ? 1 : -1) + count) % count)
      return
    }
    if (event.key === 'Enter' && event.shiftKey && mode === 'disk') { event.preventDefault(); copyPath(disk.hits[selected]?.path); return }
    if (event.key === 'Enter') { event.preventDefault(); pick(selected); return }
    if (event.key === 'Tab' && !event.shiftKey && event.target === inputRef.current) {
      event.preventDefault()
      setMode(current => MODES[(MODES.indexOf(current) + 1) % MODES.length])
      setSelected(0)
    }
  }

  const projectName = root ? splitPath(root.replace(/\\/g, '/').replace(/\/$/, '')).name : null
  const validation = patternError ? '올바른 정규식이 아닙니다. 괄호나 특수 문자를 확인해 주세요.' : null
  const hint = !available
    ? (docId ? (project && 'error' in project ? project.error : '프로젝트를 확인하는 중…')
      : isLoading ? '프로젝트를 확인하는 중…' : '로컬 작업 탭에서 쓸 수 있습니다. 로컬 터미널 탭을 앞에 두고 다시 열어 주세요.')
    : mode === 'disk' ? (disk.error ?? (disk.searching && count === 0 ? '찾는 중…'
      : query.trim() && !disk.searching && count === 0 && (disk.status?.state === 'ready' || disk.status?.state === 'indexing') ? '찾은 것이 없습니다.' : null))
    : validation ?? error ?? (mode === 'content' && !regex && query.trim().length > 0 && query.trim().length < CONTENT_MIN ? `${CONTENT_MIN}자 이상 입력해 주세요.`
      : searching && count === 0 ? '찾는 중…'
      : query.trim() && !searching && count === 0 ? '찾은 것이 없습니다.' : null)

  return (
    <>
      <div className="project-search-overlay" onMouseDown={close} />
      <div className="project-search" role="dialog" aria-label="프로젝트 검색" onKeyDown={onKeyDown}>
        <div className="project-search-head">
          <div className="project-search-modes" role="tablist">
            {MODES.map(value => (
              <button key={value} type="button" role="tab" aria-selected={mode === value} className="project-search-mode"
                onClick={() => { setMode(value); setSelected(0); inputRef.current?.focus() }}>
                {value === 'file' ? <RiFileLine size={13} aria-hidden="true" /> : value === 'content' ? <RiFileSearchLine size={13} aria-hidden="true" /> : <RiComputerLine size={13} aria-hidden="true" />}
                {value === 'file' ? '파일' : value === 'content' ? '내용' : '이 PC'}
                {value !== 'disk' && <kbd>{value === 'file' ? 'Shift Shift' : useShortcutsStore.getState().formatKeys(useShortcutsStore.getState().getEffectiveKeys('project-content-search'))}</kbd>}
              </button>
            ))}
          </div>
          {projectName && mode !== 'disk' && <span className="project-search-project" title={root ?? undefined}><RiFolder3Line size={12} aria-hidden="true" />{projectName}</span>}
        </div>
        <div className="project-search-input">
          <RiSearchLine size={17} aria-hidden="true" />
          <input ref={inputRef} value={query} onChange={change} spellCheck={false} autoComplete="off" maxLength={200}
            onCompositionEnd={event => {
              const target = event.currentTarget
              if (target.selectionStart === target.value.length) complete(target.value)
            }}
            placeholder={mode === 'disk' ? '이 PC 의 파일 이름 (띄어 쓰면 모두 포함, \\ 가 든 낱말은 경로에서)' : regex ? (mode === 'file' ? '파일 경로 정규식' : '파일 내용 정규식') : (mode === 'file' ? '파일 이름이나 경로 일부' : '파일 내용에서 찾을 글')}
            aria-label={mode === 'file' ? '찾을 파일 이름' : '찾을 내용'} aria-invalid={patternError || undefined}
            aria-describedby={patternError ? 'project-search-pattern-error' : undefined}
            role="combobox" aria-expanded={count > 0} aria-controls="project-search-list" />
          {searching && <span className="project-search-spin" aria-hidden="true" />}
          {mode !== 'disk' && <button type="button" className="project-search-regex" title="정규식 (Alt+R)" aria-label="정규식" aria-keyshortcuts="Alt+R"
            aria-pressed={regex} onMouseDown={event => event.preventDefault()} onClick={toggleRegex}>.*</button>}
          <label className="project-search-option">
            {mode === 'disk'
              ? <><input type="checkbox" checked={diskFolders} onChange={event => setDiskFolders(event.target.checked)} />폴더 포함</>
              : mode === 'file'
              ? <><input type="checkbox" checked={includeAll} onChange={event => setIncludeAll(event.target.checked)} />모두 포함</>
              : <><input type="checkbox" checked={caseSensitive} onChange={event => setCaseSensitive(event.target.checked)} />대소문자 구분</>}
          </label>
        </div>
        {mode === 'disk' && <DiskSearchNotice disk={disk} />}
        {regex && mode !== 'disk' && !query.trim() && available && <div className="project-search-example">
          <span>예시</span>
          <button type="button" onClick={() => { setQuery(REGEX_EXAMPLES[mode]); setSelected(0); inputRef.current?.focus() }}>
            <code>{REGEX_EXAMPLES[mode]}</code>
          </button>
          <span>{mode === 'file' ? '.tsx로 끝나는 파일' : 'TODO 또는 FIXME가 있는 줄'}</span>
        </div>}
        <div className="project-search-list" id="project-search-list" role="listbox" ref={listRef}>
          {hint && <div className="project-search-empty" id={patternError ? 'project-search-pattern-error' : undefined}
            role={patternError || error ? 'alert' : undefined}>{hint}</div>}
          {!hint && recent.length > 0 && <div className="project-search-recent-head">최근 검색</div>}
          {!hint && recent.map((text, index) => (
            <div key={text} role="option" aria-selected={index === selected} className="project-search-row is-recent"
              onMouseMove={() => setSelected(index)} onClick={() => chooseRecent(index)}>
              <RiHistoryLine size={14} aria-hidden="true" />
              <span className="project-search-name">{text}</span>
              <button type="button" className="project-search-forget" title="기록에서 지우기" aria-label={`${text} 기록에서 지우기`}
                onMouseDown={event => event.preventDefault()}
                onClick={event => { event.stopPropagation(); if (mode !== 'disk') forget(mode, text, regex); setSelected(0) }}>
                <RiCloseLine size={13} aria-hidden="true" />
              </button>
            </div>
          ))}
          {!hint && !recent.length && mode === 'file' && files.map((hit, index) => {
            const { name, folder: parent } = splitPath(hit.path)
            return (
              <div key={hit.path} role="option" aria-selected={index === selected} className="project-search-row is-file"
                onMouseMove={() => setSelected(index)} onClick={() => pick(index)}>
                <RiFileLine size={14} aria-hidden="true" />
                <span className="project-search-name">{marked(regex ? highlightRanges(name, hit.ranges ?? [], hit.path.length - name.length)
                  : highlightParts(name, query.trim(), false))}</span>
                <span className="project-search-folder">{regex ? marked(highlightRanges(parent, hit.ranges ?? [])) : parent}</span>
              </div>
            )
          })}
          {!hint && !recent.length && mode === 'disk' && disk.hits.map((hit, index) => {
            const { name, folder: parent } = splitPath(hit.path)
            return (
              <div key={hit.path} role="option" aria-selected={index === selected} className="project-search-row is-file"
                title={hit.path} onMouseMove={() => setSelected(index)} onClick={() => pick(index)}>
                {hit.folder ? <RiFolder3Line size={14} aria-hidden="true" /> : <RiFileLine size={14} aria-hidden="true" />}
                <span className="project-search-name">{marked(highlightParts(name, query.trim().split(/\s+/)[0] ?? '', false))}</span>
                <span className="project-search-folder">{parent}</span>
                <button type="button" className="project-search-forget" title="경로 복사 (Shift+Enter)" aria-label={`${hit.path} 경로 복사`}
                  onMouseDown={event => event.preventDefault()} onClick={event => { event.stopPropagation(); copyPath(hit.path) }}>
                  <RiFileCopyLine size={13} aria-hidden="true" />
                </button>
              </div>
            )
          })}
          {!hint && !recent.length && mode === 'content' && rows.map(row => {
            if (row.kind === 'file') {
              const { name, folder: parent } = splitPath(row.path)
              return (
                <div key={`f:${row.path}`} className="project-search-file-head">
                  <RiFileLine size={13} aria-hidden="true" />
                  <span className="project-search-name">{name}</span>
                  <span className="project-search-folder">{parent}</span>
                  <span className="project-search-count">{row.count}</span>
                </div>
              )
            }
            return (
              <div key={`l:${row.path}:${row.line}`} role="option" aria-selected={row.index === selected} className="project-search-row is-line"
                onMouseMove={() => setSelected(row.index)} onClick={() => pick(row.index)}>
                <span className="project-search-line">{row.line}</span>
                <code className="project-search-text">{marked(regex ? highlightRanges(row.text, row.ranges ?? [])
                  : highlightParts(row.text.trim(), query, caseSensitive))}</code>
              </div>
            )
          })}
        </div>
        <div className="project-search-foot">
          <span><kbd>↑↓</kbd> 고르기</span>
          <span><kbd>Enter</kbd> {recent.length ? '다시 검색' : mode === 'disk' ? '탐색기에서 위치 열기' : '열기'}</span>
          {mode === 'disk' && <span><kbd>Shift+Enter</kbd> 경로 복사</span>}
          <span><kbd>Tab</kbd> 파일·내용·이 PC</span>
          <span><kbd>Esc</kbd> 닫기</span>
          {count > 0 && !recent.length && mode !== 'disk' && <span className="project-search-total">{mode === 'content' && content ? `${content.files.length}개 파일 · ` : ''}{count}개{truncated ? ' (더 있음)' : ''}</span>}
          {mode === 'disk' && count > 0 && <span className="project-search-total">{disk.truncated ? `${disk.total.toLocaleString('ko-KR')}개 중 ${count}개` : `${count}개`}</span>}
          {mode === 'disk' && disk.status?.state === 'ready' && <button type="button" className="project-search-disk-off" disabled={disk.busy}
            onMouseDown={event => event.preventDefault()} onClick={disk.disable}>빠른 전체 검색 끄기</button>}
        </div>
      </div>
    </>
  )
}
