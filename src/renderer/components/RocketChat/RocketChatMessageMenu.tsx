import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { RiArrowGoBackLine, RiArrowRightSLine, RiChatThreadLine, RiCheckboxMultipleLine, RiDeleteBinLine, RiEditLine, RiEmotionLine, RiRobot2Line } from 'react-icons/ri'
import type { RocketChatMessage } from '../../types'
import { PointerMenu } from '../Terminal/TerminalContextMenu'
import { REACTION_CHOICES, REACTION_GROUPS } from './rocketChatReactions'

export function RocketChatMessageMenu({ message, position, portalContainer, quick, replyingDisabled, reacting,
  selected, selectionDisabled, changeDisabled, quickTaskDisabled, onQuickTask, onSelectMessage, onOpenThread, onReply, onReact, onChange, onClose }: {
  message: RocketChatMessage
  position: { x: number; y: number }
  portalContainer: HTMLElement | null
  quick: string[]
  replyingDisabled: boolean
  reacting: boolean
  selected: boolean
  selectionDisabled: boolean
  changeDisabled: boolean
  quickTaskDisabled: boolean
  onQuickTask: () => void
  onSelectMessage: () => void
  onOpenThread?: () => void
  onReply: () => void
  onReact: (emoji: string) => void
  onChange: (kind: 'edit' | 'delete') => void
  onClose: () => void
}) {
  const mine = new Set(message.reactions.filter(reaction => reaction.mine).map(reaction => reaction.emoji))

  function reactionItem(emoji: string) {
    const choice = REACTION_CHOICES.get(emoji)
    if (!choice) return null
    const checked = mine.has(emoji)
    return <DropdownMenu.CheckboxItem key={emoji} className="terminal-menu-item rocketchat-emoji"
      data-emoji={emoji} aria-label={choice.label} textValue={choice.label} title={checked ? `${choice.label} 취소` : choice.label}
      checked={checked} disabled={reacting} onSelect={() => onReact(emoji)}>
      <span aria-hidden="true">{choice.symbol}</span>
    </DropdownMenu.CheckboxItem>
  }

  return <PointerMenu position={position} portalContainer={portalContainer} onClose={onClose}>
    <DropdownMenu.Group className="rocketchat-quick-reactions" aria-label="자주 쓰는 리액션">
      {quick.map(reactionItem)}
    </DropdownMenu.Group>
    <DropdownMenu.Separator className="terminal-menu-separator" />
    <DropdownMenu.Item className="terminal-menu-item" disabled={quickTaskDisabled} onSelect={onQuickTask}>
      <RiRobot2Line size={15} className="terminal-menu-icon" aria-hidden="true" />
      AI 바로요청
    </DropdownMenu.Item>
    <DropdownMenu.Item className="terminal-menu-item" disabled={selectionDisabled} onSelect={onSelectMessage}>
      <RiCheckboxMultipleLine size={15} className="terminal-menu-icon" aria-hidden="true" />
      {selected ? '이 메시지 선택 해제' : '메시지 선택'}
    </DropdownMenu.Item>
    <DropdownMenu.Item className="terminal-menu-item" disabled={replyingDisabled} onSelect={onReply}>
      <RiArrowGoBackLine size={15} className="terminal-menu-icon" aria-hidden="true" />
      답글 달기
    </DropdownMenu.Item>
    {onOpenThread && <DropdownMenu.Item className="terminal-menu-item" onSelect={event => { event.preventDefault(); onOpenThread() }}>
      <RiChatThreadLine size={15} className="terminal-menu-icon" aria-hidden="true" />스레드 열기
    </DropdownMenu.Item>}
    {message.mine && <>
      <DropdownMenu.Item className="terminal-menu-item" disabled={changeDisabled} onSelect={event => { event.preventDefault(); onChange('edit') }}>
        <RiEditLine size={15} className="terminal-menu-icon" aria-hidden="true" />메시지 수정
      </DropdownMenu.Item>
      <DropdownMenu.Item className="terminal-menu-item" disabled={changeDisabled} onSelect={event => { event.preventDefault(); onChange('delete') }}>
        <RiDeleteBinLine size={15} className="terminal-menu-icon" aria-hidden="true" />메시지 삭제
      </DropdownMenu.Item>
    </>}
    <DropdownMenu.Sub>
      <DropdownMenu.SubTrigger className="terminal-menu-item">
        <RiEmotionLine size={15} className="terminal-menu-icon" aria-hidden="true" />
        리액션 더 보기
        <RiArrowRightSLine size={15} className="terminal-menu-more" aria-hidden="true" />
      </DropdownMenu.SubTrigger>
      <DropdownMenu.Portal container={portalContainer}>
        <DropdownMenu.SubContent className="terminal-menu rocketchat-reaction-picker" sideOffset={4} collisionPadding={8}>
          {REACTION_GROUPS.map(({ label, entries }) => <DropdownMenu.Group key={label} className="rocketchat-reaction-group" aria-label={label}>
            <DropdownMenu.Label className="rocketchat-reaction-label">{label}</DropdownMenu.Label>
            <div className="rocketchat-reaction-grid">{entries.map(([emoji]) => reactionItem(emoji))}</div>
          </DropdownMenu.Group>)}
        </DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  </PointerMenu>
}
