import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import type { ReactNode } from 'react'
import { RiArrowRightSLine } from 'react-icons/ri'
import type { IconType } from 'react-icons'
import './TerminalContextMenu.css'

export interface TerminalMenuItem {
  label: string
  icon: IconType
  onSelect: () => void
  disabled?: boolean
  dimmed?: boolean
  title?: string
  shortcut?: string
}

/** A divider between groups of actions */
export const MENU_SEPARATOR = 'separator' as const
export type TerminalMenuAction = TerminalMenuItem | typeof MENU_SEPARATOR

export interface TerminalMenuGroup {
  label: string
  icon: IconType
  items: TerminalMenuAction[]
}

export type TerminalMenuEntry = TerminalMenuAction | TerminalMenuGroup

export function menuSections<T>(...sections: readonly (readonly T[])[]): Array<T | typeof MENU_SEPARATOR> {
  const entries: Array<T | typeof MENU_SEPARATOR> = []
  for (const section of sections) {
    if (!section.length) continue
    if (entries.length) entries.push(MENU_SEPARATOR)
    entries.push(...section)
  }
  return entries
}

/** Keep only separators with an item on both sides, including inside submenus. */
function menuRows<T extends TerminalMenuEntry>(items: readonly T[]): T[] {
  const rows: T[] = []
  for (const item of items) {
    if (typeof item === 'object' && 'items' in item && !item.items.some(action => action !== MENU_SEPARATOR)) continue
    if (item !== MENU_SEPARATOR || (rows.length && rows[rows.length - 1] !== MENU_SEPARATOR)) rows.push(item)
  }
  if (rows[rows.length - 1] === MENU_SEPARATOR) rows.pop()
  return rows
}

interface TerminalContextMenuProps {
  position: { x: number; y: number }
  /** The file or folder the pointer is on: its name, what it is, and its actions, above everything else */
  target?: { name: string; hint: string; items: TerminalMenuAction[] }
  top: TerminalMenuEntry[]
  /** Each opens a submenu to the side */
  groups?: TerminalMenuGroup[]
  variant?: 'tab'
  /** Added to the menu's classes (a menu over a dialog raises itself above it) */
  className?: string
  portalContainer?: HTMLElement | null
  onClose: () => void
}

function Item({ item, tab }: { item: TerminalMenuItem; tab: boolean }) {
  const content = <><item.icon size={tab ? 16 : 15} className="terminal-menu-icon" aria-hidden="true" /><span>{item.label}</span>
    {item.shortcut && <kbd className="terminal-menu-shortcut" aria-hidden="true">{item.shortcut}</kbd>}</>
  return (
    <DropdownMenu.Item className={`terminal-menu-item${tab ? ' menu-item' : ''}${item.dimmed ? ' is-dimmed' : ''}`}
      disabled={item.disabled} title={item.title} onSelect={item.onSelect} asChild={tab}>
      {tab ? <button type="button">{content}</button> : content}
    </DropdownMenu.Item>
  )
}

/**
 * Right-click menu of a terminal. A dropdown menu opened at the pointer (its trigger is an empty
 * point there), so submenus, keyboard use and staying inside the window come from Radix.
 * Not modal: a right-click elsewhere in the terminal moves the menu instead of only closing it.
 */
export function TerminalContextMenu({ position, target, top, groups = [], variant, className, portalContainer, onClose }: TerminalContextMenuProps) {
  const tab = variant === 'tab'
  const contentClass = `${tab ? 'terminal-menu tab-context-menu' : 'terminal-menu'}${className ? ` ${className}` : ''}`
  const separatorClass = tab ? 'terminal-menu-separator menu-separator' : 'terminal-menu-separator'
  const entries = menuRows(menuSections<TerminalMenuEntry>(target?.items ?? [], top, groups))
  return (
    <PointerMenu position={position} className={contentClass} portalContainer={portalContainer} onClose={onClose}>
      {target && <DropdownMenu.Label className="terminal-menu-target" title={target.name}>
        <span className="terminal-menu-target-name">{target.name}</span>
        <span className="terminal-menu-target-hint">{target.hint}</span>
      </DropdownMenu.Label>}
      {entries.map((entry, index) => {
        if (entry === MENU_SEPARATOR) return <DropdownMenu.Separator key={index} className={separatorClass} />
        if ('onSelect' in entry) return <Item key={`${index}:${entry.label}`} item={entry} tab={tab} />
        return (
          <DropdownMenu.Sub key={entry.label}>
            <DropdownMenu.SubTrigger className={tab ? 'terminal-menu-item menu-item' : 'terminal-menu-item'}>
              <entry.icon size={tab ? 16 : 15} className="terminal-menu-icon" aria-hidden="true" />
              <span>{entry.label}</span>
              <RiArrowRightSLine size={15} className="terminal-menu-more" aria-hidden="true" />
            </DropdownMenu.SubTrigger>
            <DropdownMenu.Portal container={portalContainer}>
              <DropdownMenu.SubContent className={contentClass} sideOffset={4} collisionPadding={8}>
                {menuRows(entry.items).map((item, index) => item === MENU_SEPARATOR
                  ? <DropdownMenu.Separator key={index} className={separatorClass} />
                  : <Item key={`${index}:${item.label}`} item={item} tab={tab} />)}
              </DropdownMenu.SubContent>
            </DropdownMenu.Portal>
          </DropdownMenu.Sub>
        )
      })}
    </PointerMenu>
  )
}

export function PointerMenu({ position, className = 'terminal-menu', portalContainer, onClose, children }: {
  position: TerminalContextMenuProps['position']
  className?: string
  portalContainer?: HTMLElement | null
  onClose: () => void
  children: ReactNode
}) {
  return (
    <DropdownMenu.Root open modal={false} onOpenChange={open => { if (!open) onClose() }}>
      <DropdownMenu.Trigger asChild>
        <span className="terminal-menu-anchor" style={{ left: position.x, top: position.y }} aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={portalContainer}>
        <DropdownMenu.Content className={className} side="bottom" align="start" sideOffset={0} collisionPadding={8}
          // The caller restores focus to its own element.
          onCloseAutoFocus={event => event.preventDefault()} onContextMenu={event => event.preventDefault()}>
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
