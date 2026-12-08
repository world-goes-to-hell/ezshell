import type { KeyboardEvent } from 'react'

/** Move focus within a tab list. Terminal tabs keep activation on Enter or Space. */
export function moveTabFocus(event: KeyboardEvent<HTMLButtonElement>, activate = false) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const { key, currentTarget } = event
  if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') return
  const group = currentTarget.closest('[role="tablist"]')
  const tabs = [...(group?.querySelectorAll<HTMLButtonElement>('button[role="tab"]:not(:disabled)') ?? [])]
  const index = tabs.indexOf(currentTarget)
  if (index < 0) return
  const step = key === 'ArrowLeft' ? -1 : 1
  const next = key === 'Home' ? 0 : key === 'End' ? tabs.length - 1 : (index + step + tabs.length) % tabs.length
  event.preventDefault()
  tabs[next].focus()
  if (activate) tabs[next].click()
}
