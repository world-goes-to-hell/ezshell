// Text, formatted preview, and a shared resizable side-by-side view of the same document.
// The editor stays mounted in every mode (it holds the text, the undo history and the unsaved state).
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { EditorView } from '@codemirror/view'
import type { Extension } from '@codemirror/state'
import { RiCodeLine, RiLayoutColumnLine, RiMarkdownLine, RiTableLine } from 'react-icons/ri'
import type { CodeEditorHandle } from './CodeEditor'
import { DEFAULT_SPLIT, loadSplit, saveSplit, splitAt } from '../../lib/markdownSplit'

export type FilePreviewFormat = 'markdown' | 'csv'
type FileViewMode = 'code' | 'preview' | 'split'

// Typing side by side redraws the document this long after the last key
const FOLLOW_MS = 150

export function useFilePreview(editorRef: RefObject<CodeEditorHandle | null>, enabled: boolean) {
  const [mode, setModeState] = useState<FileViewMode>('code')
  const [text, setText] = useState('')
  const [split, setSplit] = useState(loadSplit)
  const bodyRef = useRef<HTMLDivElement>(null)
  const modeRef = useRef(mode)
  modeRef.current = mode
  const timer = useRef<number | undefined>(undefined)

  const shown = enabled ? mode : 'code'
  const setMode = useCallback((next: FileViewMode) => {
    window.clearTimeout(timer.current)
    if (next !== 'code') setText(editorRef.current?.getText() ?? '')
    setModeState(next)
  }, [editorRef])

  // Given to the editor once (its extensions are fixed for its life); reads the mode through a ref
  const followTyping: Extension = useMemo(() => EditorView.updateListener.of((update) => {
    if (!update.docChanged || modeRef.current === 'code') return
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setText(update.view.state.doc.toString()), FOLLOW_MS)
  }), [])
  useEffect(() => () => window.clearTimeout(timer.current), [])

  // Dragging the divider: listeners on the window from the press (the 6px handle is left at once)
  const startDrag = (event: ReactPointerEvent) => {
    const body = bodyRef.current
    if (!body || event.button !== 0) return
    event.preventDefault()
    const { left, width } = body.getBoundingClientRect()
    let latest = split
    const move = (moveEvent: PointerEvent) => {
      latest = splitAt(moveEvent.clientX, left, width)
      setSplit(latest)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.classList.remove('is-resizing-markdown')
      saveSplit(latest)
    }
    document.body.classList.add('is-resizing-markdown')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const resetSplit = () => {
    setSplit(DEFAULT_SPLIT)
    saveSplit(DEFAULT_SPLIT)
  }

  return { mode: shown, setMode, text, split, bodyRef, followTyping, startDrag, resetSplit }
}

const MARKDOWN_OPTIONS: Array<{ mode: FileViewMode; label: string; title: string; Icon: typeof RiCodeLine }> = [
  { mode: 'code', label: '일반', title: '일반 보기 (편집)', Icon: RiCodeLine },
  { mode: 'split', label: '나란히', title: '편집과 마크다운을 나란히 (가운데 선을 끌어 폭 조절)', Icon: RiLayoutColumnLine },
  { mode: 'preview', label: '마크다운', title: '마크다운 보기', Icon: RiMarkdownLine }
]
const CSV_OPTIONS: typeof MARKDOWN_OPTIONS = [
  { mode: 'code', label: '텍스트로 보기', title: 'CSV 원본을 텍스트로 보기', Icon: RiCodeLine },
  { mode: 'split', label: '나란히 보기', title: '텍스트와 표를 나란히 보기', Icon: RiLayoutColumnLine },
  { mode: 'preview', label: '엑셀 형식으로 보기', title: 'CSV를 행과 열로 보기', Icon: RiTableLine }
]

export function FilePreviewSwitch({ format, mode, onMode }: { format: FilePreviewFormat; mode: FileViewMode; onMode: (mode: FileViewMode) => void }) {
  const options = format === 'csv' ? CSV_OPTIONS : MARKDOWN_OPTIONS
  return (
    <div className="remote-view-switch" role="group" aria-label="보기 방식">
      {options.map(({ mode: option, label, title, Icon }) => (
        <button key={option} type="button" className={`remote-view-option${mode === option ? ' is-active' : ''}`} aria-pressed={mode === option} onClick={() => onMode(option)} title={title}
          data-mode={option === 'preview' ? format === 'csv' ? 'table' : 'markdown' : option}>
          <Icon size={15} aria-hidden="true" /><span>{label}</span>
        </button>
      ))}
    </div>
  )
}

export function FilePreviewDivider({ format, onPointerDown, onReset }: {
  format: FilePreviewFormat; onPointerDown: (event: ReactPointerEvent) => void; onReset: () => void
}) {
  return (
    <div
      className="markdown-split-divider"
      role="separator"
      aria-orientation="vertical"
      aria-label={`텍스트와 ${format === 'csv' ? 'CSV 표' : '마크다운'} 사이 (끌어서 폭 조절, 두 번 눌러 반반)`}
      title="끌어서 폭 조절 · 두 번 눌러 반반"
      onPointerDown={onPointerDown}
      onDoubleClick={onReset}
    />
  )
}
