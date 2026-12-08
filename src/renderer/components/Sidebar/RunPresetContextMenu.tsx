import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { RiArrowRightSLine, RiFolderOpenLine, RiListUnordered, RiStackLine } from 'react-icons/ri'
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { RUN_ACTION_SECTIONS, type RunActionItem, type RunActionSection } from '../../lib/runPresetActions'
import type { RunPreset } from '../../types'
import '../Terminal/TerminalContextMenu.css'

function ActionItems({ actions, shortcuts }: { actions: readonly RunActionItem[]; shortcuts?: Readonly<Record<string, string>> }) {
  return actions.map(({ id, label, Icon, enabled, danger, run }) => (
    <DropdownMenu.Item key={id} className={`terminal-menu-item${danger ? ' run-presets-danger' : ''}`}
      disabled={!enabled} onSelect={() => void run()}>
      <Icon size={15} className="terminal-menu-icon" aria-hidden="true" />
      <span>{label}</span>
      {shortcuts?.[id] && <kbd className="terminal-menu-shortcut">{shortcuts[id]}</kbd>}
    </DropdownMenu.Item>
  ))
}

const MOVE_ACTIONS = new Set(['open', 'panel', 'folder'])

export function RunMenuActions({ actions, shortcuts, extras, allowSubmenus = true, onEscape }: {
  actions: readonly RunActionItem[]
  shortcuts?: Readonly<Record<string, string>>
  extras?: Partial<Record<RunActionSection, ReactNode>>
  allowSubmenus?: boolean
  onEscape?: () => void
}) {
  const groups = RUN_ACTION_SECTIONS.map(section => ({ section, items: actions.filter(item => item.section === section), extra: extras?.[section] }))
    .filter(({ items, extra }) => items.length > 0 || extra != null)
  return groups.map(({ section, items, extra }, index) => {
    const moves = allowSubmenus && actions.length > 10 && section === 'view' ? items.filter(item => MOVE_ACTIONS.has(item.id)) : []
    const grouped = moves.length > 1
    return <Fragment key={section}>
      {index > 0 && <DropdownMenu.Separator className="terminal-menu-separator" />}
      <ActionItems actions={grouped ? items.filter(item => !MOVE_ACTIONS.has(item.id)) : items} shortcuts={shortcuts} />
      {grouped && <RunMenuSub label="이동" onEscape={onEscape} icon={<RiFolderOpenLine size={15} className="terminal-menu-icon" aria-hidden="true" />}>
        <ActionItems actions={moves} shortcuts={shortcuts} />
      </RunMenuSub>}
      {extra}
    </Fragment>
  })
}

function RunMenuSub({ label, children, icon, onEscape, restoreOpen }: {
  label: string; children: ReactNode; icon?: ReactNode; onEscape?: () => void; restoreOpen?: boolean
}) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!restoreOpen) return
    // The root takes focus on mount. Reopen the picker after that focus change.
    const frame = requestAnimationFrame(() => setOpen(true))
    return () => cancelAnimationFrame(frame)
  }, [restoreOpen])
  return (
    <DropdownMenu.Sub open={open} onOpenChange={setOpen}>
      <DropdownMenu.SubTrigger className="terminal-menu-item run-context-trigger" title={label}>
        {icon}<span className="run-context-label">{label}</span>
        <RiArrowRightSLine size={15} className="terminal-menu-more" aria-hidden="true" />
      </DropdownMenu.SubTrigger>
      <DropdownMenu.Portal>
        <DropdownMenu.SubContent className="terminal-menu sidebar-popover run-context-menu" sideOffset={4} collisionPadding={8}
          onEscapeKeyDown={onEscape}>
          {children}
        </DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  )
}

export interface RunContextGroup { label: string; presets: RunPreset[]; actions: RunActionItem[] }
type RunContextChoice = { kind: 'preset' | 'stage' | 'bundle'; id: string }

function RunChoiceItem({ label, className = '', onRestoreFocus, onChoose }: {
  label: string; className?: string; onRestoreFocus?: () => void; onChoose: () => void
}) {
  const focusRef = useCallback((item: HTMLDivElement | null) => {
    if (item && onRestoreFocus) requestAnimationFrame(() => {
      if (!item.isConnected) return
      item.focus()
      onRestoreFocus()
    })
  }, [onRestoreFocus])
  const choose = (event: { preventDefault: () => void }) => {
    event.preventDefault()
    onChoose()
  }
  return <DropdownMenu.Item ref={focusRef} className={`terminal-menu-item ${className}`} onSelect={choose}
    onKeyDown={event => { if (event.key === 'ArrowRight') choose(event) }}>
    <span className="run-context-label">{label}</span>
  </DropdownMenu.Item>
}

