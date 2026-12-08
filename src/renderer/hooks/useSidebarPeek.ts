import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import type { SidebarSection } from '../lib/sidebarRail'

const OPEN_DELAY_MS = 120
const CLOSE_DELAY_MS = 300

/** A menu, hover card or name input that belongs to the sidebar is still in use */
function isSidebarBusy(sidebar: HTMLElement | null): boolean {
  if (document.querySelector('[data-radix-popper-content-wrapper], .context-menu, .sidebar-popover')) return true
  return Boolean(sidebar?.querySelector('input:focus'))
}

/**
 * Each shortcut on the folded rail previews one list over the terminal. The preview stays open while
 * the pointer is inside, or while a menu, hover card or input is in use.
 */
export function useSidebarPeek(isFolded: boolean) {
  const [section, setSection] = useState<SidebarSection | null>(null)
  const sidebarRef = useRef<HTMLElement>(null)
  const hoverTimer = useRef<number | undefined>(undefined)
  const closeTimer = useRef<number | undefined>(undefined)
  const isPointerInside = useRef(false)

  const cancelPendingPreview = () => window.clearTimeout(hoverTimer.current)
  const clear = () => {
    cancelPendingPreview()
    window.clearTimeout(closeTimer.current)
  }

  const closeWhenIdle = useCallback(() => {
    clear()
    closeTimer.current = window.setTimeout(() => {
      if (isPointerInside.current) return
      if (isSidebarBusy(sidebarRef.current)) closeWhenIdle()
      else setSection(null)
    }, CLOSE_DELAY_MS)
  }, [])

  const onPointerEnter = useCallback((event: PointerEvent) => {
    if (event.pointerType === 'touch') return
    isPointerInside.current = true
    clear()
  }, [])

  const onPointerLeave = useCallback((event: PointerEvent) => {
    if (event.pointerType === 'touch') return
    isPointerInside.current = false
    closeWhenIdle()
  }, [closeWhenIdle])

  const switchPreview = (next: SidebarSection) => {
    clear()
    setSection(next)
  }

  const previewOnHover = (next: SidebarSection, event: PointerEvent) => {
    if (event.pointerType === 'touch') return
    clear()
    isPointerInside.current = true
    hoverTimer.current = window.setTimeout(() => setSection(next), OPEN_DELAY_MS)
  }
  const peekSection = isFolded ? section : null

  const onFocus = useCallback(() => {
    clear()
  }, [])
  const onBlur = useCallback((event: React.FocusEvent) => {
    if (sidebarRef.current?.contains(event.relatedTarget as Node | null)) return
    closeWhenIdle()
  }, [closeWhenIdle])

  // Unfolding for good (or folding by the button) ends the peek
  useEffect(() => {
    clear()
    setSection(null)
    return clear
  }, [isFolded])

  return { sidebarRef, peekSection, previewOnHover, cancelPendingPreview, switchPreview, peekHandlers: isFolded ? { onPointerEnter, onPointerLeave, onFocus, onBlur } : {} }
}
