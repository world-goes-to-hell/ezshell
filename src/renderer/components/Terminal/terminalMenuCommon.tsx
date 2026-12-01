import type { Terminal } from 'xterm'
import { RiFileCopyLine, RiClipboardLine, RiCheckboxMultipleLine, RiEraserLine, RiFileList2Line, RiSave3Line, RiMarkPenLine } from 'react-icons/ri'
import { copyToClipboard } from '../../lib/terminalClipboard'
import { bufferText, outputFileName } from '../../lib/terminalText'
import { toast } from '../../stores/toastStore'
import { menuSections, type TerminalMenuAction, type TerminalMenuItem } from './TerminalContextMenu'
import { isLogHighlightOn, setLogHighlightOn } from './terminalLogHighlight'

async function paste(terminal: Terminal): Promise<void> {
  try {
    const text = await navigator.clipboard.readText()
    if (text) terminal.paste(text)
  } catch {
    toast.error('붙여넣기 실패', '클립보드에 접근할 수 없습니다')
  }
}

async function saveOutput(terminal: Terminal, tabName: string): Promise<void> {
  const text = bufferText(terminal.buffer.active)
  if (!text) {
    toast.info('저장할 출력이 없습니다')
    return
  }
  const result = await window.electronAPI.saveTerminalOutput?.(outputFileName(tabName, new Date()), text)
  if (!result) toast.error('출력 저장 실패', '앱을 다시 시작해 주세요.')
  else if (result.success) toast.success('출력을 저장했습니다', result.filePath)
  else if (!result.cancelled) toast.error('출력 저장 실패', result.error)
}

type FocusAfterAction = (action: () => void) => () => void

/** Clipboard actions for both docked and detached terminals. */
export function terminalClipboardItems(terminal: Terminal, then: FocusAfterAction = action => action, onPaste: () => void = () => void paste(terminal)): TerminalMenuItem[] {
  const selection = terminal.getSelection()
  return [
    { label: '복사', icon: RiFileCopyLine, disabled: !selection, onSelect: then(() => void copyToClipboard(selection)) },
    { label: '붙여넣기', icon: RiClipboardLine, onSelect: then(onPaste) },
    { label: '모두 선택', icon: RiCheckboxMultipleLine, onSelect: then(() => terminal.selectAll()) }
  ]
}

/** Menu items for SSH tabs, split shells and local terminals. */
export function commonTerminalItems(terminal: Terminal, tabName: string, then: FocusAfterAction, onPaste?: () => void): {
  clipboard: TerminalMenuItem[]
  output: TerminalMenuAction[]
} {
  return {
    clipboard: terminalClipboardItems(terminal, then, onPaste),
    output: menuSections<TerminalMenuItem>([
      {
        label: '전체 출력 복사',
        icon: RiFileList2Line,
        onSelect: then(() => {
          const text = bufferText(terminal.buffer.active)
          if (text) void copyToClipboard(text)
          else toast.info('복사할 출력이 없습니다')
        })
      },
      { label: '출력을 파일로 저장…', icon: RiSave3Line, onSelect: then(() => void saveOutput(terminal, tabName)) }
    ], [
      // Error and warning lines tinted in every terminal (terminalLogHighlight.ts)
      {
        label: isLogHighlightOn() ? '오류·경고 줄 강조 끄기' : '오류·경고 줄 강조 켜기',
        icon: RiMarkPenLine,
        onSelect: then(() => setLogHighlightOn(!isLogHighlightOn()))
      }
    ], [
      { label: '화면 지우기', icon: RiEraserLine, onSelect: then(() => terminal.clear()) }
    ])
  }
}