export function RunPresetContextMenu({ position, actions, groups = [], bundles = [], actionsFor, onClose }: {
  position: { x: number; y: number; focusOnEscape?: HTMLElement }
  actions: RunActionItem[]
  groups?: RunContextGroup[]
  bundles?: { id: string; label: string; actions: RunActionItem[] }[]
  actionsFor: (preset: RunPreset) => RunActionItem[]
  onClose: () => void
}) {
  const escaped = useRef(false)
  const onEscape = () => { escaped.current = true }
  const [selection, setSelection] = useState<RunContextChoice | null>(null)
  const [returnChoice, setReturnChoice] = useState<RunContextChoice | null>(null)
  const choose = (choice: RunContextChoice) => {
    escaped.current = false
    setReturnChoice(null)
    setSelection(choice)
  }
  const clearReturnChoice = useCallback(() => setReturnChoice(null), [])
  const restoreFocusFor = (kind: RunContextChoice['kind'], id: string) => (
    returnChoice?.kind === kind && returnChoice.id === id ? clearReturnChoice : undefined
  )
  const selectedPreset = selection?.kind === 'preset' ? groups.flatMap(group => group.presets).find(preset => preset.id === selection.id) : undefined
  const selectedActions = selectedPreset ? actionsFor(selectedPreset)
    : selection?.kind === 'stage' ? groups.find(group => group.label === selection.id)?.actions
    : selection?.kind === 'bundle' ? bundles.find(bundle => bundle.id === selection.id)?.actions : undefined
  const presetChoices = !selectedActions && groups.length > 0 ? (
    <RunMenuSub label="구성 고르기" onEscape={onEscape} restoreOpen={returnChoice?.kind === 'stage' || returnChoice?.kind === 'preset'}
      icon={<RiListUnordered size={15} className="terminal-menu-icon" aria-hidden="true" />}>
      {groups.map((group, index) => (
        <Fragment key={group.label}>
          {index > 0 && <DropdownMenu.Separator className="terminal-menu-separator" />}
          <DropdownMenu.Group className="run-context-stage" aria-label={group.label}>
            {group.actions.length > 0
              ? <RunChoiceItem label={group.label} className="run-context-stage-action" onRestoreFocus={restoreFocusFor('stage', group.label)}
                onChoose={() => choose({ kind: 'stage', id: group.label })} />
              : <DropdownMenu.Label className="run-context-stage-label">{group.label}</DropdownMenu.Label>}
            {group.presets.map(preset => (
              <RunChoiceItem key={preset.id} label={preset.name} className="run-context-preset-choice" onRestoreFocus={restoreFocusFor('preset', preset.id)}
                onChoose={() => choose({ kind: 'preset', id: preset.id })} />
            ))}
          </DropdownMenu.Group>
        </Fragment>
      ))}
    </RunMenuSub>
  ) : undefined
  const bundleChoices = selectedActions || bundles.length === 0 ? undefined : bundles.length >= 4 ? (
    <RunMenuSub label="실행 묶음" onEscape={onEscape} restoreOpen={returnChoice?.kind === 'bundle'}
      icon={<RiStackLine size={15} className="terminal-menu-icon" aria-hidden="true" />}>
      {bundles.map(bundle => <RunChoiceItem key={bundle.id} label={bundle.label} onRestoreFocus={restoreFocusFor('bundle', bundle.id)}
        onChoose={() => choose({ kind: 'bundle', id: bundle.id })} />)}
    </RunMenuSub>
  ) : bundles.map(bundle => (
    <RunMenuSub key={bundle.id} label={bundle.label} onEscape={onEscape}>
      <RunMenuActions actions={bundle.actions} allowSubmenus={false} />
    </RunMenuSub>
  ))

  return (
    <DropdownMenu.Root key={selectedActions ? `${selection?.kind}:${selection?.id}` : 'project'} open modal={false} onOpenChange={open => { if (!open) onClose() }}>
      <DropdownMenu.Trigger asChild>
        <span className="terminal-menu-anchor" aria-hidden="true" style={{ left: position.x, top: position.y }} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="terminal-menu sidebar-popover run-context-menu" align="start" collisionPadding={8}
          onKeyDown={event => {
            if (event.defaultPrevented || event.key !== 'ArrowLeft' || !selection || !selectedActions) return
            event.preventDefault()
            setReturnChoice(selection)
            setSelection(null)
          }}
          onEscapeKeyDown={onEscape} onCloseAutoFocus={event => {
            event.preventDefault()
            if (escaped.current && position.focusOnEscape?.isConnected && document.activeElement === document.body) {
              position.focusOnEscape.focus({ preventScroll: true })
            }
          }} onContextMenu={event => event.preventDefault()}>
          <RunMenuActions actions={selectedActions ?? actions} extras={{ run: bundleChoices, view: presetChoices }} onEscape={onEscape} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
