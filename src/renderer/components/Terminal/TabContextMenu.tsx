import {
  RiCloseLine, RiCloseFill, RiArrowLeftLine, RiArrowRightLine,
  RiFileCopyLine, RiEditLine, RiFileList2Line, RiSplitCellsHorizontal,
  RiSplitCellsVertical, RiRecordCircleLine, RiStopCircleLine, RiFolderOpenLine, RiMergeCellsHorizontal, RiRefreshLine
} from 'react-icons/ri'
import type { MergeChoice } from '../../lib/tabMerge'
import { menuSections, TerminalContextMenu, type TerminalMenuEntry, type TerminalMenuItem } from './TerminalContextMenu'
import './TabContextMenu.css'

interface TabContextMenuProps {
  isOpen: boolean
  position: { x: number; y: number }
  tabId: string
  onClose: () => void
  onCloseTab: () => void
  onCloseOthers: () => void
  onCloseToLeft: () => void
  onCloseToRight: () => void
  onDuplicate: () => void
  onRename: () => void
  onSplitHorizontal: () => void
  onSplitVertical: () => void
  /** Whether this tab's terminal output is being written to a log file */
  isLogging: boolean
  onToggleLog: () => void
  onOpenLogFolder: () => void
  /** False for a DB tab: no duplicate or log items */
  isTerminal?: boolean
  /** Other tabs of the same session this tab can become a pane of (lib/tabMerge.ts); absent for a DB tab */
  mergeChoices?: MergeChoice[]
  /** A choice was picked; a blocked one is passed too, so the reason can be told */
  onMergeInto?: (choice: MergeChoice) => void
  developmentActions?: Array<{ label: string; action: 'restart' | 'stop'; disabled?: boolean; onSelect: () => void }>
}

export function TabContextMenu({
  isOpen, position, tabId, onClose,
  onCloseTab, onCloseOthers, onCloseToLeft, onCloseToRight,
  onDuplicate, onRename, onSplitHorizontal, onSplitVertical,
  isLogging, onToggleLog, onOpenLogFolder, isTerminal = true, mergeChoices, onMergeInto, developmentActions = []
}: TabContextMenuProps) {
  if (!isOpen) return null

  // "칸으로 병합": one item per tab of the same session. With none, one dimmed item says why.
  const mergeItems: TerminalMenuItem[] = !mergeChoices ? [] : mergeChoices.length === 0
    ? [{ icon: RiMergeCellsHorizontal, label: '다른 탭의 칸으로 병합', dimmed: true, title: '같은 세션에서 연 다른 탭이 없습니다', onSelect: () => {} }]
    : mergeChoices.map(choice => ({
        icon: RiMergeCellsHorizontal,
        label: `칸으로 병합: ${choice.label}`,
        onSelect: () => onMergeInto?.(choice),
        dimmed: choice.blocked !== null,
        title: choice.blocked ?? '이 탭의 셸을 그대로 그 탭의 칸으로 옮깁니다'
      }))

  const split: TerminalMenuItem[] = [
    { icon: RiSplitCellsHorizontal, label: '가로 분할', onSelect: onSplitHorizontal },
    { icon: RiSplitCellsVertical, label: '세로 분할', onSelect: onSplitVertical }
  ]
  const stops = developmentActions.filter(({ action }) => action === 'stop')
  const restarts = developmentActions.filter(({ action }) => action === 'restart')
  const openLogFolder: TerminalMenuItem = { icon: RiFolderOpenLine, label: '로그 폴더 열기', onSelect: onOpenLogFolder }
  const toggleLog: TerminalMenuItem = isLogging
    ? { icon: RiStopCircleLine, label: '로그 저장 중지', onSelect: onToggleLog }
    : { icon: RiRecordCircleLine, label: '로그 저장 시작', onSelect: onToggleLog }
  const settings: TerminalMenuItem[] = [
    ...(isTerminal ? [
      { icon: RiFileCopyLine, label: '탭 복제', onSelect: onDuplicate }
    ] : []),
    { icon: RiEditLine, label: '탭 이름 변경', onSelect: onRename }
  ]
  const close: TerminalMenuItem[] = [
    { icon: RiCloseLine, label: '탭 닫기', onSelect: onCloseTab },
    { icon: RiCloseFill, label: '다른 탭 닫기', onSelect: onCloseOthers },
    { icon: RiArrowLeftLine, label: '왼쪽 탭 닫기', onSelect: onCloseToLeft },
    { icon: RiArrowRightLine, label: '오른쪽 탭 닫기', onSelect: onCloseToRight }
  ]
  const long = split.length + mergeItems.length + developmentActions.length + settings.length + close.length + (isTerminal ? 2 : 0) > 10
  const view: TerminalMenuEntry[] = !isTerminal ? [] : long
    ? [{ label: '로그', icon: RiFileList2Line, items: menuSections([openLogFolder], [toggleLog]) }]
    : [openLogFolder]
  if (isTerminal && !long) settings.unshift(toggleLog)
  const layout: TerminalMenuEntry[] = [
    ...split,
    ...(mergeItems.length >= 4 ? [{ label: '칸으로 병합', icon: RiMergeCellsHorizontal, items: mergeItems }] : mergeItems)
  ]
  const top = menuSections<TerminalMenuEntry>([
    ...restarts.map(({ label, disabled, onSelect }) => ({ label, icon: RiRefreshLine, disabled, onSelect })),
    ...layout
  ], view, settings, [
    ...stops.map(({ label, disabled, onSelect }) => ({ label, icon: RiStopCircleLine, disabled, onSelect })),
    ...close
  ])

  return (
    <TerminalContextMenu key={`${tabId}:${position.x}:${position.y}`} position={position} variant="tab" top={top} onClose={onClose} />
  )
}
